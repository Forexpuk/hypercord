#!/usr/bin/env python3
"""Opt-in offline snapshot during an approved UTC maintenance window.

No deployment, image pull, automatic restoration, retention or scheduler.
Only the exact previously observed container may be stopped and restarted.
"""
import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from types import SimpleNamespace
import uuid

from operations_readiness import operations_directory
from production_rollout import load_production
from rollout import (BACKUP_IMAGE, DIGEST, IMAGE, Refusal, backup, bind_observed_instance,
                     docker, inspect, load_target, owned, private_record, require,
                     require_stage_unleased, retain_deployment_record, save, target_lock)

ENVIRONMENTS = ("development", "staging", "production")
FAILURES = (Refusal, OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.TimeoutExpired)


def utcnow():
    return datetime.now(timezone.utc)


def minute(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value),
            "Invalid UTC maintenance window")
    hours, minutes = map(int, value.split(":"))
    return hours * 60 + minutes


def validate_policy(config):
    require(set(config) == {"schema", "contours"} and type(config["schema"]) is int
            and config["schema"] == 1 and isinstance(config["contours"], dict)
            and set(config["contours"]) == set(ENVIRONMENTS), "Invalid backup policy")
    for item in config["contours"].values():
        require(isinstance(item, dict) and set(item) == {"enabled", "start_utc", "end_utc",
                "min_remaining_seconds", "min_interval_seconds", "min_free_mib"}
                and type(item["enabled"]) is bool, "Invalid contour backup policy")
        start, end = minute(item["start_utc"]), minute(item["end_utc"])
        require(start != end, "Maintenance window must not span an entire day")
        for key in ("min_remaining_seconds", "min_interval_seconds", "min_free_mib"):
            require(type(item[key]) is int and 0 < item[key] <= 10**9, "Invalid backup threshold")
        require(item["min_remaining_seconds"] <= ((end - start) % 1440) * 60,
                "Maintenance window shorter than required lead time")
    return config


def last_capture(directory, state, contour):
    """Find the latest captured archive in contour-scoped append-only history.

    Deployment records are replaced by successful rollouts. Snapshot evidence
    is retained separately, so it remains the interval authority afterwards.
    """
    owned(directory, directory=True)
    captures = []
    legacy = state.get("periodic_backup")
    if legacy is not None:
        require(isinstance(legacy, dict) and "captured_at" in legacy,
                "Invalid legacy periodic backup state")
        captures.append(capture_timestamp(legacy["captured_at"]))

    history = directory / "snapshots"
    if history.exists() or history.is_symlink():
        owned(history, directory=True)
        for path in sorted(history.iterdir()):
            require(re.fullmatch(r"[0-9a-f]{32}\.json", path.name) is not None,
                    "Invalid periodic snapshot history entry")
            record = private_record(path)
            require(type(record.get("schema")) is int and record["schema"] == 1
                    and record.get("snapshot_id") == path.stem
                    and record.get("contour") == contour
                    and record.get("phase") in ("pending", "ready", "failed", "recovery-required"),
                    "Invalid periodic snapshot history record")
            backup_record = record.get("backup")
            if backup_record is None:
                require(record["phase"] != "ready", "Ready periodic snapshot has no archive")
                continue
            require(isinstance(backup_record, dict)
                    and set(backup_record) == {"file", "sha256", "captured_at"}
                    and isinstance(backup_record["file"], str)
                    and backup_record["file"].startswith("backups/")
                    and not Path(backup_record["file"]).is_absolute()
                    and ".." not in Path(backup_record["file"]).parts
                    and isinstance(backup_record["sha256"], str)
                    and re.fullmatch(r"[0-9a-f]{64}", backup_record["sha256"]),
                    "Invalid periodic snapshot archive evidence")
            captures.append(capture_timestamp(backup_record["captured_at"]))

    if not captures:
        return None
    latest = max(captures, key=datetime.fromisoformat)
    return {"captured_at": latest}


def capture_timestamp(value):
    require(isinstance(value, str) and 1 <= len(value) <= 64,
            "Invalid periodic backup timestamp")
    try:
        captured = datetime.fromisoformat(value)
    except ValueError as exc:
        raise Refusal("Invalid periodic backup timestamp") from exc
    require(captured.tzinfo is not None and captured.utcoffset() is not None,
            "Periodic backup timestamp must include a timezone")
    return value


