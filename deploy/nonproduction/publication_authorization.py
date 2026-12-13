#!/usr/bin/env python3
"""Private root-side current-instance authorization for release publication.

This never deploys or republishes an old promotion receipt. The caller must
independently authenticate the GitHub publication evidence before presenting
it. This local operator primitive does not authorize GitHub writes by itself.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid
from types import SimpleNamespace

from candidate_evidence import DIGEST, SHA, Invalid, number
from production_rollout import (image_version, load_production,
                                require_separate_signing_key)
from publication_evidence import validate_publication
from rollout import (Refusal, bounded_timeout, check_deadline, command_deadline,
                     inspect, load_target, owned, private_record_snapshot,
                     require, save, target_lock)
from stage_acceptance import PRINCIPAL, sha256_file

NAMESPACE = "hypercord-release-publication"
PURPOSES = ("image-aliases", "clients")
MAX_APPROVAL_AGE = timedelta(minutes=30)


def digest(raw):
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def positive_number(value):
    return type(value) is int and 0 < value < 10**19


def request_for(publication, run_id, attempt, workflow_sha, purpose):
    require(isinstance(publication, dict) and positive_number(publication.get("promotion_run_id"))
            and positive_number(publication.get("promotion_run_attempt"))
            and isinstance(publication.get("promotion_source_sha"), str)
            and SHA.fullmatch(publication["promotion_source_sha"]), "Invalid completed promotion identity")
    validate_publication(publication, publication["promotion_run_id"],
                         publication["promotion_run_attempt"], publication["promotion_source_sha"])
    require(positive_number(run_id) and positive_number(attempt)
            and isinstance(workflow_sha, str) and SHA.fullmatch(workflow_sha)
            and purpose in PURPOSES, "Invalid publication invocation or purpose")
    return {"schema": 1, "publication": publication, "publication_run_id": run_id,
            "publication_run_attempt": attempt, "publication_workflow_sha": workflow_sha,
            "purpose": purpose}


def validate_request(request):
    require(isinstance(request, dict) and type(request.get("schema")) is int
            and request == request_for(request["publication"], request["publication_run_id"],
                                      request["publication_run_attempt"], request["publication_workflow_sha"],
                                      request["purpose"]), "Invalid publication authorization request")


def maintenance_binding(prod, record):
    if record["phase"] == "ready":
        return None
    snapshot_id, prior_id = record["last_maintenance_id"], record["prior_maintenance_record_id"]
    require(all(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value)
                for value in (snapshot_id, prior_id)), "Invalid maintenance history identity")
    snapshots, history = prod.control / "snapshots", prod.control / "deployment-history"
    owned(snapshots, directory=True)
    owned(history, directory=True)
    snapshot, snapshot_raw = private_record_snapshot(snapshots / (snapshot_id + ".json"))
    retained, retained_raw = private_record_snapshot(history / (prior_id + ".json"))
    previous, current = retained["record"], record["observed"]
    require(type(retained["schema"]) is int and retained["schema"] == 1
            and type(snapshot["schema"]) is int and snapshot["schema"] == 1
            and snapshot["snapshot_id"] == snapshot_id and snapshot["contour"] == "production"
            and snapshot["phase"] == "ready" and snapshot["prior_maintenance_record_id"] == prior_id
            and previous["phase"] in ("ready", "maintenance-ready")
            and snapshot["previous_phase"] == previous["phase"]
            and all(previous[key] == record[key] for key in ("promotion_id", "subject", "approval_sha256"))
            and snapshot["source_sha"] == record["subject"]["source_sha"]
            and all(snapshot[key] == current[key] for key in ("digest", "image_id", "container_id", "project", "volume"))
            and snapshot["previous_started_at"] == previous["observed"]["started_at"]
            and snapshot["resumed_started_at"] == current["started_at"]
            and snapshot["previous_started_at"] != snapshot["resumed_started_at"]
            and {key: value for key, value in previous["observed"].items() if key != "started_at"}
                == {key: value for key, value in current.items() if key != "started_at"}
            and isinstance(snapshot["backup"], dict)
            and record["periodic_backup"] == dict(snapshot["backup"], snapshot_id=snapshot_id),
            "Production maintenance is not successfully reconciled")
    return {"snapshot_sha256": digest(snapshot_raw), "previous_record_sha256": digest(retained_raw)}


def policy_paths(stage, prod):
    return {"publication": prod.control / "publication-allowed-signers",
            "production": prod.control / "reviewer-allowed-signers",
            "stage": stage.directory / "reviewer-allowed-signers"}


def hold_record(request):
    validate_request(request)
    return {key: value for key, value in request.items() if key != "purpose"}


def hold_binding(prod, request, *, required=False):
    path = prod.control / "publication-hold.json"
    if not path.exists() and not path.is_symlink():
        require(not required, "Current publication requires an operator hold")
        return None
    hold, raw = private_record_snapshot(path)
    hold_id = hold.get("hold_id")
    require(isinstance(hold_id, str) and re.fullmatch(r"[0-9a-f]{32}", hold_id)
            and type(hold.get("schema")) is int
            and hold == dict(hold_record(request), hold_id=hold_id),
            "Publication hold belongs to another invocation")
    return digest(raw)


def establish_hold(stage, prod, request):
    """Explicit root operator action; not reachable from the SSH gateway."""
    validate_request(request)
    stage.validate()
    prod.validate()
    with command_deadline(time.monotonic() + 120), target_lock(stage), \
            target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        # Authenticate the current local observation before fencing mutations.
        current_subject(stage, prod, request)
        path = prod.control / "publication-hold.json"
        if not path.exists() and not path.is_symlink():
            save(path, dict(hold_record(request), hold_id=uuid.uuid4().hex))
        return hold_binding(prod, request, required=True)


def release_hold(stage, prod, request, *, confirmed_no_external_writes=False):
    """Explicit operator reconciliation; never expire or clear a hold remotely."""
    require(confirmed_no_external_writes is True,
            "Operator must confirm that external publication writes have stopped")
    validate_request(request)
    stage.validate()
    prod.validate()
    with command_deadline(time.monotonic() + 120), target_lock(stage), \
            target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        hold_binding(prod, request, required=True)
        (prod.control / "publication-hold.json").unlink()
        fd = os.open(prod.control, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def current_subject(stage, prod, request):
    validate_request(request)
    prod.validate()
    record, raw = private_record_snapshot(prod.state_path)
    require(type(record.get("schema")) is int and record["schema"] == 1
            and record.get("phase") in ("ready", "maintenance-ready")
            and re.fullmatch(r"[0-9a-f]{32}", record["promotion_id"]),
            "Production has no completed current promotion")
    original, publication = record["subject"], request["publication"]
    candidate = publication["candidate"]
    platform = original["candidate_platform"]
    require(platform in candidate["platforms"], "Publication platform differs from accepted promotion")
    require(original["source_sha"] == candidate["source_sha"]
            and original["candidate_digest"] == candidate["index_digest"]
            and original["candidate_run_id"] == candidate["run_id"]
            and original["candidate_run_attempt"] == candidate["run_attempt"]
            and original["candidate_manifest"] == candidate["platforms"][platform]["manifest"]
            and original["candidate_image"] == candidate["platforms"][platform]["image"]
            and original["configuration_digest"] == prod.configuration_digest
            and original["client_artifacts_digest"] == publication["client_artifacts_digest"],
            "Publication differs from completed production promotion")
    maintenance = maintenance_binding(prod, record)
    hold = hold_binding(prod, request)
    observed = prod.observe(original["candidate_digest"], healthy=True,
                            expected_image=original["candidate_image"])
    require(observed == record["observed"], "Production instance changed since recorded observation")
    image = inspect("image", original["candidate_image"])
    require(image["Id"] == original["candidate_image"]
            and "v" + image_version(image)[0] == candidate["release_tag"],
            "Current production image version differs from publication")
    if not prod.lab:
        require((image["Config"].get("Labels") or {}).get("org.opencontainers.image.revision")
                == candidate["source_sha"], "Current production image source differs from publication")
    policies = policy_paths(stage, prod)
    policy_digests = {name: sha256_file(path, 65536) for name, path in policies.items()}
    prod.verify_public_health(original["candidate_image"])
    require(prod.observe(original["candidate_digest"], healthy=True,
                         expected_image=original["candidate_image"]) == observed
            and private_record_snapshot(prod.state_path)[1] == raw
            and maintenance_binding(prod, record) == maintenance
            and hold_binding(prod, request) == hold
            and {name: sha256_file(path, 65536) for name, path in policies.items()} == policy_digests,
            "Production observation or publication custody changed during health check")
    check_deadline()
    return {"schema": 1, "request": request, "promotion_id": record["promotion_id"],
            "record_sha256": digest(raw), "maintenance": maintenance, "publication_hold": hold,
            "observed": observed, "reviewer_policies": policy_digests,
            "excluded_principals": [original["stage"]["reviewer"], original["stage_issuer"]]}


def prepare(stage, prod, request):
    # No current STAGE lease required: this is publication of a completed
    # deployment, not permission to promote or restore it again.
    stage.validate()
    prod.validate()
    with command_deadline(time.monotonic() + 120), target_lock(stage), \
            target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        stage.validate()
        return current_subject(stage, prod, request)


def require_time(approval):
    issued = datetime.fromisoformat(approval["issued_at"])
    expires = datetime.fromisoformat(approval["expires_at"])
    now = datetime.now(timezone.utc)
    require(issued.tzinfo is not None and expires.tzinfo is not None
            and issued <= now < expires <= issued + MAX_APPROVAL_AGE,
            "Publication authorization expired or invalid")


def verify(stage, prod, request, expected_approval, *, require_hold=False):
    require(isinstance(expected_approval, str) and DIGEST.fullmatch(expected_approval),
            "Invalid publication approval digest")
    validate_request(request)
    stage.validate()
    prod.validate()
    with command_deadline(time.monotonic() + 120), target_lock(stage), \
            target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        stage.validate()
        subject = current_subject(stage, prod, request)
        require(not require_hold or subject["publication_hold"] is not None,
                "Current publication requires an operator hold")
        path = prod.control / ("publication-" + request["purpose"] + "-approval.json")
        signature = path.with_suffix(".json.sig")
        approval, raw = private_record_snapshot(path)
        require(digest(raw) == expected_approval and set(approval) ==
                {"schema", "subject", "reviewer", "issued_at", "expires_at"}
                and type(approval["schema"]) is int and approval["schema"] == 1
                and approval["subject"] == subject and isinstance(approval["reviewer"], str)
                and PRINCIPAL.fullmatch(approval["reviewer"])
                and approval["reviewer"] not in subject["excluded_principals"],
                "Publication authorization subject or independent reviewer mismatch")
        require_time(approval)
        signature_digest = sha256_file(signature, 65536)
        policies = policy_paths(stage, prod)
        result = subprocess.run(
            ["/usr/bin/ssh-keygen", "-Y", "verify", "-f", str(policies["publication"]),
             "-I", approval["reviewer"], "-n", NAMESPACE, "-s", str(signature)],
            input=raw, capture_output=True, timeout=bounded_timeout(10), check=False,
            env={"PATH": "/usr/bin:/bin", "HOME": "/root", "LC_ALL": "C"})
        require(result.returncode == 0, "Publication reviewer signature not trusted")
        for name in ("production", "stage"):
            require_separate_signing_key(signature, policies[name])
        require(current_subject(stage, prod, request) == subject
                and private_record_snapshot(path)[1] == raw
                and sha256_file(signature, 65536) == signature_digest,
                "Publication authorization changed during verification")
        require_time(approval)
        check_deadline()
        # Only public build identity and invocation. Never return private
        # observations, host record identifiers or approval/host hashes.
        return {"schema": 1, "publication_run_id": request["publication_run_id"],
                "publication_run_attempt": request["publication_run_attempt"],
                "publication_workflow_sha": request["publication_workflow_sha"],
                "purpose": request["purpose"], "publication": request["publication"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("hold", "release-hold", "prepare", "verify"))
    parser.add_argument("publication", type=Path, help="Private copy of independently authenticated publication record")
    parser.add_argument("publication_run_id")
    parser.add_argument("publication_run_attempt")
    parser.add_argument("publication_workflow_sha")
    parser.add_argument("purpose", choices=PURPOSES)
    parser.add_argument("approval_sha256", nargs="?")
    parser.add_argument("--confirmed-no-external-writes", action="store_true")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Root publication operator required")
    publication, _ = private_record_snapshot(args.publication)
    request = request_for(publication, number(args.publication_run_id), number(args.publication_run_attempt),
                          args.publication_workflow_sha, args.purpose)
    prod, stage = load_production(), load_target("stage")
    require(not args.confirmed_no_external_writes or args.action == "release-hold",
            "External write confirmation is only for hold reconciliation")
    if args.action == "release-hold":
        require(args.approval_sha256 is None, "Hold release does not accept an approval digest")
        release_hold(stage, prod, request, confirmed_no_external_writes=args.confirmed_no_external_writes)
        print("Private publication hold released after explicit operator reconciliation")
    elif args.action == "hold":
        require(args.approval_sha256 is None, "Hold creation does not accept an approval digest")
        establish_hold(stage, prod, request)
        print("Private publication hold established; operator reconciliation required before removal")
    elif args.action == "prepare":
        require(args.approval_sha256 is None, "Preparation does not accept an approval digest")
        save(prod.control / ("publication-" + args.purpose + "-subject.json"), prepare(stage, prod, request))
        print("Private current publication authorization subject prepared")
    else:
        verify(stage, prod, request, args.approval_sha256, require_hold=True)
        print("Current publication authorization verified")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Publication authorization refused: {exc if isinstance(exc, (Invalid, Refusal)) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
