#!/usr/bin/env python3
"""Root-owned, fixed-contour SSH entry point. Input is a bounded JSON request."""
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
from datetime import datetime, timezone

# Python isolated mode ignores PYTHONPATH and the working directory. Add only
# the verified root-owned installation directory for the adjacent implementation.
INSTALL = Path("/opt/hypercord/nonproduction")
FIELDS = {"environment", "digest", "source_sha", "expected_previous", "approval_id"}
LIMIT = 2048


class Denied(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Denied(message)


def strict_json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate request key")
            result[key] = value
        return result

    require(len(data) <= LIMIT, "Request too large")
    obj = json.loads(data.decode("utf-8"), object_pairs_hook=pairs)
    require(isinstance(obj, dict), "Expected JSON object")
    require(all(isinstance(value, str) for value in obj.values()), "Expected string values")
    return obj


def check_request(request, environment):
    require(environment in ("dev", "stage"), "Invalid fixed contour")
    require(set(request) == FIELDS, "Unexpected request fields")
    require(request["environment"] == environment, "Wrong contour")
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", request["digest"]), "Invalid candidate digest")
    require(re.fullmatch(r"[0-9a-f]{40}", request["source_sha"]), "Invalid source SHA")
    require(request["expected_previous"] == "none"
            or re.fullmatch(r"sha256:[0-9a-f]{64}", request["expected_previous"]),
            "Invalid predecessor")
    require(re.fullmatch(r"[0-9a-f]{32}", request["approval_id"]), "Invalid approval ID")


def check_approval(path, request, environment, now=None):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
            and not st.st_mode & 0o077, "Untrusted approval file")
    with path.open("rb") as stream:
        approval = strict_json(stream.read(LIMIT + 1))
    require(set(approval) == FIELDS | {"expires_at"}, "Unexpected approval fields")
    expires = approval.pop("expires_at")
    check_request(approval, environment)
    require(approval == request, "Request does not match operator approval")
    require(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", expires),
            "Invalid approval expiry")
    expiry = datetime.strptime(expires, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    require(expiry > (now or datetime.now(timezone.utc)), "Approval expired")


def read_request(stream):
    def timeout(*_args):
        raise Denied("Request read timed out")
    old = signal.signal(signal.SIGALRM, timeout)
    signal.alarm(10)
    try:
        return strict_json(stream.read(LIMIT + 1))
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)


def verify_install():
    for path in (Path("/opt"), INSTALL.parent, INSTALL):
        st = path.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "Untrusted installation directory")
    for name in ("remote-rollout.py", "rollout.py", "compose.vps.yml"):
        st = (INSTALL / name).lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "Untrusted installation file")


def persist_receipt(directory, receipt):
    from rollout import owned, save
    require(re.fullmatch(r"[0-9a-f]{32}", receipt["deployment_id"])
            and re.fullmatch(r"[0-9a-f]{32}", receipt["approval_id"]),
            "Invalid receipt identity")
    receipts = directory / "receipts"
    receipts.mkdir(mode=0o700, exist_ok=True)
    owned(receipts, directory=True)
    path = receipts / (receipt["deployment_id"] + "-" + receipt["approval_id"] + ".json")
    if path.exists() or path.is_symlink():
        owned(path)
        with path.open("rb") as stream:
            require(strict_json(stream.read(LIMIT + 1)) == receipt,
                    "Existing receipt identity conflict")
    else:
        save(path, receipt)


def main():
    require(os.geteuid() == 0, "Root entry point required")
    require(len(sys.argv) == 2 and sys.argv[1] in ("dev", "stage"), "Invalid fixed contour")
    environment = sys.argv[1]
    require(os.environ.get("SSH_ORIGINAL_COMMAND") == "deploy", "Only deploy is permitted")
    require(os.environ.get("SUDO_USER") == f"hypercord-{environment}-deploy",
            "Wrong deployment identity")
    verify_install()
    sys.path.insert(0, str(INSTALL))
    from rollout import IMAGE, Refusal, load_target, rollout
    request = read_request(sys.stdin.buffer)
    check_request(request, environment)
    try:
        target = load_target(environment, restricted=True)
        approval = target.directory / "approved.json"

        def authorized():
            check_approval(approval, request, environment)

        # Check before touching Docker and again inside the rollout lock before
        # any deployment mutation. The trusted operator owns the approval file.
        authorized()
        record = rollout(target, IMAGE + "@" + request["digest"], request["source_sha"],
                         request["expected_previous"], authorize=authorized)
    except Refusal as exc:
        raise Denied(str(exc)) from exc
    receipt = {key: record[key] for key in ("phase", "environment", "project", "digest",
                                            "image_id", "source_sha", "deployment_id",
                                            "container_id", "started_at", "network_id")}
    receipt["approval_id"] = request["approval_id"]
    try:
        persist_receipt(target.directory, receipt)
    except Refusal as exc:
        raise Denied(str(exc)) from exc
    print(json.dumps(receipt, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (Denied, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Deployment refused: {exc if isinstance(exc, Denied) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
