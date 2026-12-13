#!/usr/bin/env python3
"""Trusted runner: request a single approved production promotion."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from candidate_evidence import DIGEST, SHA, REPO, Invalid, number, object_json, require, validate_record
from deploy_candidate import ssh_exchange
from rollout import PROMOTION_WORK_SECONDS, PROMOTION_RECOVERY_SECONDS, Refusal, verify_public_health

# Leave five minutes outside the host work/recovery budget for request and receipt.
PROMOTION_SSH_TIMEOUT = PROMOTION_WORK_SECONDS + PROMOTION_RECOVERY_SECONDS + 5 * 60

FIELDS = {"phase", "promotion_id", "digest", "image_id", "source_sha",
          "lease_id", "approval_sha256", "client_artifacts_digest"}


def make_request(candidate, lease_id, predecessor, approval_sha256, *, retained_manifest=None):
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
    require(re.fullmatch(r"[0-9a-f]{32}", lease_id)
            and DIGEST.fullmatch(predecessor) and DIGEST.fullmatch(approval_sha256)
            and predecessor != candidate["index_digest"], "Invalid production approval subject")
    request = {"candidate": candidate, "lease_id": lease_id, "expected_previous": predecessor,
               "approval_sha256": approval_sha256}
    if retained_manifest is not None:
        require(isinstance(retained_manifest, str) and DIGEST.fullmatch(retained_manifest),
                "Invalid retained client manifest digest")
        request["retained_manifest"] = retained_manifest
    return request


def verify_receipt(receipt, request):
    require(set(receipt) == FIELDS and all(isinstance(value, str) for value in receipt.values()),
            "Invalid production receipt")
    candidate = request["candidate"]
    require(receipt["phase"] == "ready" and re.fullmatch(r"[0-9a-f]{32}", receipt["promotion_id"])
            and receipt["digest"] == candidate["index_digest"]
            and receipt["source_sha"] == candidate["source_sha"]
            and receipt["image_id"] in {value["image"] for value in candidate["platforms"].values()}
            and receipt["lease_id"] == request["lease_id"]
            and receipt["approval_sha256"] == request["approval_sha256"]
            and DIGEST.fullmatch(receipt["client_artifacts_digest"])
            and ("retained_manifest" not in request or
                 receipt["client_artifacts_digest"] == request["retained_manifest"]),
            "Production receipt subject mismatch")


def publication_record(candidate, receipt, env):
    require(env["GITHUB_REPOSITORY"] == REPO and env["GITHUB_REF"] == "refs/heads/main"
            and SHA.fullmatch(env["GITHUB_SHA"]), "Invalid publication evidence context")
    # Only public build identity and accepted client manifest digest.
    return {"schema": 1, "repository": REPO, "candidate": candidate,
            "promotion_run_id": number(env["GITHUB_RUN_ID"]),
            "promotion_run_attempt": number(env["GITHUB_RUN_ATTEMPT"]),
            "promotion_source_sha": env["GITHUB_SHA"],
            "client_artifacts_digest": receipt["client_artifacts_digest"]}


def main():
    env = os.environ
    candidate = object_json(env["CANDIDATE_RECORD"])
    request = make_request(candidate, env["PROD_LEASE_ID"], env["PROD_EXPECTED_PREVIOUS"],
                           env["PROD_APPROVAL_SHA256"],
                           retained_manifest=env.get("RETAINED_MANIFEST_DIGEST") or None)
    receipt = ssh_exchange("prod", request, env["PROD_PROMOTION_HOST"],
                           env["PROD_PROMOTION_SSH_KEY"], env["PROD_PROMOTION_KNOWN_HOSTS"],
                           timeout=PROMOTION_SSH_TIMEOUT)
    verify_receipt(receipt, request)
    record = publication_record(candidate, receipt, env)
    path = Path(env["RUNNER_TEMP"]) / "publication.json"
    with path.open("x", encoding="utf-8") as stream:
        json.dump(record, stream, sort_keys=True, separators=(",", ":"))
        stream.write("\n")
    print(f"Verified running production candidate {candidate['index_digest']}")


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--verify-public-health":
            candidate = object_json(Path(sys.argv[2]).read_bytes())
            validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
            verify_public_health(candidate["release_tag"][1:])
            print("Verified public production HTTPS health and expected version")
        elif len(sys.argv) == 1:
            main()
        else:
            raise Invalid("Invalid promotion command")
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Production promotion refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