def admit(policy, state, *, now=None):
    now = now or utcnow()
    require(policy["enabled"] is True, "Periodic backup disabled")
    seconds = now.hour * 3600 + now.minute * 60 + now.second + now.microsecond / 10**6
    start, end = minute(policy["start_utc"]), minute(policy["end_utc"])
    elapsed = (seconds - start * 60) % 86400
    require(elapsed <= ((end - start) % 1440) * 60 - policy["min_remaining_seconds"],
            "Outside approved maintenance start window")
    prior = state.get("periodic_backup")
    if prior is not None:
        captured = datetime.fromisoformat(capture_timestamp(prior["captured_at"]))
        require((now - captured).total_seconds() >= policy["min_interval_seconds"],
                "Periodic backup interval not reached")


def observe(target, state, production, *, healthy, allow_restart=False):
    if production:
        expected = state["observed"]
        current = target.observe(expected["digest"], healthy=healthy, expected_image=expected["image_id"])
        require(all(current[key] == expected[key] for key in (
            "digest", "image_id", "project", "volume", "network_id", "container_id",
            "runtime_shape", "policy_generation", "image_env_generation")),
            "Production identity or policy changed")
        container = target.container()
        if not allow_restart:
            require(current == expected, "Production instance changed")
        return container, current
    require(state.get("environment") == target.environment and state.get("project") == target.project
            and state.get("network_id") == target.network_id and DIGEST.fullmatch(state["digest"])
            and DIGEST.fullmatch(state["image_id"]), "Nonproduction state identity changed")
    image = state["image_id"] if "-lab-" in target.project else IMAGE + "@" + state["digest"]
    container = target.container(image)
    target.verify(container, state["image_id"], healthy=healthy)
    require(container["Id"] == state["container_id"]
            and target.application_policy() == state["application_policy"],
            "Nonproduction container or policy changed")
    if not allow_restart:
        require(container["State"]["StartedAt"] == state["started_at"], "Nonproduction instance changed")
    if not healthy:
        require(not container["State"]["Running"], "Previous application still running")
    return container, None


