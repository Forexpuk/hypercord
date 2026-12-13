#!/usr/bin/env python3
"""Bind a nonproduction rollout to an authenticated GitHub release-run record."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

REPO = "Forexpuk/hypercord"
JOB = "Container / Test the exact published release candidate"
WORKFLOW = ".github/workflows/release.yml"
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
BUILD_INVOCATION = re.compile(r"https://github\.com/Forexpuk/hypercord/actions/runs/[1-9][0-9]{0,18}/attempts/[1-9][0-9]{0,18}")
ARCHES = ("amd64", "arm64")
MAX_ARCHIVE = 64 * 1024


class Invalid(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Invalid(message)


def object_json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate JSON key")
            result[key] = value
        return result

    obj = json.loads(data, object_pairs_hook=pairs)
    require(isinstance(obj, dict), "Expected JSON object")
    return obj


def number(value):
    require(isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,18}", value),
            "Invalid run identifier")
    return int(value)


def validate_build_invocation(value):
    require(isinstance(value, str) and BUILD_INVOCATION.fullmatch(value),
            "Invalid verified OCI build invocation")
    return value


def validate_workflow_identity(source, workflow_sha, build_workflow_sha):
    require(all(isinstance(value, str) and SHA.fullmatch(value)
                for value in (source, workflow_sha, build_workflow_sha)),
            "Invalid source or workflow SHA")
    # Deliberately keep historical-source admission closed until trusted
    # historical checkout and all required CI/security checks are migrated.
    require(source == workflow_sha == build_workflow_sha,
            "Historical source/workflow identity is not yet admitted")


def validate_record(record, run_id, attempt, workflow_sha):
    require(set(record) == {"schema", "repository", "run_id", "run_attempt", "source_sha",
                           "release_tag", "index_digest", "platforms", "runtime_tested_platform",
                           "oci_build_invocation", "workflow_sha", "oci_build_workflow_sha"},
            "Unexpected candidate fields")
    require(type(record["schema"]) is int and record["schema"] == 3
            and record["repository"] == REPO and type(record["run_id"]) is int
            and record["run_id"] == run_id and type(record["run_attempt"]) is int
            and record["run_attempt"] == attempt and record["workflow_sha"] == workflow_sha,
            "Candidate workflow or run mismatch")
    validate_workflow_identity(record["source_sha"], record["workflow_sha"], record["oci_build_workflow_sha"])
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", record["release_tag"]),
            "Invalid release version")
    validate_build_invocation(record["oci_build_invocation"])
    require(DIGEST.fullmatch(record["index_digest"]), "Invalid candidate digest")
    require(set(record["platforms"]) == set(ARCHES)
            and record["runtime_tested_platform"] == "amd64", "Invalid platform coverage")
    for arch in ARCHES:
        platform = record["platforms"][arch]
        require(set(platform) == {"manifest", "image"} and
                all(DIGEST.fullmatch(value) for value in platform.values()),
                "Invalid platform identity")
    require(record["platforms"]["amd64"]["image"] != record["platforms"]["arm64"]["image"]
            and record["platforms"]["amd64"]["manifest"] != record["platforms"]["arm64"]["manifest"],
            "Ambiguous platform identity")
    return record


def gh_bytes(path):
    # Use the runner's read-only token; do not dump API errors or auth details.
    result = subprocess.run(["gh", "api", "--hostname", "github.com", "-H", "X-GitHub-Api-Version: 2022-11-28",
                             f"repos/{REPO}/{path}"], capture_output=True, timeout=60, check=False)
    require(result.returncode == 0, "GitHub API read failed")
    return result.stdout


def gh_json(path):
    return object_json(gh_bytes(path))


def validate_run(run, run_id, attempt, *, workflow=WORKFLOW, conclusions=("success", "failure")):
    require(run["id"] == run_id and run["run_attempt"] == attempt
            and run["repository"]["full_name"] == REPO
            and run["head_repository"]["full_name"] == REPO
            and run["head_branch"] == "main" and run["path"] == workflow
            and run["event"] == "workflow_dispatch"
            and run["status"] == "completed" and run["conclusion"] in conclusions
            and SHA.fullmatch(run["head_sha"]),
            "Run is not a completed trusted main release attempt")
    return run["head_sha"]


def validate_jobs(jobs, run_id, attempt, source, *, name=JOB, steps_required=None):
    require(jobs["total_count"] == len(jobs["jobs"]), "Incomplete job list")
    matches = [job for job in jobs["jobs"] if job["name"] == name]
    require(len(matches) == 1, "Missing or ambiguous candidate job")
    job = matches[0]
    require(job["run_id"] == run_id and job["run_attempt"] == attempt
            and job["head_sha"] == source and job["status"] == "completed"
            and job["conclusion"] == "success", "Candidate runtime job did not pass")
    # Require the actual steps as well, not a skipped gate or artifact alone.
    for name in steps_required or ("Verify trusted provenance and pull exact candidate without build or tag resolution",
                 "Run disposable same-host, HTTPS and media acceptance on candidate",
                 "Record verified candidate evidence", "Upload immutable candidate evidence"):
        steps = [step for step in job["steps"] if step["name"] == name]
        require(len(steps) == 1 and steps[0]["status"] == "completed"
                and steps[0]["conclusion"] == "success", "Required candidate step did not pass")


# Only the two known OCI publisher job identities that issue the required
# signed source-binding predicate are accepted. A reusable tag alone is
# not evidence of a completed original publication step.
OCI_PUBLISH_JOBS = (
    "Container / Build isolated immutable GHCR candidate",
    "Container / Publish and attest verified immutable OCI candidate",
)
OCI_PUBLISH_STEPS = (
    "Verify candidate index and platform source identity",
    "Record source binding for newly built OCI candidate",
    "Attest only newly built immutable OCI candidate",
    "Attest source binding only for newly built immutable OCI candidate",
    "Verify trusted OCI build provenance including reuse",
    "Scan both published image platforms by immutable digest",
    "Publish verified reusable candidate tag after security scans",
)


def original_oci_workflow(invocation, api=gh_json):
    """Read the exact original OCI attempt's authenticated workflow identity.

    This metadata is discovery only, not cryptographic artifact authorization.
    The caller must verify both signed predicates against the returned SHA
    and exact invocation before admitting the image. A later retry or a
    failure after publication does not invalidate completed original steps.
    """
    validate_build_invocation(invocation)
    parts = invocation.split("/")
    run_id, attempt = number(parts[-3]), number(parts[-1])
    path = f"actions/runs/{run_id}/attempts/{attempt}"
    run = api(path)
    conclusions = ("success", "failure", "cancelled")
    workflow_sha = validate_run(run, run_id, attempt, conclusions=conclusions)
    require(type(run["id"]) is int and type(run["run_attempt"]) is int
            and type(run["repository"]["id"]) is int and run["repository"]["id"] > 0
            and type(run["head_repository"]["id"]) is int
            and run["head_repository"]["id"] == run["repository"]["id"],
            "Original OCI workflow repository identity mismatch")
    jobs = api(f"{path}/jobs?per_page=100")
    require(type(jobs["total_count"]) is int and isinstance(jobs["jobs"], list)
            and jobs["total_count"] == len(jobs["jobs"]), "Incomplete original OCI job list")
    matches = [job for job in jobs["jobs"] if job["name"] in OCI_PUBLISH_JOBS]
    require(len(matches) == 1, "Missing or ambiguous original OCI publisher")
    job = matches[0]
    require(type(job["run_id"]) is int and type(job["run_attempt"]) is int
            and job["run_id"] == run_id and job["run_attempt"] == attempt
            and job["head_sha"] == workflow_sha and job["status"] == "completed"
            and job["conclusion"] in conclusions, "Original OCI publisher identity mismatch")
    for name in OCI_PUBLISH_STEPS:
        steps = [step for step in job["steps"] if step["name"] == name]
        require(len(steps) == 1 and steps[0]["status"] == "completed"
                and steps[0]["conclusion"] == "success", "Required original OCI publication step did not pass")
    return workflow_sha


def select_artifact(artifacts, run, attempt, *, prefix="release-candidate", maximum=MAX_ARCHIVE):
    require(artifacts["total_count"] == len(artifacts["artifacts"]), "Incomplete artifact list")
    name = f"{prefix}-{run['id']}-{attempt}"
    matches = [item for item in artifacts["artifacts"] if item["name"] == name]
    require(len(matches) == 1, "Missing or ambiguous candidate artifact")
    item = matches[0]
    subject = item["workflow_run"]
    require(item["expired"] is False and 0 < item["size_in_bytes"] <= maximum
            and DIGEST.fullmatch(item["digest"])
            and type(item["id"]) is int and item["id"] > 0
            and subject["id"] == run["id"] and subject["head_sha"] == run["head_sha"]
            and subject["head_branch"] == "main"
            and subject["repository_id"] == run["repository"]["id"]
            and subject["head_repository_id"] == run["head_repository"]["id"],
            "Candidate artifact metadata mismatch")
    return item


def decode_json_archive(archive, item, filename):
    require(len(archive) == item["size_in_bytes"] and len(archive) <= MAX_ARCHIVE
            and "sha256:" + hashlib.sha256(archive).hexdigest() == item["digest"],
            "Candidate artifact bytes do not match authenticated checksum")
    with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
        entries = zipped.infolist()
        require(len(entries) == 1 and entries[0].filename == filename
                and 0 < entries[0].file_size <= MAX_ARCHIVE, "Unexpected candidate archive")
        return object_json(zipped.read(entries[0]))


def decode_artifact(archive, item, run_id, attempt, workflow_sha):
    return validate_record(decode_json_archive(archive, item, "candidate.json"), run_id, attempt, workflow_sha)


def resolve(run_id, attempt, api=gh_json, download=gh_bytes):
    path = f"actions/runs/{run_id}"
    run = api(path)
    workflow_sha = validate_run(run, run_id, attempt)
    validate_jobs(api(f"{path}/attempts/{attempt}/jobs?per_page=100"), run_id, attempt, workflow_sha)
    item = select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt)
    record = decode_artifact(download(f"actions/artifacts/{item['id']}/zip"),
                             item, run_id, attempt, workflow_sha)
    # Reject an attempt superseded during evidence retrieval.
    require(validate_run(api(path), run_id, attempt) == workflow_sha, "Release attempt changed")
    return record


def validate_environment(environment, info, policies):
    require(info["name"] == environment
            and info["deployment_branch_policy"] == {
                "protected_branches": False, "custom_branch_policies": True},
            "Required environment branch policy is missing")
    require(info.get("can_admins_bypass") is False,
            "Environment administrator bypass must be disabled")
    rules = [rule for rule in info["protection_rules"] if rule["type"] == "required_reviewers"]
    require(len(rules) == 1 and rules[0]["prevent_self_review"] is True
            and bool(rules[0]["reviewers"]), "Independent environment review is missing")
    require(policies["total_count"] == 1 and len(policies["branch_policies"]) == 1
            and policies["branch_policies"][0]["name"] == "main"
            and policies["branch_policies"][0]["type"] == "branch",
            "Environment must allow only the main branch")


def check_environment(environment, api=gh_json):
    require(environment in ("development", "staging", "production-promotion", "release-publication"), "Invalid environment")
    path = f"environments/{environment}"
    validate_environment(environment, api(path), api(f"{path}/deployment-branch-policies"))


def record_from_env():
    env = os.environ
    require(env["GITHUB_REPOSITORY"] == REPO and env["GITHUB_REF"] == "refs/heads/main"
            and env["GITHUB_SHA"] == env["GITHUB_WORKFLOW_SHA"] == env["RELEASE_SHA"], "Untrusted record context")
    run_id, attempt = number(env["GITHUB_RUN_ID"]), number(env["GITHUB_RUN_ATTEMPT"])
    record = {
        "schema": 3, "repository": REPO, "run_id": run_id, "run_attempt": attempt,
        "oci_build_invocation": env["OCI_BUILD_INVOCATION"],
        "workflow_sha": env["GITHUB_WORKFLOW_SHA"],
        "oci_build_workflow_sha": env["OCI_BUILD_WORKFLOW_SHA"],
        "source_sha": env["RELEASE_SHA"], "release_tag": env["RELEASE_TAG"],
        "index_digest": env["INDEX_DIGEST"], "runtime_tested_platform": "amd64",
        "platforms": {arch: {"manifest": env[arch.upper() + "_MANIFEST"],
                             "image": env[arch.upper() + "_IMAGE"]} for arch in ARCHES},
    }
    require(env["TESTED_IMAGE"] == record["platforms"]["amd64"]["image"],
            "Runtime-tested image does not match candidate platform")
    return validate_record(record, run_id, attempt, env["GITHUB_WORKFLOW_SHA"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    record = sub.add_parser("record")
    record.add_argument("output", type=Path)
    verify = sub.add_parser("verify")
    verify.add_argument("run_id")
    verify.add_argument("attempt")
    verify.add_argument("target", choices=("dev", "stage", "prod"))
    verify.add_argument("output", type=Path)
    policy = sub.add_parser("environment")
    policy.add_argument("name", choices=("development", "staging", "production-promotion", "release-publication"))
    original = sub.add_parser("original-oci-workflow")
    original.add_argument("invocation")
    args = parser.parse_args()
    if args.action == "original-oci-workflow":
        print(original_oci_workflow(args.invocation))
        return
    if args.action == "environment":
        require(os.environ["GITHUB_REPOSITORY"] == REPO
                and os.environ["GITHUB_REF"] == "refs/heads/main",
                "Nonproduction rollout must dispatch from canonical main")
        check_environment(args.name)
        print("Environment policy verified")
        return
    if args.action == "record":
        result = record_from_env()
    else:
        require(os.environ["GITHUB_REPOSITORY"] == REPO
                and os.environ["GITHUB_REF"] == "refs/heads/main",
                "Nonproduction rollout must dispatch from canonical main")
        result = resolve(number(args.run_id), number(args.attempt))
        check_environment("development")
        if args.target in ("stage", "prod"):
            check_environment("staging")
        if args.target == "prod":
            check_environment("production-promotion")
    # The record includes public build identities only, never host evidence.
    args.output.write_text(json.dumps(result, sort_keys=True) + "\n")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile,
            subprocess.TimeoutExpired) as exc:
        print(f"Candidate refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
