#!/usr/bin/env python3
"""Trusted runner: request a single approved production promotion."""
import os
import re
import subprocess
import sys

from candidate_evidence import DIGEST, Invalid, object_json, require, validate_record
from deploy_candidate import ssh_exchange

FIELDS = {"phase", "promotion_id", "digest", "image_id", "source_sha",
          "lease_id", "approval_sha256"}


def make_request(candidate, lease_id, predecessor, approval_sha256):
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate["source_sha"])
    require(re.fullmatch(r"[0-9a-f]{32}", lease_id)
            and DIGEST.fullmatch(predecessor) and DIGEST.fullmatch(approval_sha256)
            and predecessor != candidate["index_digest"], "Invalid production approval subject")
    return {"candidate": candidate, "lease_id": lease_id, "expected_previous": predecessor,
            "approval_sha256": approval_sha256}


def verify_receipt(receipt, request):
    require(set(receipt) == FIELDS and all(isinstance(value, str) for value in receipt.values()),
            "Invalid production receipt")
    candidate = request["candidate"]
    require(receipt["phase"] == "ready" and re.fullmatch(r"[0-9a-f]{32}", receipt["promotion_id"])
            and receipt["digest"] == candidate["index_digest"]
            and receipt["source_sha"] == candidate["source_sha"]
            and receipt["image_id"] in {value["image"] for value in candidate["platforms"].values()}
            and receipt["lease_id"] == request["lease_id"]
            and receipt["approval_sha256"] == request["approval_sha256"],
            "Production receipt subject mismatch")


def main():
    env = os.environ
    candidate = object_json(env["CANDIDATE_RECORD"])
    request = make_request(candidate, env["PROD_LEASE_ID"], env["PROD_EXPECTED_PREVIOUS"],
                           env["PROD_APPROVAL_SHA256"])
    receipt = ssh_exchange("prod", request, env["PROD_PROMOTION_HOST"],
                           env["PROD_PROMOTION_SSH_KEY"], env["PROD_PROMOTION_KNOWN_HOSTS"],
                           timeout=1200)
    verify_receipt(receipt, request)
    print(f"Verified running production candidate {candidate['index_digest']}")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Production promotion refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
