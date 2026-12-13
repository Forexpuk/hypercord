#!/usr/bin/env python3
"""Operator-only DEV/STAGE application deployment; never grant as arbitrary sudo."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import gzip
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from decimal import Decimal
from datetime import datetime, timedelta, timezone

IMAGE = "ghcr.io/nexxrt/hypercord"
BACKUP_IMAGE = "alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2"
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
COMPOSE = Path(__file__).resolve().with_name("compose.vps.yml")
MAX_STAGE_LEASE_HOURS = 48
# Production has a cooperative command deadline and a distinct recovery reserve.
PROMOTION_WORK_SECONDS = 40 * 60
PROMOTION_RECOVERY_SECONDS = 10 * 60
BACKUP_CLEANUP_RESERVE_SECONDS = 180
_COMMAND_DEADLINE = ContextVar("command_deadline", default=None)


@contextmanager
def command_deadline(deadline):
    token = _COMMAND_DEADLINE.set(deadline)
    try:
        yield
    finally:
        _COMMAND_DEADLINE.reset(token)


def bounded_timeout(maximum):
    deadline = _COMMAND_DEADLINE.get()
    if deadline is None:
        return maximum
    remaining = deadline - time.monotonic()
    require(remaining > 0, "Production transaction budget exhausted")
    return min(maximum, remaining)


def reserve_deadline(seconds):
    deadline = _COMMAND_DEADLINE.get()
    return None if deadline is None else deadline - seconds


def check_deadline():
    bounded_timeout(1)



class Refusal(RuntimeError):
    pass


class DockerLaunchRefused(Refusal):
    """The Docker command was refused before calling subprocess.run."""


def require(condition, reason):
    if not condition:
        raise Refusal(reason)


def docker(*args, env=None, stdout=subprocess.PIPE, timeout=120):
    # Do not inherit Compose overrides, an alternate Docker endpoint or proxies.
    clean = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root" if os.geteuid() == 0 else os.environ.get("HOME", "/root")}
    if env:
        clean.update(env)
    try:
        limit = bounded_timeout(timeout)
    except Refusal as exc:
        # Only admission failures before subprocess creation carry this type.
        # A timeout or error from subprocess.run is not proof of no execution.
        raise DockerLaunchRefused(str(exc)) from exc
    result = subprocess.run(
        ["docker", "--host", "unix:///var/run/docker.sock", *args],
        env=clean, stdout=stdout, stderr=subprocess.PIPE, timeout=limit, check=False,
    )
    if result.returncode:
        # Docker/Compose diagnostics can contain runtime environment values.
        raise Refusal(f"Docker operation failed: {args[0]} (exit {result.returncode})")
    return result.stdout.decode().strip() if stdout == subprocess.PIPE else None


PUBLIC_PRODUCTION_HEALTH = "https://hc.nexxrt.com/healthz"


def verify_public_health(version):
    """Check only the canonical production route, with normal TLS verification."""
    require(isinstance(version, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})", version),
            "Invalid expected public production version")
    # No caller-supplied URL, redirects, credentials or insecure TLS mode.
    # The normal network and trust configuration is retained. Bound both
    # transfer size and total subprocess time; never log response contents.
    try:
        result = subprocess.run(["/usr/bin/curl", "--disable", "--silent", "--show-error", "--fail",
                                 "--proto", "=https", "--max-redirs", "0", "--connect-timeout", "4",
                                 "--max-time", "10", "--max-filesize", "16384",
                                 "--header", "Cache-Control: no-cache", "--header", "Accept: application/json",
                                 "--write-out", "\n%{http_code}", PUBLIC_PRODUCTION_HEALTH],
                                capture_output=True, timeout=bounded_timeout(12), check=False)
        body, sep, status = result.stdout.rpartition(b"\n")
        require(result.returncode == 0 and sep and status == b"200" and len(body) <= 16384,
                "Public production HTTPS health check failed")
        def unique(items):
            value = {}
            for key, item in items:
                require(key not in value, "Duplicate public health field")
                value[key] = item
            return value
        data = json.loads(body, object_pairs_hook=unique)
        require(isinstance(data, dict) and data.get("ok") is True and data.get("version") == version,
                "Public production health or version mismatch")
    except (OSError, ValueError, UnicodeError, RecursionError, subprocess.TimeoutExpired) as exc:
        raise Refusal("Public production HTTPS health check failed") from exc
    check_deadline()


def require_config_digest_store():
    """The deployment evidence protocol binds the OCI config digest to Docker Id.

    Fresh Engine 29 installations can use a containerd store whose image IDs
    instead identify OCI descriptors. Do not mix those identity namespaces.
    Only the tested classic overlay2 backend is admitted by this protocol.
    """
    def unique(items):
        value = {}
        for key, item in items:
            require(key not in value, "Ambiguous Docker image store metadata")
            value[key] = item
        return value

    try:
        data = json.loads(docker("info", "--format", '{"driver":{{json .Driver}},"status":{{json .DriverStatus}}}',
                                 timeout=10), object_pairs_hook=unique)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Refusal("Invalid Docker image store metadata") from exc
    require(isinstance(data, dict) and set(data) == {"driver", "status"}
            and data["driver"] == "overlay2" and isinstance(data["status"], list)
            and bool(data["status"]), "Unsupported Docker image store; classic overlay2 required")
    pairs = data["status"]
    require(all(isinstance(pair, list) and len(pair) == 2
                and all(isinstance(item, str) for item in pair) for pair in pairs),
            "Invalid Docker image store metadata")
    status = dict(pairs)
    require(len(status) == len(pairs) and "driver-type" not in status
            and bool(status.get("Backing Filesystem")) and status.get("Supports d_type") == "true",
            "Unsupported or ambiguous Docker image store; classic overlay2 required")


def inspect(kind, target, *, timeout=120):
    values = json.loads(docker(kind, "inspect", target, timeout=timeout))
    require(isinstance(values, list) and len(values) == 1, "Ambiguous Docker identity")
    return values[0]


def owned(path, *, directory=False):
    st = path.lstat()
    require((stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode))
            and st.st_uid == os.geteuid() and not st.st_mode & 0o077,
            f"Expected private operator-owned {'directory' if directory else 'file'}: {path.name}")


def save(path, record):
    # Serialize once, before touching the destination. Callers that need a
    # receipt can bind it to these exact bytes without a post-install read.
    data = (json.dumps(record, sort_keys=True) + "\n").encode("utf-8")
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    fd, name = tempfile.mkstemp(prefix=".deployment-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
        fd = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        if os.path.exists(name):
            os.unlink(name)
    return digest


def retain_deployment_record(directory, record):
    """Preserve superseded private deployment evidence under the caller's lock.

    No pruning or implicit authorization to restore an old snapshot.
    """
    history = directory / "deployment-history"
    history.mkdir(mode=0o700, exist_ok=True)
    owned(history, directory=True)
    # Persist the directory entry even on a retry after an interrupted mkdir.
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    record_id = uuid.uuid4().hex
    path = history / (record_id + ".json")
    require(not path.exists() and not path.is_symlink(), "Deployment history collision")
    save(path, {"schema": 1, "retained_at": datetime.now(timezone.utc).isoformat(),
                "record": record})
    return record_id


@contextmanager
def target_lock(target):
    lock_path = target.directory / ".deploy.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+") as lock:
        owned(lock_path)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Refusal("Another deployment holds the target lock") from exc
        yield


def private_record_snapshot(path):
    """Return the parsed private record and the exact bounded bytes parsed."""
    owned(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
                and not st.st_mode & 0o077, "Expected private operator-owned file")
        raw = stream.read(65537)
    require(len(raw) <= 65536, "Private record too large")

    def unique(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate private record field")
            result[key] = value
        return result

    result = json.loads(raw, object_pairs_hook=unique)
    require(isinstance(result, dict), "Invalid private record")
    return result, raw


def private_record(path):
    return private_record_snapshot(path)[0]


def lease_active(record, now=None):
    now = now or datetime.now(timezone.utc)
    require(type(record.get("schema")) is int and record["schema"] == 1
            and record.get("phase") in ("active", "revoked")
            and isinstance(record.get("lease_id"), str)
            and re.fullmatch(r"[0-9a-f]{32}", record["lease_id"]), "Invalid STAGE lease")
    issued = datetime.fromisoformat(record["issued_at"])
    expires = datetime.fromisoformat(record["expires_at"])
    require(issued.tzinfo is not None and expires.tzinfo is not None
            and issued <= now and issued < expires <= issued + timedelta(hours=MAX_STAGE_LEASE_HOURS),
            "Invalid STAGE lease timestamps")
    return record["phase"] == "active" and now < expires


def stage_lease(target):
    path = target.directory / "acceptance-lease.json"
    if path.exists() or path.is_symlink():
        return private_record(path)
    return None


def require_stage_unleased(target):
    if target.environment == "stage":
        lease = stage_lease(target)
        require(lease is None or not lease_active(lease), "STAGE acceptance lease is active")


@dataclass(frozen=True)
class Target:
    environment: str
    directory: Path
    project: str
    network_id: str
    cpu: str
    memory: str
    registry_config: Path | None = None

    def validate(self):
        require_config_digest_store()
        require(self.environment in ("dev", "stage"), "Nonproduction environment required")
        # Suffixes are only used by disposable integration tests. CLI fixes the project.
        require(re.fullmatch(r"hypercord-" + self.environment + r"(?:-lab-[0-9a-f]{16})?", self.project),
                "Invalid nonproduction project identity")
        require(re.fullmatch(r"[0-9a-f]{64}", self.network_id), "Expected pinned network ID")
        require(re.fullmatch(r"(?:[1-9][0-9]*|0\.[0-9]*[1-9][0-9]*|[1-9][0-9]*\.[0-9]+)", self.cpu),
                "Invalid CPU limit")
        require(re.fullmatch(r"[1-9][0-9]*[mk]", self.memory), "Invalid memory limit")
        owned(self.directory, directory=True)
        owned(self.directory / "runtime.env")
        if self.registry_config is not None:
            require(self.registry_config == self.directory / "registry", "Unexpected registry config path")
            owned(self.registry_config, directory=True)
            owned(self.registry_config / "config.json")
        network = inspect("network", self.project + "_edge")
        require(network["Id"] == self.network_id and network["Internal"] is True
                and network["Driver"] == "bridge", "Unexpected edge network")

    def application_policy(self):
        # Private metadata detects replacement/edits without persisting secret
        # values or unsalted hashes of low-entropy runtime settings.
        runtime = self.directory / "runtime.env"
        owned(runtime)
        st = runtime.lstat()
        return {
            "network_id": self.network_id, "project": self.project,
            "cpu": self.cpu, "memory": self.memory,
            "compose_sha256": hashlib.sha256(COMPOSE.read_bytes()).hexdigest(),
            "runtime_file": [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns],
        }

    @property
    def volume(self):
        return self.project + "_app_data"

    def compose(self, image, *args, timeout=120):
        return docker("compose", "--env-file", "/dev/null", "-f", str(COMPOSE),
                      "-p", self.project, *args, timeout=timeout, env={
                          "NONPROD_IMAGE": image,
                          "NONPROD_EDGE_NETWORK": self.project + "_edge",
                          "NONPROD_ENV_FILE": str(self.directory / "runtime.env"),
                          "NONPROD_UPSTREAM": self.project + "-upstream",
                          "NONPROD_CPU_LIMIT": self.cpu,
                          "NONPROD_MEMORY_LIMIT": self.memory,
                      })

    def container(self, image):
        ids = self.compose(image, "ps", "--all", "-q", "nonprod-app").splitlines()
        require(len(ids) <= 1, "Ambiguous nonproduction service")
        return inspect("container", ids[0]) if ids else None

    def volume_exists(self):
        names = docker("volume", "ls", "--format", "{{.Name}}").splitlines()
        if self.volume not in names:
            return False
        volume = inspect("volume", self.volume)
        labels = volume.get("Labels") or {}
        require(volume["Driver"] == "local" and not volume.get("Options")
                and labels.get("com.docker.compose.project") == self.project
                and labels.get("com.docker.compose.volume") == "app_data",
                "Unexpected nonproduction volume identity")
        return True

    def verify(self, container, image_id, *, healthy):
        require(container is not None, "Missing application container")
        labels = container["Config"].get("Labels") or {}
        mounts = container["Mounts"]
        networks = container["NetworkSettings"]["Networks"]
        require(labels.get("com.docker.compose.project") == self.project
                and labels.get("com.docker.compose.service") == "nonprod-app"
                and container["Image"] == image_id
                and len(mounts) == 1 and mounts[0]["Type"] == "volume"
                and mounts[0]["Name"] == self.volume and mounts[0]["Destination"] == "/data"
                and set(networks) == {self.project + "_edge"}
                and networks[self.project + "_edge"]["NetworkID"] == self.network_id
                and not container["HostConfig"]["PortBindings"]
                and not container["HostConfig"]["Privileged"]
                and container["HostConfig"]["ReadonlyRootfs"]
                and {str(cap).upper() for cap in container["HostConfig"].get("CapDrop") or []} == {"ALL"}
                and not container["HostConfig"].get("CapAdd")
                and any(option in ("no-new-privileges", "no-new-privileges:true")
                        for option in container["HostConfig"].get("SecurityOpt") or [])
                and container["Config"]["User"] == "10001:10001"
                and container["HostConfig"]["PidsLimit"] == 128
                and container["HostConfig"]["NanoCpus"] == int(Decimal(self.cpu) * 10**9)
                and container["HostConfig"]["Memory"] == int(self.memory[:-1]) * (
                    1024**2 if self.memory[-1] == "m" else 1024),
                "Container image, storage or isolation does not match the target")
        require(self.volume_exists(), "Expected data volume missing")
        users = docker("ps", "-aq", "--no-trunc", "--filter", f"volume={self.volume}").splitlines()
        require(users == [container["Id"]], "Data volume is also attached to another container")
        if healthy:
            require(container["State"].get("Running")
                    and container["State"].get("Health", {}).get("Status") == "healthy",
                    "Application is not healthy")
            docker("exec", container["Id"], "wget", "-q", "-O", "/dev/null",
                   "http://127.0.0.1:8080/healthz", timeout=10)


def remove_backup_container(name, volume, token):
    # The create request may have completed even if its CLI did not return.
    # Identify only this attempt's container; never remove a foreign attachment.
    def matching():
        return docker("ps", "-aq", "--no-trunc", "--filter", f"name=^/{name}$", timeout=30).splitlines()
    ids = matching()
    require(len(ids) <= 1, "Ambiguous backup container identity")
    if ids:
        container = inspect("container", ids[0], timeout=30)
        require(container["Id"] == ids[0] and container["Name"] == "/" + name
                and (container["Config"].get("Labels") or {}).get("hypercord.backup-attempt") == token
                and len(container["Mounts"]) == 1
                and container["Mounts"][0].get("Name") == volume
                and container["Mounts"][0].get("RW") is False,
                "Backup container identity changed; operator reconciliation required")
        docker("rm", "-f", ids[0], timeout=30)
    require(not matching(), "Backup container cleanup not confirmed")


def backup(target, *, pull_policy="missing"):
    require(pull_policy in ("missing", "never"), "Invalid backup utility pull policy")
    # The caller has stopped the exact data writer before entering. Record
    # a conservative capture timestamp, not a mutable filesystem mtime.
    captured_at = datetime.now(timezone.utc).isoformat()
    directory = target.directory / "backups"
    directory.mkdir(mode=0o700, exist_ok=True)
    owned(directory, directory=True)
    fd, name = tempfile.mkstemp(prefix="data-", suffix=".tar.gz", dir=directory)
    path = Path(name)
    try:
        with os.fdopen(fd, "wb") as out:
            token = uuid.uuid4().hex
            container_name = "hc-offline-backup-" + token
            try:
                # Retain time for the four bounded cleanup calls even when
                # the capture exhausts its part of the production budget.
                with command_deadline(reserve_deadline(BACKUP_CLEANUP_RESERVE_SECONDS)):
                    container_id = docker("create", "--name", container_name,
                           "--label", "hypercord.backup-attempt=" + token,
                           "--pull=" + pull_policy, "--network", "none", "--read-only",
                           "--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt",
                           "no-new-privileges", "--mount",
                           f"type=volume,src={target.volume},dst=/data,readonly",
                           BACKUP_IMAGE, "tar", "-czf", "-", "-C", "/data", ".", timeout=300)
                    require(re.fullmatch(r"[0-9a-f]{64}", container_id), "Invalid backup container ID")
                    docker("start", "--attach", container_id, stdout=out, timeout=300)
            finally:
                remove_backup_container(container_name, target.volume, token)
            out.flush()
            os.fsync(out.fileno())
        # Read all regular-file contents, not only the archive header.
        with tarfile.open(path, "r:gz") as archive:
            require(archive.next() is not None, "Empty backup archive")
        with tarfile.open(path, "r:gz") as archive:
            for member in archive:
                check_deadline()
                if member.isfile():
                    stream = archive.extractfile(member)
                    require(stream is not None, "Unreadable backup member")
                    with stream:
                        while stream.read(1024 * 1024):
                            check_deadline()
        # Consume the gzip trailer as well, including its CRC.
        with gzip.open(path, "rb") as stream:
            while stream.read(1024 * 1024):
                check_deadline()
        checksum_state = hashlib.sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                check_deadline()
                checksum_state.update(chunk)
        checksum = checksum_state.hexdigest()
        check_deadline()
        fd = os.open(directory, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return {"file": str(path.relative_to(target.directory)), "sha256": checksum,
                "captured_at": captured_at}
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def bind_observed_instance(record, container):
    record.update(deployment_id=uuid.uuid4().hex, container_id=container["Id"],
                  started_at=container["State"]["StartedAt"])


def rollout(target, image_ref, source_sha, expected_previous, *, lab=False, wait=90,
            authorize=None):
    target.validate()
    require(SHA.fullmatch(source_sha), "Invalid source SHA")
    require(expected_previous == "none" or DIGEST.fullmatch(expected_previous),
            "Invalid expected predecessor")
    if lab:
        require(re.fullmatch(r"hypercord-(dev|stage)-lab-[0-9a-f]{16}", target.project)
                and DIGEST.fullmatch(image_ref), "Local image IDs are for disposable labs only")
        digest = image_ref
    else:
        require(image_ref.startswith(IMAGE + "@"), "Expected canonical registry image")
        digest = image_ref.split("@", 1)[1]
        require(DIGEST.fullmatch(digest), "Expected immutable registry digest")
    state_path = target.directory / "deployment.json"
    with target_lock(target):
        require_stage_unleased(target)
        if authorize is not None:
            authorize()
        previous = None
        if state_path.exists() or state_path.is_symlink():
            owned(state_path)
            previous = private_record(state_path)
            require(previous.get("phase") == "ready", "Unresolved deployment; operator recovery required")
            require(previous.get("environment") == target.environment
                    and previous.get("project") == target.project
                    and previous.get("network_id") == target.network_id,
                    "Deployment state belongs to another instance")
        require((previous["digest"] if previous else "none") == expected_previous,
                "Expected predecessor changed")
        current = target.container(image_ref)
        exists = target.volume_exists()
        if previous:
            require(exists, "Recorded data volume is missing")
            require(DIGEST.fullmatch(previous["image_id"]), "Invalid recorded image ID")
            target.verify(current, previous["image_id"], healthy=True)
        else:
            require(current is None and not exists, "Existing unrecorded application or data; reconcile manually")
        if not lab:
            registry_env = {"DOCKER_CONFIG": str(target.registry_config)} if target.registry_config else None
            docker("pull", image_ref, timeout=300, env=registry_env)
        candidate = inspect("image", image_ref)
        image_id = candidate["Id"]
        require(DIGEST.fullmatch(image_id), "Invalid candidate image ID")
        if not lab:
            require((candidate["Config"].get("Labels") or {}).get(
                    "org.opencontainers.image.revision") == source_sha, "Candidate source SHA mismatch")
        if previous and previous["digest"] == digest:
            require(previous["image_id"] == image_id and previous["source_sha"] == source_sha,
                    "Recorded candidate identity mismatch")
            # A restart or recreation invalidates previously issued runtime evidence.
            require(previous.get("container_id") == current["Id"]
                    and previous.get("started_at") == current["State"]["StartedAt"],
                    "Running instance changed; operator reconciliation required")
            require(previous.get("application_policy") == target.application_policy(),
                    "Application policy changed; operator reconciliation required")
            if authorize is not None:
                authorize()
            return previous
        target.compose(image_ref, "config", "--quiet")
        if authorize is not None:
            authorize()
        application_policy = target.application_policy()
        record = {"phase": "pending", "environment": target.environment, "project": target.project,
                  "network_id": target.network_id, "digest": digest, "image_id": image_id,
                  "source_sha": source_sha, "previous": previous and {
                      k: previous[k] for k in ("digest", "image_id", "source_sha")},
                  "backup": None, "application_policy": application_policy,
                  "created_at": datetime.now(timezone.utc).isoformat()}
        if previous is not None:
            record["prior_record_id"] = retain_deployment_record(target.directory, previous)
        save(state_path, record)
        candidate_started = False
        try:
            if previous:
                target.compose(previous["image_id"], "stop", "nonprod-app")
                stopped = target.container(previous["image_id"])
                target.verify(stopped, previous["image_id"], healthy=False)
                require(stopped["Id"] == current["Id"] and not stopped["State"]["Running"],
                        "Previous application changed or is still running")
                record["backup"] = backup(target)
                save(state_path, record)
                if authorize is not None:
                    authorize()
            candidate_started = True
            target.compose(image_ref, "up", "-d", "--no-deps", "--pull", "never",
                           "--wait", "--wait-timeout", str(wait), "nonprod-app", timeout=wait + 30)
            observed = target.container(image_ref)
            target.verify(observed, image_id, healthy=True)
            require(target.application_policy() == application_policy, "Application policy changed during deployment")
            bind_observed_instance(record, observed)
            record["phase"] = "ready"
            save(state_path, record)
            return record
        except BaseException:
            # After any attempt to run new code, schema compatibility is unknown.
            # Do not restart the old binary on potentially migrated state.
            if candidate_started:
                try:
                    target.compose(image_ref, "stop", "nonprod-app")
                finally:
                    record["phase"] = "recovery-required"
                    save(state_path, record)
            elif previous:
                try:
                    # Resume the captured container, not the current Compose
                    # configuration, which may contain the candidate settings.
                    previous_id = current["Id"]
                    observed = inspect("container", previous_id)
                    require(observed["Id"] == previous_id, "Previous container identity changed")
                    target.verify(observed, previous["image_id"], healthy=False)
                    if not observed["State"]["Running"]:
                        docker("start", previous_id)
                    deadline = time.monotonic() + wait
                    while True:
                        observed = inspect("container", previous_id)
                        require(observed["Id"] == previous_id, "Previous container identity changed")
                        target.verify(observed, previous["image_id"], healthy=False)
                        try:
                            target.verify(observed, previous["image_id"], healthy=True)
                            break
                        except Refusal:
                            if time.monotonic() >= deadline:
                                raise
                            time.sleep(0.5)
                    require(previous.get("application_policy") == target.application_policy(),
                            "Previous application policy changed; operator reconciliation required")
                    bind_observed_instance(previous, observed)
                    record["phase"] = "aborted"
                    previous["last_aborted_record_id"] = retain_deployment_record(target.directory, record)
                    save(state_path, previous)
                except BaseException:
                    record["phase"] = "recovery-required"
                    save(state_path, record)
                    raise
            raise


def load_target(environment, *, restricted=False):
    require(environment in ("dev", "stage"), "Nonproduction environment required")
    require(os.geteuid() == 0, "Operator root access required")
    base = Path("/etc/hypercord/nonproduction")
    directory = base / environment
    # Reject writable or symlinked ancestors before accepting trusted config.
    for path in (Path("/etc"), base.parent):
        st = path.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "Untrusted configuration ancestor")
    for path in (base, directory):
        owned(path, directory=True)
    config_path = directory / "target.json"
    owned(config_path)
    config = json.loads(config_path.read_text())
    require(set(config) == {"network_id", "cpu", "memory"}, "Unexpected target configuration")
    return Target(environment, directory, "hypercord-" + environment,
                  config["network_id"], config["cpu"], config["memory"],
                  directory / "registry" if restricted else None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=("dev", "stage"))
    parser.add_argument("digest")
    parser.add_argument("source_sha")
    parser.add_argument("expected_previous", help="Exact current digest, or none for an empty target")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Operator root access required; not an unrestricted sudo command")
    require(DIGEST.fullmatch(args.digest), "Invalid candidate digest")
    target = load_target(args.environment)
    result = rollout(target, IMAGE + "@" + args.digest, args.source_sha, args.expected_previous)
    print(json.dumps({k: result[k] for k in ("phase", "environment", "project", "digest", "image_id", "source_sha")}))


if __name__ == "__main__":
    try:
        main()
    except (Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        # Never dump raw configuration or subprocess output.
        print(f"Deployment refused: {exc if isinstance(exc, Refusal) else type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
