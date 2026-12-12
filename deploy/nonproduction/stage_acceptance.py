#!/usr/bin/env python3
"""Operator-only STAGE lease and independently signed review verification.

This does not authorize or execute production deployment.
"""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import uuid
from pathlib import Path

from candidate_evidence import Invalid, validate_record
from rollout import (DIGEST, SHA, MAX_STAGE_LEASE_HOURS, Refusal, lease_active, load_target,
                     owned, private_record, private_record_snapshot, require, save, stage_lease, target_lock,
                     bounded_timeout, check_deadline)

NAMESPACE = "hypercord-stage-acceptance"
PRINCIPAL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}")
CHECKS = frozenset(("ci", "security", "identity", "core", "media", "plugins",
                    "configuration", "migration", "recovery", "clients"))
MAX_EVIDENCE_BYTES = 16 * 1024 * 1024
LEASE_ID_RE = re.compile(r"[0-9a-f]{32}")


def _read_raw_lease_bytes(target):
    path = target.directory / "acceptance-lease.json"
    try:
        st = path.lstat()
    except FileNotFoundError:
        return None
    require(stat.S_ISREG(st.st_mode), "Lease path is not a regular file")
    require(st.st_uid == os.geteuid(), "Lease file owner mismatch")
    require((st.st_mode & 0o777) == 0o600, "Lease file mode must be 0600")
    owned(path)
    with path.open("rb") as stream:
        raw = stream.read(65537)
    require(len(raw) <= 65536, "Private record too large")
    return raw


