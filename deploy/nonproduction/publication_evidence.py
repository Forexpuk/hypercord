#!/usr/bin/env python3
"""Resolve authenticated release publication evidence from exact Actions runs."""
import argparse
import json
import os
from pathlib import Path
import sys
import zipfile

from candidate_evidence import (DIGEST, REPO, Invalid, check_environment, decode_json_archive,
                                gh_bytes, gh_json, number, require, resolve, select_artifact,
                                validate_jobs, validate_record, validate_run)

PROMOTION_WORKFLOW = ".github/workflows/production-promotion.yml"
PROMOTION_JOB = "Production / Promote independently accepted candidate"
BUNDLE_JOB = "Prepare verified release publication bundle"
MAX_BUNDLE = 8 * 1024**3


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
    validate_record(candidate, candidate["run_id"], candidate["run_attempt"], candidate["source_sha"])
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
                  name=PROMOTION_JOB, steps_required=(
                      "Reverify candidate and policy after Environment approval",
                      "Promote exact candidate through host-side signed acceptance gate",
                      "Upload public build-only promotion evidence"))
    item = select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                           prefix="release-promotion")
    record = validate_publication(
        decode_json_archive(download(f"actions/artifacts/{item['id']}/zip"), item,
                            "publication.json"), run_id, attempt, source)
    candidate = record["candidate"]
    require(resolve(candidate["run_id"], candidate["run_attempt"], api, download) == candidate,
            "Production evidence does not match the authenticated release candidate")
    require(validate_run(api(path), run_id, attempt, workflow=PROMOTION_WORKFLOW,
                         conclusions=("success",)) == source, "Promotion attempt changed")
    require_latest_promotion(run_id, run["run_number"], api)
    return record


def resolve_bundle(record, *, api=gh_json):
    candidate = record["candidate"]
    run_id, attempt = candidate["run_id"], candidate["run_attempt"]
    path = f"actions/runs/{run_id}"
    run = api(path)
    source = validate_run(run, run_id, attempt)
    require(source == candidate["source_sha"], "Release bundle source changed")
    validate_jobs(api(f"{path}/attempts/{attempt}/jobs?per_page=100"), run_id, attempt, source,
                  name=BUNDLE_JOB, steps_required=(
                      "Generate artifact checksums",
                      "Scan release binaries and packaged files with YARA-X",
                      "Record exact release bundle manifest",
                      "Attest release artifacts",
                      "Upload immutable candidate publication bundle"))
    return select_artifact(api(f"{path}/artifacts?per_page=100"), run, attempt,
                           prefix="release-bundle", maximum=MAX_BUNDLE)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("promotion_run_id")
    parser.add_argument("promotion_attempt")
    parser.add_argument("output", type=Path)
    parser.add_argument("--bundle", action="store_true")
    args = parser.parse_args()
    require(os.environ["GITHUB_REPOSITORY"] == REPO
            and os.environ["GITHUB_REF"] == "refs/heads/main", "Publication requires canonical main")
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
