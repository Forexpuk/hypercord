#!/usr/bin/env python3
"""Exact candidate publication manifest. No secrets or host-specific evidence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

from candidate_evidence import DIGEST, SHA, REPO, Invalid, number, object_json, require, validate_build_invocation, validate_record, validate_workflow_identity

PAYLOADS = (
    "HyperCord-android.apk", "HyperCord-win-x64.exe", "HyperCord-windows-notices.zip",
    "HyperCord-linux-x86_64.tar.gz", "hypercord-mcp-linux-amd64", "hypercord-mcp-linux-arm64",
    "hypercord-mcp-windows-amd64.exe", "hypercord-mcp-darwin-arm64",
    "hypercord-monitor-migrate-linux-amd64", "hypercord-monitor-migrate-linux-arm64",
    "hypercord-go-LICENSE.txt", "hypercord-go-PATENTS.txt", "hypercord-go-THIRD_PARTY_NOTICES.txt",
    "hypercord-sbom.cdx.json",
)
CHECKSUMS = tuple(name + ".sha256" for name in (
    "HyperCord-android.apk", "HyperCord-win-x64.exe", "HyperCord-windows-notices.zip",
    "HyperCord-linux-x86_64.tar.gz", "hypercord-sbom.cdx.json",
))
FILES = frozenset((*PAYLOADS, *CHECKSUMS, "SHA256SUMS", "RELEASE_NOTES.md"))
MANIFEST = "release-manifest.json"
MAX_FILE = 2 * 1024**3


def file_identity(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= MAX_FILE,
            "Missing, nonregular, empty or oversized release file")
    with path.open("rb") as stream:
        return {"sha256": "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest(),
                "size": st.st_size}


def inspect_files(directory, *, manifest_present):
    require(directory.is_dir() and not directory.is_symlink(), "Invalid bundle directory")
    expected = FILES | ({MANIFEST} if manifest_present else set())
    require({path.name for path in directory.iterdir()} == expected,
            "Missing or unexpected release bundle files")
    identities = {name: file_identity(directory / name) for name in sorted(FILES)}
    expected_sums = "".join(identities[name]["sha256"][7:] + "  " + name + "\n" for name in PAYLOADS)
    require((directory / "SHA256SUMS").read_text() == expected_sums,
            "Release checksum list does not match bundle files")
    for checksum in CHECKSUMS:
        name = checksum.removesuffix(".sha256")
        require((directory / checksum).read_text() ==
                identities[name]["sha256"][7:] + "  " + name + "\n",
                "Individual checksum does not match bundle file")
    require(bool((directory / "RELEASE_NOTES.md").read_text().strip()), "Empty release notes")
    return identities


def subject(candidate):
    validate_workflow_identity(candidate["source_sha"], candidate["workflow_sha"], candidate["oci_build_workflow_sha"])
    return {"schema": 3, "repository": REPO, "run_id": candidate["run_id"],
            "workflow_sha": candidate["workflow_sha"], "oci_build_workflow_sha": candidate["oci_build_workflow_sha"],
            "oci_build_invocation": validate_build_invocation(candidate["oci_build_invocation"]),
            "run_attempt": candidate["run_attempt"], "source_sha": candidate["source_sha"],
            "release_tag": candidate["release_tag"], "index_digest": candidate["index_digest"]}


def record(directory, candidate):
    value = dict(subject(candidate), files=inspect_files(directory, manifest_present=False))
    path = directory / MANIFEST
    with path.open("x", encoding="utf-8") as out:
        json.dump(value, out, sort_keys=True, separators=(",", ":"))
        out.write("\n")
    return file_identity(path)["sha256"]


def verify(directory, candidate, approved_digest):
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
    require(DIGEST.fullmatch(approved_digest), "Invalid approved bundle manifest digest")
    path = directory / MANIFEST
    identity = file_identity(path)
    require(identity["size"] <= 65536 and identity["sha256"] == approved_digest,
            "Bundle manifest does not match signed STAGE acceptance")
    value = object_json(path.read_bytes())
    expected = dict(subject(candidate), files=inspect_files(directory, manifest_present=True))
    require(value == expected, "Bundle bytes, source or release attempt differ from approved manifest")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    create = sub.add_parser("record")
    create.add_argument("directory", type=Path)
    check = sub.add_parser("verify")
    check.add_argument("directory", type=Path)
    check.add_argument("candidate", type=Path)
    check.add_argument("manifest_digest")
    args = parser.parse_args()
    if args.action == "record":
        env = os.environ
        require(env["GITHUB_REPOSITORY"] == REPO and env["GITHUB_REF"] == "refs/heads/main"
                and env["GITHUB_SHA"] == env["GITHUB_WORKFLOW_SHA"] == env["RELEASE_SHA"]
                and SHA.fullmatch(env["RELEASE_SHA"])
                and re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", env["RELEASE_TAG"])
                and DIGEST.fullmatch(env["INDEX_DIGEST"]), "Invalid release bundle build context")
        candidate = {"run_id": number(env["GITHUB_RUN_ID"]), "run_attempt": number(env["GITHUB_RUN_ATTEMPT"]),
                     "source_sha": env["RELEASE_SHA"], "workflow_sha": env["GITHUB_WORKFLOW_SHA"],
                     "oci_build_workflow_sha": env["OCI_BUILD_WORKFLOW_SHA"], "release_tag": env["RELEASE_TAG"],
                     "index_digest": env["INDEX_DIGEST"],
                     "oci_build_invocation": validate_build_invocation(env["OCI_BUILD_INVOCATION"])}
        print("Release bundle manifest:", record(args.directory, candidate))
    else:
        verify(args.directory, object_json(args.candidate.read_bytes()), args.manifest_digest)
        print("Exact accepted release bundle verified")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError) as exc:
        print(f"Release bundle refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
