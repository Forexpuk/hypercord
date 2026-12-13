#!/usr/bin/env python3
"""Restricted production promotion entry point; no shell, preparation or recovery."""
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys

INSTALL = Path("/opt/hypercord/nonproduction")
LIMIT = 4096


class Denied(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Denied(message)


def verify_install():
    for path in (Path("/opt"), INSTALL.parent, INSTALL):
        st = path.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "Untrusted promotion installation")
    for name in ("remote-production.py", "production_rollout.py", "stage_acceptance.py",
                 "candidate_evidence.py", "rollout.py", "compose.vps.yml", "legacy-probe-only.sh",
                 "operations_readiness.py", "periodic_backup.py"):
        st = (INSTALL / name).lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "Untrusted promotion implementation")


def read_request(stream):
    from candidate_evidence import DIGEST, object_json, validate_record

    def timeout(*_args):
        raise Denied("Promotion request read timed out")
    old = signal.signal(signal.SIGALRM, timeout)
    signal.alarm(10)
    try:
        data = stream.read(LIMIT + 1)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)
    require(0 < len(data) <= LIMIT, "Invalid promotion request length")
    request = object_json(data)
    fields = {"candidate", "lease_id", "expected_previous", "approval_sha256"}
    require(set(request) in (fields, fields | {"retained_manifest"})
            and ("retained_manifest" not in request or
                 (isinstance(request["retained_manifest"], str) and DIGEST.fullmatch(request["retained_manifest"])))
            and isinstance(request["lease_id"], str)
            and re.fullmatch(r"[0-9a-f]{32}", request["lease_id"])
            and all(isinstance(request[key], str) and DIGEST.fullmatch(request[key])
                    for key in ("expected_previous", "approval_sha256")),
            "Invalid promotion request")
    candidate = request["candidate"]
    require(isinstance(candidate, dict) and type(candidate.get("run_id")) is int
            and type(candidate.get("run_attempt")) is int
            and candidate["run_id"] > 0 and candidate["run_attempt"] > 0,
            "Invalid candidate run identity")
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
    return request


def main():
    require(os.geteuid() == 0 and len(sys.argv) == 1, "Fixed root promotion entry point required")
    require(os.environ.get("SUDO_USER") == "hypercord-prod-deploy", "Wrong promotion identity")
    require(os.environ.get("SSH_ORIGINAL_COMMAND") == "promote", "Only promote is permitted")
    verify_install()
    sys.path.insert(0, str(INSTALL))
    from candidate_evidence import Invalid
    from rollout import Refusal, load_target
    from production_rollout import load_production, promote
    import json
    try:
        request = read_request(sys.stdin.buffer)
        record = promote(load_target("stage"), load_production(), request["lease_id"],
                         request["expected_previous"], expected_request=request)
    except (Invalid, Refusal) as exc:
        raise Denied(str(exc)) from exc
    observed = record["observed"]
    print(json.dumps({"phase": record["phase"], "promotion_id": record["promotion_id"],
                      "digest": observed["digest"], "image_id": observed["image_id"],
                      "source_sha": record["subject"]["source_sha"],
                      "client_artifacts_digest": record["subject"]["client_artifacts_digest"],
                      "lease_id": request["lease_id"],
                      "approval_sha256": record["approval_sha256"]}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (Denied, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Promotion refused: {exc if isinstance(exc, Denied) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
