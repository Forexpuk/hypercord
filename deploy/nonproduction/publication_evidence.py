#!/usr/bin/env python3
"""Resolve authenticated release publication evidence from exact Actions runs."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import zipfile

from candidate_evidence import (DIGEST, REPO, Invalid, check_environment, decode_json_archive,
                                gh_bytes, gh_json, number, require, resolve, select_artifact,
                                validate_jobs, validate_record, validate_run, decode_artifact, object_json)

PROMOTION_WORKFLOW = ".github/workflows/production-promotion.yml"
PROMOTION_JOB = "Production / Promote independently accepted candidate"
BUNDLE_JOB = "Prepare verified release publication bundle"
SBOM_JOB = "Generate isolated release source SBOM"
MAX_BUNDLE = 8 * 1024**3
CUSTODY_STEPS = ("Reverify candidate and policy after Environment approval",
                 "Resolve exact release bundle for retention",
                 "Retain authenticated candidate record",
                 "Confirm retained evidence before production mutation",
                 "Promote exact candidate through host-side signed acceptance gate",
                 "Verify public production HTTPS endpoint",
                 "Upload public build-only promotion evidence")
BUNDLE_CUSTODY_STEPS = (*CUSTODY_STEPS, "Download original client bundle for retention",
                        "Verify retained client manifest and provenance", "Retain exact client bundle")


def validate_publication(record, run_id, attempt, source):
    require(set(record) == {"schema", "repository", "candidate", "promotion_run_id",
                            "promotion_run_attempt", "promotion_source_sha",
                            "client_artifacts_digest"}
            and type(record["schema"]) is int and record["schema"] == 1
            and record["repository"] == REPO
            and type(record["promotion_run_id"]) is int and record["promotion_run_id"] == run_id
            and type(record["promotion_run_attempt"]) is int and record["promotion_run_attempt"] == attempt
            and record["promotion_source_sha"] == source
            and DIGEST.fullmatch(record["client_artifacts_digest"]),
            "Invalid promotion evidence subject")
    candidate = record["candidate"]
    require(isinstance(candidate, dict) and type(candidate.get("run_id")) is int and candidate["run_id"] > 0
            and type(candidate.get("run_attempt")) is int and candidate["run_attempt"] > 0,
            "Invalid publication candidate identity")
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate.get("workflow_sha"))
    return record


def require_latest_promotion(run_id, run_number, api):
    # The publication and promotion workflows share the same concurrency group.
    # Refuse even a newer queued/failed run rather than publishing an old
    # historical receipt after a potentially different production mutation.
    listing = api("actions/workflows/production-promotion.yml/runs?branch=main&event=workflow_dispatch&per_page=100")
    runs = listing["workflow_runs"]
    require(runs and type(run_number) is int and run_number > 0
            and any(run["id"] == run_id and run["run_number"] == run_number for run in runs)
            and all(type(run["run_number"]) is int and run["run_number"] <= run_number
                    for run in runs),
            "Promotion evidence is not the latest main promotion run")


def resolve_publication(run_id, attempt, *, api=gh_json, download=gh_bytes):
    path = f"actions/runs/{run_id}"
    run = api(path)
    require_latest_promotion(run_id, run["run_number"], api)
    source = validate_run(run, run_id, attempt, workflow=PROMOTION_WORKFLOW, conclusions=("success",))
    validate_jobs(api(f"{path}/attempts/{attempt}/jobs?per_page=100"), run_id, attempt, source,
                  name=PROMOTION_JOB, steps_required=CUSTODY_STEPS)
    item = select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                           prefix="release-promotion")
    record = validate_publication(
        decode_json_archive(download(f"actions/artifacts/{item['id']}/zip"), item,
                            "publication.json"), run_id, attempt, source)
    candidate = record["candidate"]
    release, release_source = validate_original_candidate(candidate, api=api)
    retained = select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                               prefix="retained-candidate")
    require(decode_artifact(download(f"actions/artifacts/{retained['id']}/zip"), retained,
                            release["id"], release["run_attempt"], release_source) == candidate,
            "Production evidence does not match the retained authenticated release candidate")
    require(validate_run(api(f"actions/runs/{release['id']}"), release["id"], release["run_attempt"]) == release_source,
            "Original release attempt changed")
    require(validate_run(api(path), run_id, attempt, workflow=PROMOTION_WORKFLOW,
                         conclusions=("success",)) == source, "Promotion attempt changed")
    require_latest_promotion(run_id, run["run_number"], api)
    return record


def validate_original_candidate(candidate, *, api=gh_json):
    run_id, attempt = candidate["run_id"], candidate["run_attempt"]
    path = f"actions/runs/{run_id}"
    run = api(path)
    source = validate_run(run, run_id, attempt)
    require(source == candidate["workflow_sha"], "Original release workflow changed")
    validate_jobs(api(f"{path}/attempts/{attempt}/jobs?per_page=100"), run_id, attempt, source)
    return run, source


def original_bundle(candidate, *, api=gh_json, optional=False, select=True):
    run, source = validate_original_candidate(candidate, api=api)
    run_id, attempt = run["id"], run["run_attempt"]
    path = f"actions/runs/{run_id}"
    jobs = api(f"{path}/attempts/{attempt}/jobs?per_page=100")
    require(jobs["total_count"] == len(jobs["jobs"]), "Incomplete release job list")
    matches = [job for job in jobs["jobs"] if job["name"] == BUNDLE_JOB]
    require(len(matches) == 1, "Missing or ambiguous release bundle job")
    job = matches[0]
    require(job["run_id"] == run_id and job["run_attempt"] == attempt
            and job["head_sha"] == source and job["status"] == "completed",
            "Release bundle job identity changed")
    if optional and job["conclusion"] in ("failure", "skipped", "cancelled", "timed_out"):
        return None
    validate_jobs(jobs, run_id, attempt, source, name=SBOM_JOB, steps_required=(
                      "Verify exact release checkout",
                      "Generate source SBOM including development dependencies",
                      "Record source SBOM identity",
                      "Upload immutable source SBOM"))
    validate_jobs(jobs, run_id, attempt, source, name=BUNDLE_JOB, steps_required=(
                      "Validate source SBOM identity",
                      "Download exact source SBOM",
                      "Verify and retain source SBOM",
                      "Generate artifact checksums",
                      "Scan release binaries and packaged files with YARA-X",
                      "Record exact release bundle manifest",
                      "Record source binding for client manifest",
                      "Attest release artifacts",
                      "Attest source binding for client manifest",
                      "Verify client manifest provenance and source binding before custody",
                      "Upload immutable candidate publication bundle"))
    if not select:
        return None
    return select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                           prefix="release-bundle", maximum=MAX_BUNDLE)


def prepare_custody(candidate, *, api=gh_json, download=gh_bytes):
    require(resolve(candidate["run_id"], candidate["run_attempt"], api, download) == candidate,
            "Candidate changed before retention")
    return original_bundle(candidate, api=api, optional=True)


def resolve_bundle(record, *, api=gh_json):
    original_bundle(record["candidate"], api=api, select=False)
    run_id, attempt = record["promotion_run_id"], record["promotion_run_attempt"]
    path = f"actions/runs/{run_id}"
    run = api(path)
    source = validate_run(run, run_id, attempt, workflow=PROMOTION_WORKFLOW, conclusions=("success",))
    require(source == record["promotion_source_sha"], "Promotion source changed")
    validate_jobs(api(f"{path}/attempts/{attempt}/jobs?per_page=100"), run_id, attempt, source,
                  name=PROMOTION_JOB, steps_required=BUNDLE_CUSTODY_STEPS)
    return select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                           prefix="retained-bundle", maximum=MAX_BUNDLE)


def confirm_custody(candidate_id, bundle_id, *, env=os.environ, api=gh_json, now=None):
    run_id, attempt = number(env["GITHUB_RUN_ID"]), number(env["GITHUB_RUN_ATTEMPT"])
    run = api(f"actions/runs/{run_id}")
    require(run["id"] == run_id and run["run_attempt"] == attempt
            and run["head_sha"] == env["GITHUB_SHA"] and run["head_branch"] == "main"
            and run["path"] == PROMOTION_WORKFLOW and run["event"] == "workflow_dispatch"
            and run["repository"]["full_name"] == REPO and run["head_repository"]["full_name"] == REPO
            and run["status"] == "in_progress", "Invalid retention run identity")
    now = now or datetime.now(timezone.utc)
    for value, prefix, maximum in ((candidate_id, "retained-candidate", 64 * 1024),
                                   (bundle_id, "retained-bundle", MAX_BUNDLE)):
        if prefix == "retained-bundle" and not value:
            continue
        artifact_id = number(value)
        item = api(f"actions/artifacts/{artifact_id}")
        selected = select_artifact({"total_count": 1, "artifacts": [item]}, run, attempt,
                                   prefix=prefix, maximum=maximum)
        require(selected["id"] == artifact_id
                and datetime.fromisoformat(selected["expires_at"]) >= now + timedelta(days=31),
                "Retained evidence does not cover the publication retry window")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("promotion_run_id")
    parser.add_argument("promotion_attempt")
    parser.add_argument("output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--bundle", action="store_true")
    mode.add_argument("--prepare-custody", type=Path)
    mode.add_argument("--confirm-custody", action="store_true")
    args = parser.parse_args()
    require(os.environ["GITHUB_REPOSITORY"] == REPO
            and os.environ["GITHUB_REF"] == "refs/heads/main", "Publication requires canonical main")
    if args.prepare_custody:
        candidate = object_json(args.prepare_custody.read_bytes())
        require(candidate["run_id"] == number(args.promotion_run_id)
                and candidate["run_attempt"] == number(args.promotion_attempt), "Retention input mismatch")
        item = prepare_custody(candidate)
        args.output.write_text(json.dumps({"bundle_id": item["id"] if item else None}) + "\n")
        return
    if args.confirm_custody:
        confirm_custody(args.promotion_run_id, args.promotion_attempt)
        args.output.write_text('{"retention":"verified"}\n')
        return
    for environment in ("development", "staging", "production-promotion", "release-publication"):
        check_environment(environment)
    record = resolve_publication(number(args.promotion_run_id), number(args.promotion_attempt))
    result = {"publication": record}
    if args.bundle:
        item = resolve_bundle(record)
        result["bundle_id"] = item["id"]
        result["bundle_archive_digest"] = item["digest"]
    args.output.write_text(json.dumps(result, sort_keys=True, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as exc:
        print(f"Publication refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
