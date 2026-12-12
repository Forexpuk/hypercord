#!/usr/bin/env python3
"""Trusted runner: send one approved candidate request and validate its receipt."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from candidate_evidence import DIGEST, Invalid, object_json, require, validate_record

RECEIPT_FIELDS = {"phase", "environment", "project", "digest", "image_id", "source_sha",
                  "deployment_id", "container_id", "started_at", "network_id", "approval_id"}


def make_request(contour, candidate, approval_id, predecessor):
    require(contour in ("dev", "stage"), "Invalid deployment contour")
    require(re.fullmatch(r"[0-9a-f]{32}", approval_id), "Invalid approval ID")
    require(predecessor == "none" or DIGEST.fullmatch(predecessor), "Invalid predecessor")
    return {"environment": contour, "digest": candidate["index_digest"],
            "source_sha": candidate["source_sha"], "expected_previous": predecessor,
            "approval_id": approval_id}


def verify_receipt(receipt, request, candidate):
    require(set(receipt) == RECEIPT_FIELDS
            and all(isinstance(value, str) for value in receipt.values()), "Invalid runtime receipt")
    require(receipt["phase"] == "ready"
            and receipt["environment"] == request["environment"]
            and receipt["project"] == "hypercord-" + request["environment"]
            and receipt["digest"] == request["digest"]
            and receipt["source_sha"] == request["source_sha"]
            and receipt["approval_id"] == request["approval_id"],
            "Runtime receipt subject mismatch")
    require(receipt["image_id"] in {value["image"] for value in candidate["platforms"].values()},
            "Running image ID is not a candidate platform")
    require(re.fullmatch(r"[0-9a-f]{32}", receipt["deployment_id"])
            and re.fullmatch(r"[0-9a-f]{64}", receipt["container_id"])
            and re.fullmatch(r"[0-9a-f]{64}", receipt["network_id"])
            and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z",
                             receipt["started_at"]), "Invalid observed instance identity")


def ssh_command(host, contour, key, known_hosts):
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,252}", host),
            "Expected approved SSH DNS name or IPv4 address without a port")
    identities = {"dev": ("hypercord-dev-deploy", "deploy"), "stage": ("hypercord-stage-deploy", "deploy"),
                  "prod": ("hypercord-prod-deploy", "promote"),
                  "publication": ("hypercord-publication-verify", "verify-publication")}
    require(contour in identities, "Invalid deployment contour")
    user, command = identities[contour]
    return ["ssh", "-F", "/dev/null", "-T", "-i", str(key),
            "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
            "-o", "IdentityAgent=none", "-o", "ForwardAgent=no", "-o", "UpdateHostKeys=no",
            "-o", "StrictHostKeyChecking=yes", "-o", f"UserKnownHostsFile={known_hosts}",
            "-o", "GlobalKnownHostsFile=/dev/null", "-o", "ClearAllForwardings=yes",
            "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15",
            "-o", "ServerAliveCountMax=3", "-o", "PasswordAuthentication=no",
            "-o", "KbdInteractiveAuthentication=no", "-o", "LogLevel=ERROR",
            f"{user}@{host}", command]


def ssh_exchange(contour, request, host, private_key, known_hosts, *, timeout=900):
    require(bool(private_key.strip()) and bool(known_hosts.strip()), "Missing SSH identity or pinned host keys")
    with tempfile.TemporaryDirectory(prefix="hc-deployment-ssh-") as directory:
        key = Path(directory) / "id_ed25519"
        hosts = Path(directory) / "known_hosts"
        for path, content in ((key, private_key), (hosts, known_hosts)):
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w") as stream:
                stream.write(content.rstrip("\n") + "\n")
        # No private key, known-host content or remote operational identifiers
        # are logged. The public repository must not publish host receipts.
        result = subprocess.run(ssh_command(host, contour, key, hosts),
                                input=json.dumps(request).encode(), capture_output=True,
                                timeout=timeout, check=False)
        require(result.returncode == 0, "Restricted deployment failed; inspect private operator evidence")
        require(len(result.stdout) <= 4096, "Oversized runtime receipt")
        return object_json(result.stdout)


def deploy(contour, candidate, request, host, private_key, known_hosts):
    verify_receipt(ssh_exchange(contour, request, host, private_key, known_hosts), request, candidate)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("contour", choices=("dev", "stage"))
    args = parser.parse_args()
    env = os.environ
    candidate = object_json(env["CANDIDATE_RECORD"])
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
    request = make_request(args.contour, candidate, env["APPROVAL_ID"], env["EXPECTED_PREVIOUS"])
    deploy(args.contour, candidate, request, env["NONPROD_SSH_HOST"],
           env["NONPROD_SSH_PRIVATE_KEY"], env["NONPROD_SSH_KNOWN_HOSTS"])
    print(f"Verified {args.contour.upper()} running candidate {candidate['index_digest']}; not STAGE acceptance")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Deployment refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
