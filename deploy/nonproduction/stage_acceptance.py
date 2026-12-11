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
import subprocess
import sys
import uuid

from candidate_evidence import Invalid, validate_record
from rollout import (DIGEST, SHA, MAX_STAGE_LEASE_HOURS, Refusal, lease_active, load_target,
                     owned, private_record, require, save, stage_lease, target_lock)

NAMESPACE = "hypercord-stage-acceptance"
PRINCIPAL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}")
CHECKS = frozenset(("ci", "security", "identity", "core", "media", "plugins",
                    "configuration", "migration", "recovery", "clients"))
MAX_EVIDENCE_BYTES = 16 * 1024 * 1024


def sha256_file(path, maximum=MAX_EVIDENCE_BYTES):
    owned(path)
    with path.open("rb") as stream:
        require(0 < os.fstat(stream.fileno()).st_size <= maximum,
                "Empty or oversized acceptance evidence")
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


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
    policy = private_record(path)
    require(set(policy) == {"schema", "issuer", "suite_sha", "configuration_digest",
                            "dependencies_digest", "client_artifacts_digest"}
            and type(policy["schema"]) is int and policy["schema"] == 1
            and PRINCIPAL.fullmatch(policy["issuer"]) and SHA.fullmatch(policy["suite_sha"])
            and all(DIGEST.fullmatch(policy[key]) for key in
                    ("configuration_digest", "dependencies_digest", "client_artifacts_digest")),
            "Invalid reviewed STAGE policy")
    return policy, sha256_file(path, 65536)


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
                           candidate["source_sha"])


def acquire(target, expected_deployment, predecessor, hours, *, now=None):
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
        save(target.directory / "acceptance-lease.json", lease)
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
    require(entry["evidence_sha256"] == sha256_file(path, 65536),
            "Acceptance evidence bytes changed")
    report = private_record(path)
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
    review = private_record(review_path)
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
    with review_path.open("rb") as message:
        result = subprocess.run(
            ["/usr/bin/ssh-keygen", "-Y", "verify", "-f", str(signers),
             "-I", review["reviewer"], "-n", NAMESPACE, "-s", str(signature_path)],
            stdin=message, capture_output=True, timeout=10, check=False,
            env={"PATH": "/usr/bin:/bin", "HOME": "/root", "LC_ALL": "C"})
    require(result.returncode == 0, "Reviewer signature not trusted")
    for check in sorted(CHECKS):
        verify_check_evidence(directory, check, review["checks"][check], lease, review["lease_sha256"])
    # Re-observe after evidence verification. A separate production transaction
    # must retain the lock across promotion preflight; this CLI is not that gate.
    current_lease(target, lease_id, clock())
    return {"lease_id": lease_id, "digest": lease["candidate"]["index_digest"],
            "deployment_id": lease["deployment"]["deployment_id"],
            "review_sha256": sha256_file(review_path, 65536),
            "reviewer": review["reviewer"], "expires_at": lease["expires_at"]}


def revoke(target, lease_id):
    require(target.environment == "stage", "STAGE target required")
    require(re.fullmatch(r"[0-9a-f]{32}", lease_id), "Invalid lease ID")
    owned(target.directory, directory=True)
    with target_lock(target):
        lease = stage_lease(target)
        require(lease is not None and lease["lease_id"] == lease_id, "STAGE lease superseded or missing")
        lease_active(lease)
        if lease["phase"] != "revoked":
            lease["phase"] = "revoked"
            lease["revoked_at"] = datetime.now(timezone.utc).isoformat()
            save(target.directory / "acceptance-lease.json", lease)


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
        lease = acquire(target, args.deployment_id, args.expected_prod_predecessor, args.hours)
        print(json.dumps({"lease_id": lease["lease_id"], "expires_at": lease["expires_at"],
                          "lease_sha256": sha256_file(target.directory / "acceptance-lease.json", 65536)}))
    elif args.action == "verify":
        print(json.dumps(verify_review(target, args.lease_id, args.expected_prod_predecessor)))
    else:
        revoke(target, args.lease_id)
        print("STAGE lease revoked")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Acceptance refused: {exc if isinstance(exc, (Invalid, Refusal)) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