def take_snapshot(name, target, policy, *, wait=90):
    production = name == "production"
    require(name in ENVIRONMENTS and (production or target.environment == {
        "development": "dev", "staging": "stage"}[name]), "Wrong backup contour")
    target.validate()
    directory = target.deploy_dir if production else target.directory
    path = target.state_path if production else target.directory / "deployment.json"
    with target_lock(SimpleNamespace(directory=directory)):
        if production:
            from production_rollout import require_no_publication_hold
            require_no_publication_hold(target)
        if not production:
            require_stage_unleased(target)
        previous = private_record(path)
        require(previous.get("phase") in (("ready", "maintenance-ready") if production else ("ready",)),
                "Unresolved deployment; operator recovery required")
        metadata_directory = target.control if production else target.directory
        prior_capture = last_capture(metadata_directory, previous, name)
        admit(policy, {"periodic_backup": prior_capture} if prior_capture is not None else {})
        container, observed = observe(target, previous, production, healthy=True)
        if production:
            target.ensure_available(observed)
        # Fail before downtime if the pinned backup utility or storage is unavailable.
        inspect("image", BACKUP_IMAGE)
        archives = target.directory / "backups"
        archives.mkdir(mode=0o700, exist_ok=True)
        owned(archives, directory=True)
        fs = os.statvfs(archives)
        require(fs.f_bavail * fs.f_frsize // 1024**2 >= policy["min_free_mib"],
                "Insufficient approved backup free space")
        history = (target.control if production else target.directory) / "snapshots"
        history.mkdir(mode=0o700, exist_ok=True)
        owned(history, directory=True)
        snapshot_id = uuid.uuid4().hex
        history_path = history / (snapshot_id + ".json")
        before_id = container["Id"]
        before_start = container["State"]["StartedAt"]
        maintenance_started = time.monotonic()
        evidence = {"schema": 1, "snapshot_id": snapshot_id, "contour": name,
                    "phase": "pending", "project": target.project, "volume": target.volume,
                    "digest": previous["observed"]["digest"] if production else previous["digest"],
                    "source_sha": previous["subject"]["source_sha"] if production else previous["source_sha"],
                    "image_id": container["Image"], "container_id": before_id,
                    "previous_started_at": before_start, "previous_phase": previous["phase"],
                    "started_at": utcnow().isoformat(), "backup": None}
        # Preserve the exact prior observation before any maintenance changes
        # its instance identity. History is evidence, never current authority.
        prior_id = retain_deployment_record(target.control if production else target.directory, previous)
        evidence["prior_maintenance_record_id"] = prior_id
        # Last check immediately before persisting a pending maintenance fence.
        admit(policy, previous)
        save(history_path, evidence)
        pending = dict(previous, phase="pending", maintenance_id=snapshot_id,
                       prior_maintenance_record_id=prior_id)
        save(path, pending)

        def finish(*, success):
            # Restart only the exact old container; no compose up or rollback.
            target.validate()
            running = inspect("container", before_id)["State"]["Running"]
            current, _ = observe(target, previous, production, healthy=running, allow_restart=True)
            require(current["Id"] == before_id, "Maintenance container changed")
            if not current["State"]["Running"]:
                docker("start", before_id)
            deadline = time.monotonic() + wait
            while True:
                try:
                    current, current_observed = observe(target, previous, production, healthy=True,
                                                        allow_restart=True)
                    break
                except Refusal:
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(0.5)
            state = dict(previous, prior_maintenance_record_id=prior_id)
            if production:
                # A restart is not the previously accepted deployment receipt.
                # Preserve old promotion evidence but refuse receipt replay.
                state.update(phase="maintenance-ready", observed=current_observed)
            elif current["State"]["StartedAt"] != before_start:
                bind_observed_instance(state, current)
            evidence.update(phase="ready" if success else "failed",
                            resumed_started_at=current["State"]["StartedAt"],
                            finished_at=utcnow().isoformat(),
                            maintenance_duration_ms=int((time.monotonic() - maintenance_started) * 1000))
            if success:
                state["periodic_backup"] = dict(evidence["backup"], snapshot_id=snapshot_id)
            state["last_maintenance_id"] = snapshot_id
            save(history_path, evidence)
            save(path, state)

        try:
            docker("stop", before_id, timeout=60)
        except BaseException:
            # A failed or timed-out client call does not establish whether the
            # daemon has completed the stop. Even a current observation cannot
            # exclude an outstanding stop. Never restart or capture in this state.
            reason = "maintenance-stop-unconfirmed"
            save(path, dict(pending, phase="recovery-required", recovery_reason=reason))
            evidence.update(phase="recovery-required", recovery_reason=reason,
                            finished_at=utcnow().isoformat(),
                            maintenance_duration_ms=int((time.monotonic() - maintenance_started) * 1000))
            save(history_path, evidence)
            raise
        try:
            stopped, _ = observe(target, previous, production, healthy=False, allow_restart=True)
            require(stopped["Id"] == before_id and stopped["State"]["ExitCode"] == 0
                    and stopped["State"]["StartedAt"] == before_start,
                    "Application did not stop gracefully")
            evidence["backup"] = backup(target, pull_policy="never")
            save(history_path, evidence)
        except BaseException:
            try:
                finish(success=False)
            except BaseException:
                evidence.update(phase="recovery-required", finished_at=utcnow().isoformat(),
                                maintenance_duration_ms=int((time.monotonic() - maintenance_started) * 1000))
                save(history_path, evidence)
                save(path, dict(pending, phase="recovery-required"))
                raise
            raise
        try:
            finish(success=True)
        except BaseException:
            evidence.update(phase="recovery-required", finished_at=utcnow().isoformat(),
                                maintenance_duration_ms=int((time.monotonic() - maintenance_started) * 1000))
            save(history_path, evidence)
            save(path, dict(pending, phase="recovery-required"))
            raise
        return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("contour", choices=ENVIRONMENTS)
    args = parser.parse_args()
    base = operations_directory()
    policy = validate_policy(private_record(base / "backup-policy.json"))["contours"][args.contour]
    require(policy["enabled"], "Periodic backup disabled")
    # Serialize periodic captures across this single VPS. No scheduler is installed.
    with target_lock(SimpleNamespace(directory=base)):
        target = (load_production() if args.contour == "production" else
                  load_target({"development": "dev", "staging": "stage"}[args.contour], restricted=True))
        take_snapshot(args.contour, target, policy)
    print("Consistent local snapshot and same-container recovery verified")


if __name__ == "__main__":
    try:
        main()
    except FAILURES:
        print("Periodic snapshot refused or failed; inspect private records", file=sys.stderr)
        sys.exit(1)