def _ensure_history_directory(target):
    history_dir = target.directory / "acceptance-lease-history"
    try:
        st = history_dir.lstat()
    except FileNotFoundError:
        history_dir.mkdir(mode=0o700)
        st = history_dir.lstat()
    require(stat.S_ISDIR(st.st_mode), "History path is not a directory")
    require(st.st_uid == os.geteuid(), "History directory owner mismatch")
    require((st.st_mode & 0o777) == 0o700, "History directory mode must be 0700")
    owned(history_dir, directory=True)
    # The directory may exist after a failed mkdir/parent sync. Re-establish
    # durability before archiving or replacing the current lease on every retry.
    fd = os.open(target.directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return history_dir


def _cleanup_stale_history_temps(history_dir):
    """Remove crash-residue .history-*.tmp files from a validated history directory.

    Runs under target_lock. Fails closed on any unexpected file type, ownership,
    or permissions. Only regular non-symlink files owned by the effective user
    with mode 0600 and matching the exact .history-*.tmp pattern are unlinked.
    """
    removed = False
    for entry in history_dir.iterdir():
        if not (entry.name.startswith(".history-") and entry.name.endswith(".tmp")):
            continue
        try:
            st = entry.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(st.st_mode):
            raise Refusal(f"Stale history temp is a symlink: {entry.name}")
        if not stat.S_ISREG(st.st_mode):
            raise Refusal(f"Stale history temp is not a regular file: {entry.name}")
        if st.st_uid != os.geteuid():
            raise Refusal(f"Stale history temp owner mismatch: {entry.name}")
        if (st.st_mode & 0o777) != 0o600:
            raise Refusal(f"Stale history temp mode must be 0600: {entry.name}")
        entry.unlink()
        removed = True
    if removed:
        fd = os.open(history_dir, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _atomic_write_history(history_dir, lease_id, raw_bytes):
    """Write history file atomically without overwriting existing file.

    Uses a temp file + hard link (no-clobber) pattern. If the final file
    already exists, validates exact byte equality and leaves it unchanged.
    """
    require(LEASE_ID_RE.fullmatch(lease_id), "Invalid lease_id for history")
    import tempfile
    temp_fd, temp_name = tempfile.mkstemp(prefix=".history-", suffix=".tmp", dir=history_dir)
    temp_path = Path(temp_name)
    try:
        os.fchmod(temp_fd, 0o600)
        with os.fdopen(temp_fd, "wb") as out:
            out.write(raw_bytes)
            out.flush()
            os.fsync(out.fileno())
        final_path = history_dir / (lease_id + ".json")
        try:
            os.link(temp_name, final_path)
        except FileExistsError:
            st = final_path.lstat()
            require(stat.S_ISREG(st.st_mode), "Pre-existing history path is not a regular file")
            require(st.st_uid == os.geteuid(), "Pre-existing history file owner mismatch")
            require((st.st_mode & 0o777) == 0o600, "Pre-existing history file mode must be 0600")
            with final_path.open("rb") as existing:
                existing_bytes = existing.read(65537)
            require(len(existing_bytes) <= 65536, "Pre-existing history record too large")
            require(existing_bytes == raw_bytes,
                    "Pre-existing history record content mismatch")
        # An exact-match retry can follow a failed directory sync. Make the
        # existing link durable before the current lease may be replaced.
        fd = os.open(history_dir, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        try:
            temp_path.unlink()
        except OSError as exc:
            raise Refusal(f"Failed to clean up temporary history file: {exc}") from exc


def _validate_history_record(history_dir, lease_id):
    """Validate a single history record for use in evidence validation.

    Returns True if valid, raises Refusal if invalid.
    """
    path = history_dir / (lease_id + ".json")
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    require(stat.S_ISREG(st.st_mode), "History record is not a regular file")
    require(st.st_uid == os.geteuid(), "History record owner mismatch")
    require((st.st_mode & 0o777) == 0o600, "History record mode must be 0600")
    owned(path)
    raw = path.read_bytes()
    require(len(raw) <= 65536, "History record too large")

    record = private_record(path)
    require(record.get("lease_id") == lease_id, "History record lease_id mismatch")
    require(type(record.get("schema")) is int and record["schema"] == 1, "Invalid history schema")
    require(record.get("phase") in ("active", "revoked"), "Invalid history phase")
    return True


def _collect_valid_lease_ids(target, current_lease_id):
    """Collect all valid lease IDs: current + validated history records."""
    valid_ids = {current_lease_id} if current_lease_id else set()
    history_dir = target.directory / "acceptance-lease-history"
    try:
        st = history_dir.lstat()
    except FileNotFoundError:
        return valid_ids
    require(stat.S_ISDIR(st.st_mode), "History path is not a directory")
    require(not history_dir.is_symlink(), "History path is a symlink")
    require(st.st_uid == os.geteuid(), "History directory owner mismatch")
    require((st.st_mode & 0o777) == 0o700, "History directory mode must be 0700")
    owned(history_dir, directory=True)
    _cleanup_stale_history_temps(history_dir)
    for entry in history_dir.iterdir():
        match = LEASE_ID_RE.fullmatch(entry.name[:-5]) if entry.name.endswith(".json") else None
        if not (entry.is_file() and not entry.is_symlink() and match):
            raise Refusal(f"Invalid history entry: {entry.name}")
        lease_id = match.group(0)
        if not _validate_history_record(history_dir, lease_id):
            raise Refusal(f"Invalid history record: {lease_id}")
        valid_ids.add(lease_id)
    return valid_ids


def _check_evidence_orphans(target, valid_lease_ids):
    """Check for orphaned evidence directories.

    An evidence directory is valid only if its name matches a valid lease ID.
    Raises Refusal if any orphan found or if any entry is invalid.
    """
    evidence_root = target.directory / "acceptance-evidence"
    try:
        st = evidence_root.lstat()
    except FileNotFoundError:
        return
    require(stat.S_ISDIR(st.st_mode), "Evidence root is not a directory")
    require(not evidence_root.is_symlink(), "Evidence root is a symlink")
    require(st.st_uid == os.geteuid(), "Evidence root owner mismatch")
    require((st.st_mode & 0o777) == 0o700, "Evidence root mode must be 0700")
    owned(evidence_root, directory=True)
    for entry in evidence_root.iterdir():
        try:
            st = entry.lstat()
        except FileNotFoundError:
            raise Refusal(f"Evidence entry disappeared during scan: {entry.name}")
        require(stat.S_ISDIR(st.st_mode), f"Evidence entry is not a directory: {entry.name}")
        require(not entry.is_symlink(), f"Evidence entry is a symlink: {entry.name}")
        require(st.st_uid == os.geteuid(), f"Evidence directory owner mismatch: {entry.name}")
        require((st.st_mode & 0o777) == 0o700, f"Evidence directory mode must be 0700: {entry.name}")
        require(LEASE_ID_RE.fullmatch(entry.name), f"Evidence directory name is not a valid lease ID: {entry.name}")
        if entry.name not in valid_lease_ids:
            raise Refusal(f"Orphaned acceptance evidence directory: {entry.name}")


def sha256_file(path, maximum=MAX_EVIDENCE_BYTES):
    owned(path)
    with path.open("rb") as stream:
        require(0 < os.fstat(stream.fileno()).st_size <= maximum,
                "Empty or oversized acceptance evidence")
        digest = hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            check_deadline()
            digest.update(chunk)
        return "sha256:" + digest.hexdigest()


def custody_generation(target):
    result = {}
    for name in ("candidate.json", "stage-policy.json", "reviewer-allowed-signers"):
        path = target.directory / name
        owned(path)
        st = path.lstat()
        result[name] = [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]
    return result


def read_policy(target):
    path = target.directory / "stage-policy.json"
    policy, raw = private_record_snapshot(path)
    require(set(policy) == {"schema", "issuer", "suite_sha", "configuration_digest",
                            "dependencies_digest", "client_artifacts_digest"}
            and type(policy["schema"]) is int and policy["schema"] == 1
            and PRINCIPAL.fullmatch(policy["issuer"]) and SHA.fullmatch(policy["suite_sha"])
            and all(DIGEST.fullmatch(policy[key]) for key in
                    ("configuration_digest", "dependencies_digest", "client_artifacts_digest")),
            "Invalid reviewed STAGE policy")
    return policy, "sha256:" + hashlib.sha256(raw).hexdigest()


def observe(target):
    require(target.environment == "stage", "STAGE target required")
    target.validate()
    state = private_record(target.directory / "deployment.json")
    require(state.get("phase") == "ready" and state.get("environment") == "stage"
            and state.get("project") == target.project and state.get("network_id") == target.network_id
            and DIGEST.fullmatch(state["digest"]) and DIGEST.fullmatch(state["image_id"])
            and SHA.fullmatch(state["source_sha"])
            and re.fullmatch(r"[0-9a-f]{32}", state["deployment_id"]),
            "STAGE deployment is not eligible")
    image = state["image_id"]
    container = target.container(image)
    target.verify(container, image, healthy=True)
    require(state["container_id"] == container["Id"]
            and state["started_at"] == container["State"]["StartedAt"],
            "STAGE instance changed")
    policy = target.application_policy()
    require(state.get("application_policy") == policy, "STAGE application policy changed")
    return {key: state[key] for key in ("project", "network_id", "digest", "image_id",
                                         "source_sha", "deployment_id", "container_id",
                                         "started_at", "application_policy")}


def candidate_from_custody(target):
    candidate = private_record(target.directory / "candidate.json")
    require(type(candidate.get("run_id")) is int and candidate["run_id"] > 0
            and type(candidate.get("run_attempt")) is int and candidate["run_attempt"] > 0,
            "Invalid candidate run identity")
    return validate_record(candidate, candidate["run_id"], candidate["run_attempt"],
                           candidate.get("workflow_sha"))


def acquire(target, expected_deployment, predecessor, hours, *, now=None, return_receipt=False):
    require(target.environment == "stage", "STAGE target required")
    require(re.fullmatch(r"[0-9a-f]{32}", expected_deployment), "Invalid deployment ID")
    # Production bootstrap is a separate operator process, not an accepted upgrade.
    require(DIGEST.fullmatch(predecessor), "Expected immutable PROD predecessor")
    require(type(hours) is int and 1 <= hours <= MAX_STAGE_LEASE_HOURS, "Invalid lease duration")
    now = now or datetime.now(timezone.utc)
    target.validate()
    with target_lock(target):
        prior = stage_lease(target)
        require(prior is None or not lease_active(prior, now), "STAGE acceptance lease is active")

        prior_lease_id = prior["lease_id"] if prior else None

        # Collect valid lease IDs (current + validated history) for evidence validation
        valid_lease_ids = _collect_valid_lease_ids(target, prior_lease_id)
        # Check for orphaned evidence directories before proceeding
        _check_evidence_orphans(target, valid_lease_ids)

        observed = observe(target)
        require(observed["deployment_id"] == expected_deployment, "STAGE deployment changed")
        generation = custody_generation(target)
        candidate = candidate_from_custody(target)
        require(candidate["index_digest"] == observed["digest"]
                and candidate["source_sha"] == observed["source_sha"],
                "STAGE does not run the reviewed candidate")
        platforms = [arch for arch, value in candidate["platforms"].items()
                     if value["image"] == observed["image_id"]]
        require(len(platforms) == 1, "STAGE image is not a candidate platform")
        policy, policy_digest = read_policy(target)
        signers = target.directory / "reviewer-allowed-signers"
        signers_digest = sha256_file(signers, 65536)
        require(generation == custody_generation(target), "STAGE custody changed during acquisition")
        lease = {"schema": 1, "phase": "active", "lease_id": uuid.uuid4().hex,
                 "issued_at": now.isoformat(), "expires_at": (now + timedelta(hours=hours)).isoformat(),
                 "candidate": candidate, "platform": platforms[0], "deployment": observed,
                 "expected_prod_predecessor": predecessor, "policy": policy,
                 "policy_digest": policy_digest, "reviewer_signers_digest": signers_digest,
                 "custody_generation": generation}
        # Archive only after validating the replacement, under the same lock.
        if prior is not None:
            raw_bytes = _read_raw_lease_bytes(target)
            require(raw_bytes is not None, "Prior lease disappeared during acquisition")
            history_dir = _ensure_history_directory(target)
            _atomic_write_history(history_dir, prior_lease_id, raw_bytes)
        lease_path = target.directory / "acceptance-lease.json"
        lease_sha256 = save(lease_path, lease)
        if return_receipt:
            return {"lease_id": lease["lease_id"], "expires_at": lease["expires_at"],
                    "lease_sha256": lease_sha256}
        return lease


def current_lease(target, lease_id, now):
    lease = stage_lease(target)
    require(lease is not None and lease["lease_id"] == lease_id and lease_active(lease, now),
            "STAGE lease missing, revoked, expired or superseded")
    require(lease["deployment"] == observe(target), "STAGE deployment changed")
    require(lease["candidate"] == candidate_from_custody(target), "STAGE candidate evidence changed")
    policy, digest = read_policy(target)
    require(lease["policy"] == policy and lease["policy_digest"] == digest,
            "Reviewed STAGE policy changed")
    require(lease["reviewer_signers_digest"] == sha256_file(
        target.directory / "reviewer-allowed-signers", 65536), "Reviewer policy changed")
    require(lease["custody_generation"] == custody_generation(target),
            "STAGE custody files were replaced or edited")
    return lease


def verify_check_evidence(directory, check, entry, lease, lease_digest):
    require(isinstance(entry, dict) and set(entry) == {"outcome", "evidence_sha256"}
            and entry["outcome"] == "pass" and DIGEST.fullmatch(entry["evidence_sha256"]),
            "Mandatory acceptance check did not pass")
    path = directory / (check + ".json")
    report, raw = private_record_snapshot(path)
    require(entry["evidence_sha256"] == "sha256:" + hashlib.sha256(raw).hexdigest(),
            "Acceptance evidence bytes changed")
    require(set(report) == {"schema", "check", "lease_sha256", "suite_sha",
                            "outcome", "run_ids", "report_sha256"}
            and type(report["schema"]) is int and report["schema"] == 1
            and report["check"] == check and report["lease_sha256"] == lease_digest
            and report["suite_sha"] == lease["policy"]["suite_sha"]
            and report["outcome"] == "pass"
            and DIGEST.fullmatch(report["report_sha256"]),
            "Acceptance report subject or outcome mismatch")
    runs = report["run_ids"]
    require(isinstance(runs, list) and 1 <= len(runs) <= 64
            and all(isinstance(run, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}", run)
                    for run in runs)
            and len(set(runs)) == len(runs), "Missing or invalid acceptance run identities")
    if check in ("ci", "security"):
        candidate = lease["candidate"]
        expected = f"github:{candidate['run_id']}:{candidate['run_attempt']}"
        require(runs == [expected], "CI/security evidence does not bind the candidate release run")
    require(report["report_sha256"] == sha256_file(directory / (check + ".report")),
            "Acceptance report bytes changed")


def verify_review(target, lease_id, predecessor, *, now=None):
    target.validate()
    with target_lock(target):
        return verify_review_locked(target, lease_id, predecessor, now=now)


def verify_review_locked(target, lease_id, predecessor, *, now=None):
    """Caller must hold the target deployment lock for the entire transaction."""
    require(target.environment == "stage", "STAGE target required")
    require(re.fullmatch(r"[0-9a-f]{32}", lease_id), "Invalid lease ID")
    require(DIGEST.fullmatch(predecessor), "Invalid PROD predecessor")
    def clock():
        return now if now is not None else datetime.now(timezone.utc)
    checked_at = clock()
    target.validate()
    lease = current_lease(target, lease_id, checked_at)
    require(lease["expected_prod_predecessor"] == predecessor, "PROD predecessor changed")
    evidence_root = target.directory / "acceptance-evidence"
    owned(evidence_root, directory=True)
    directory = evidence_root / lease_id
    owned(directory, directory=True)
    review_path = directory / "review.json"
    signature_path = directory / "review.json.sig"
    review, review_bytes = private_record_snapshot(review_path)
    review_digest = "sha256:" + hashlib.sha256(review_bytes).hexdigest()
    require(set(review) == {"schema", "lease_sha256", "reviewer", "reviewed_at", "checks"}
            and type(review["schema"]) is int and review["schema"] == 1
            and review["lease_sha256"] == sha256_file(target.directory / "acceptance-lease.json", 65536)
            and PRINCIPAL.fullmatch(review["reviewer"])
            and review["reviewer"] != lease["policy"]["issuer"],
            "Invalid review subject or independent reviewer")
    reviewed = datetime.fromisoformat(review["reviewed_at"])
    require(reviewed.tzinfo is not None
            and datetime.fromisoformat(lease["issued_at"]) <= reviewed <= checked_at,
            "Invalid review timestamp")
    require(isinstance(review["checks"], dict) and set(review["checks"]) == CHECKS,
            "Missing or unexpected mandatory acceptance evidence")
    sha256_file(signature_path, 65536)
    signers = target.directory / "reviewer-allowed-signers"
    # OpenSSH's reviewed signature implementation; no custom crypto.
    result = subprocess.run(
        ["/usr/bin/ssh-keygen", "-Y", "verify", "-f", str(signers),
         "-I", review["reviewer"], "-n", NAMESPACE, "-s", str(signature_path)],
        input=review_bytes, capture_output=True, timeout=bounded_timeout(10), check=False,
        env={"PATH": "/usr/bin:/bin", "HOME": "/root", "LC_ALL": "C"})
    require(result.returncode == 0, "Reviewer signature not trusted")
    for check in sorted(CHECKS):
        verify_check_evidence(directory, check, review["checks"][check], lease, review["lease_sha256"])
    # Re-observe after evidence verification. A separate production transaction
    # must retain the lock across promotion preflight; this CLI is not that gate.
    confirmed = current_lease(target, lease_id, clock())
    require(confirmed == lease, "STAGE lease changed during review")
    require(lease_active(confirmed, clock()), "STAGE lease expired during review")
    return {"lease_id": lease_id, "digest": lease["candidate"]["index_digest"],
            "deployment_id": lease["deployment"]["deployment_id"],
            "review_sha256": review_digest,
            "reviewer": review["reviewer"], "expires_at": lease["expires_at"]}


def revoke(target, lease_id):
    require(target.environment == "stage", "STAGE target required")
    require(re.fullmatch(r"[0-9a-f]{32}", lease_id), "Invalid lease ID")
    owned(target.directory, directory=True)
    with target_lock(target):
        lease = stage_lease(target)
        require(lease is not None and lease["lease_id"] == lease_id, "STAGE lease superseded or missing")
        active = lease_active(lease)
        if lease["phase"] != "revoked":
            history_dir = target.directory / "acceptance-lease-history"
            if not active and (history_dir.exists() or history_dir.is_symlink()):
                history_dir = _ensure_history_directory(target)
                if _validate_history_record(history_dir, lease_id):
                    # A failed replacement can leave the expired current lease
                    # durably archived. Do not rewrite that immutable subject.
                    raw_bytes = _read_raw_lease_bytes(target)
                    require(raw_bytes is not None, "Current lease disappeared during revocation")
                    _atomic_write_history(history_dir, lease_id, raw_bytes)
                    return False
            lease["phase"] = "revoked"
            lease["revoked_at"] = datetime.now(timezone.utc).isoformat()
            save(target.directory / "acceptance-lease.json", lease)
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    create = sub.add_parser("acquire")
    create.add_argument("deployment_id")
    create.add_argument("expected_prod_predecessor")
    create.add_argument("hours", type=int)
    check = sub.add_parser("verify")
    check.add_argument("lease_id")
    check.add_argument("expected_prod_predecessor")
    cancel = sub.add_parser("revoke")
    cancel.add_argument("lease_id")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Root operator required")
    target = load_target("stage")
    if args.action == "acquire":
        print(json.dumps(acquire(target, args.deployment_id, args.expected_prod_predecessor,
                                 args.hours, return_receipt=True)))
    elif args.action == "verify":
        print(json.dumps(verify_review(target, args.lease_id, args.expected_prod_predecessor)))
    else:
        revoked = revoke(target, args.lease_id)
        print("STAGE lease revoked" if revoked else "STAGE lease already inactive (archived)")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Acceptance refused: {exc if isinstance(exc, (Invalid, Refusal)) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
