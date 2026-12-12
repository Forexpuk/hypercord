#!/usr/bin/env python3
"""Private read-only post-cutover operational snapshot, not full release acceptance."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone

from rollout import DIGEST, IMAGE, Refusal, docker, inspect, load_target, owned, private_record
from production_rollout import load_production

CONTOURS = ("development", "staging", "production")
ARCHIVE = re.compile(r"backups/data-[a-z0-9_]{8}\.tar\.gz")
FAILURES = (Refusal, OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.TimeoutExpired)


class Busy(Exception):
    pass


@contextmanager
def shared_lock(directory):
    # Observation must never create a lock, runtime file or Docker resource.
    path = directory / ".deploy.lock"
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise Refusal("Untrusted lock")
        try:
            fcntl.flock(stream, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Busy from exc
        yield


def positive(value):
    return type(value) is int and 0 < value <= 10**9


def thresholds(config):
    if (set(config) != {"schema", "min_memory_available_mib", "min_disk_free_mib",
                        "min_disk_free_percent", "min_inode_free_percent", "max_backup_age_seconds",
                        "require_initialized"}
            or type(config["schema"]) is not int or config["schema"] != 1
            or not all(positive(config[name]) for name in (
                "min_memory_available_mib", "min_disk_free_mib",
                "min_disk_free_percent", "min_inode_free_percent"))
            or config["min_disk_free_percent"] > 100 or config["min_inode_free_percent"] > 100
            or not isinstance(config["max_backup_age_seconds"], dict)
            or set(config["max_backup_age_seconds"]) != set(CONTOURS)
            or not all(positive(value) for value in config["max_backup_age_seconds"].values())
            or not isinstance(config["require_initialized"], dict)
            or set(config["require_initialized"]) != set(CONTOURS)
            or not all(type(value) is bool for value in config["require_initialized"].values())):
        raise Refusal("Invalid readiness thresholds")
    return config


def disk_sample(path, policy):
    fs = os.statvfs(path)
    if fs.f_blocks <= 0 or fs.f_files <= 0:
        raise Refusal("Filesystem capacity unavailable")
    free_mib = fs.f_bavail * fs.f_frsize // 1024**2
    free_percent = fs.f_bavail * 100 // fs.f_blocks
    inode_percent = fs.f_favail * 100 // fs.f_files
    return {"free_mib": free_mib, "free_percent": free_percent, "inode_free_percent": inode_percent,
            "status": "pass" if (free_mib >= policy["min_disk_free_mib"]
                and free_percent >= policy["min_disk_free_percent"]
                and inode_percent >= policy["min_inode_free_percent"]) else "low_capacity"}


def host_sample(policy):
    # Linux guest measurements. CPU affinity/load are observations, not a
    # workload acceptance or cgroup-aware capacity calculation.
    memory = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        fields = line.split()
        if fields and fields[0] in ("MemTotal:", "MemAvailable:"):
            if len(fields) != 3 or fields[2] != "kB":
                raise Refusal("Invalid memory observation")
            memory[fields[0]] = int(fields[1]) // 1024
    available = memory["MemAvailable:"]
    total = memory["MemTotal:"]
    if not 0 <= available <= total or total <= 0:
        raise Refusal("Invalid memory observation")
    return {"memory_total_mib": total, "memory_available_mib": available,
            "cpu_affinity_count": len(os.sched_getaffinity(0)),
            "load_average_1m": round(os.getloadavg()[0], 2),
            "status": "pass" if available >= policy["min_memory_available_mib"] else "low_memory"}


def archive_sample(directory, record, max_age, *, verify_hash=False, now=None):
    if record is None:
        return {"status": "missing", "integrity": "not_checked"}
    if (not isinstance(record, dict) or set(record) not in ({"file", "sha256"}, {"file", "sha256", "captured_at"})
            or not isinstance(record["file"], str) or not ARCHIVE.fullmatch(record["file"])
            or not isinstance(record["sha256"], str)
            or not re.fullmatch(r"[a-f0-9]{64}", record["sha256"])):
        return {"status": "invalid_record", "integrity": "not_checked"}
    try:
        owned(directory / "backups", directory=True)
        path = directory / record["file"]
        owned(path)
        st = path.lstat()
        clock = time.time() if now is None else now
        if st.st_size <= 0 or st.st_mtime > clock:
            return {"status": "invalid_archive", "integrity": "not_checked"}
        result = {"status": "age_unverified", "bytes": st.st_size, "integrity": "not_checked"}
        if "captured_at" in record:
            captured = datetime.fromisoformat(record["captured_at"])
            if captured.tzinfo is None or captured.timestamp() > clock:
                return {"status": "invalid_record", "integrity": "not_checked"}
            age = clock - captured.timestamp()
            result.update(status="stale" if age > max_age else "pass",
                          capture_age_seconds=int(age))
        if verify_hash:
            with path.open("rb") as stream:
                checksum = hashlib.file_digest(stream, "sha256").hexdigest()
            after = path.lstat()
            if ((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns) !=
                    (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
                    or checksum != record["sha256"]):
                result.update(status="integrity_failed", integrity="failed")
            else:
                result["integrity"] = "verified"
        return result
    except FAILURES:
        return {"status": "unavailable", "integrity": "not_checked"}


def contour_sample(name, target, policy, *, verify_hash=False):
    result = {"service": "not_checked", "deployment": "unknown",
              "backup": {"status": "not_checked", "integrity": "not_checked"}}
    production = name == "production"
    try:
        with shared_lock(target.deploy_dir if production else target.directory):
            target.validate()
            path = target.state_path if production else target.directory / "deployment.json"
            record = private_record(path)
            phase = record.get("phase")
            result["deployment"] = phase if phase in ("ready", "aborted", "maintenance-ready", "pending", "recovery-required") else "invalid"
            periodic = record.get("periodic_backup")
            selected = record.get("backup")
            if periodic is not None:
                if not isinstance(periodic, dict) or set(periodic) != {"file", "sha256", "captured_at", "snapshot_id"}:
                    raise Refusal("Invalid periodic backup record")
                snapshot_id = periodic["snapshot_id"]
                if not isinstance(snapshot_id, str) or not re.fullmatch(r"[a-f0-9]{32}", snapshot_id):
                    raise Refusal("Invalid snapshot ID")
                history = (target.control if production else target.directory) / "snapshots"
                owned(history, directory=True)
                evidence = private_record(history / (snapshot_id + ".json"))
                selected = {key: periodic[key] for key in ("file", "sha256", "captured_at")}
                if (evidence.get("phase") != "ready" or evidence.get("snapshot_id") != snapshot_id
                        or evidence.get("contour") != name or evidence.get("project") != target.project
                        or evidence.get("volume") != target.volume or evidence.get("backup") != selected):
                    raise Refusal("Periodic backup evidence differs")
            result["backup"] = archive_sample(target.directory, selected,
                                               policy["max_backup_age_seconds"][name],
                                               verify_hash=verify_hash)
            if phase not in (("ready", "aborted", "maintenance-ready") if production else ("ready",)):
                return result
            if production:
                digest = record["observed"]["digest"]
                observed = target.observe(digest, healthy=True)
                target.ensure_available(observed)
                container = target.container()
            else:
                if (record.get("environment") != target.environment
                        or record.get("project") != target.project
                        or record.get("network_id") != target.network_id
                        or not DIGEST.fullmatch(record["digest"])
                        or not DIGEST.fullmatch(record["image_id"])):
                    raise Refusal("Recorded identity differs")
                # The lab uses local image IDs, whereas production CLI uses
                # only the fixed canonical registry reference.
                image = record["image_id"] if "-lab-" in target.project else IMAGE + "@" + record["digest"]
                container = target.container(image)
                target.verify(container, record["image_id"], healthy=True)
                if (record["container_id"] != container["Id"]
                        or record["started_at"] != container["State"]["StartedAt"]
                        or record["application_policy"] != target.application_policy()):
                    raise Refusal("Observed deployment changed")
            restarts = container["RestartCount"]
            if type(restarts) is not int or restarts < 0:
                raise Refusal("Invalid restart count")
            health = docker("exec", container["Id"], "wget", "-q", "-O", "-",
                            "http://127.0.0.1:8080/healthz", timeout=10)
            if len(health) > 4096:
                raise Refusal("Unexpected health response")
            payload = json.loads(health)
            if not isinstance(payload, dict) or payload.get("ok") is not True or type(payload.get("initialized")) is not bool:
                raise Refusal("Database health unavailable")
            initialized = payload["initialized"]
            result.update(service="not_initialized" if policy["require_initialized"][name] and not initialized else "pass",
                          database_query="pass", initialized=initialized, restart_count=restarts,
                          cpu_limit_nanos=container["HostConfig"]["NanoCpus"],
                          memory_limit_bytes=container["HostConfig"]["Memory"])
    except Busy:
        result["service"] = "busy"
    except FAILURES:
        # Docker diagnostics and control record values may contain secrets.
        # Never output exception details, identities or filesystem paths.
        result["service"] = "unavailable_or_drifted"
    return result


def snapshot(targets, policy, *, verify_hash=False):
    report = {"schema": 1, "observed_at": datetime.now(timezone.utc).isoformat(),
              "scope": "local_post_cutover", "backup_hash_check_requested": verify_hash,
              "contours": {}, "filesystems": {},
              "not_assessed": ["offsite_backup", "restore_drill", "external_https_tls",
                               "websocket", "turn_sfu", "database_integrity", "alert_delivery"]}
    if not verify_hash:
        report["not_assessed"].append("local_backup_hash")
    try:
        report["host"] = host_sample(policy)
    except FAILURES:
        report["host"] = {"status": "unavailable"}
    paths = {}
    try:
        root = Path(docker("info", "--format", "{{.DockerRootDir}}", timeout=15))
        if not root.is_absolute():
            raise Refusal("Docker root unavailable")
        paths["docker_data"] = root
    except FAILURES:
        report["filesystems"]["docker_data"] = {"status": "unavailable"}
    for name in CONTOURS:
        target = targets.get(name)
        if target is None:
            report["contours"][name] = {"service": "unconfigured", "deployment": "unknown",
                                       "backup": {"status": "not_checked", "integrity": "not_checked"}}
            report["filesystems"][name + "_backup"] = {"status": "unavailable"}
            report["filesystems"][name + "_data"] = {"status": "unavailable"}
            continue
        report["contours"][name] = contour_sample(name, target, policy, verify_hash=verify_hash)
        directory = target.directory / "backups"
        paths[name + "_backup"] = directory if directory.exists() else target.directory
        # A named volume may be on a different filesystem from DockerRootDir.
        # These are independent observations; never sum free bytes.
        try:
            if report["contours"][name]["service"] != "pass":
                raise Refusal("Volume not verified")
            mount = Path(inspect("volume", target.volume)["Mountpoint"])
            if not mount.is_absolute():
                raise Refusal("Volume mount unavailable")
            paths[name + "_data"] = mount
        except FAILURES:
            report["filesystems"][name + "_data"] = {"status": "unavailable"}
    for name, path in paths.items():
        try:
            report["filesystems"][name] = disk_sample(path, policy)
        except FAILURES:
            report["filesystems"][name] = {"status": "unavailable"}
    report["status"] = "pass" if (
        report["host"]["status"] == "pass"
        and all(value["status"] == "pass" for value in report["filesystems"].values())
        and all(value["service"] == "pass" and value["deployment"] in ("ready", "maintenance-ready")
                and value["backup"]["status"] == "pass"
                for value in report["contours"].values())) else "attention"
    return report


def operations_directory():
    if os.geteuid() != 0:
        raise Refusal("Root operator required")
    base = Path("/etc/hypercord/operations")
    for parent in (Path("/etc"), base.parent):
        st = parent.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022:
            raise Refusal("Untrusted configuration ancestor")
    owned(base, directory=True)
    return base


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-backups", action="store_true",
                        help="read recorded local archive bytes and verify their hashes under shared locks")
    args = parser.parse_args()
    base = operations_directory()
    policy = thresholds(private_record(base / "readiness.json"))
    if not policy["require_initialized"]["production"]:
        raise Refusal("Production initialization must be required")
    targets = {}
    for name, loader in (("development", lambda: load_target("dev", restricted=True)),
                         ("staging", lambda: load_target("stage", restricted=True)),
                         ("production", load_production)):
        try:
            targets[name] = loader()
        except FAILURES:
            continue
    report = snapshot(targets, policy, verify_hash=args.verify_backups)
    print(json.dumps(report, sort_keys=True))
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except FAILURES:
        print("Readiness snapshot unavailable: invalid or missing trusted configuration", file=sys.stderr)
        sys.exit(2)
