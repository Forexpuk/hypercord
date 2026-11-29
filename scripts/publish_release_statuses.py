#!/usr/bin/env python3
"""Publish pending and verified CI/Security commit statuses for a Release PR."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable
from typing import Any

RELEASE_BRANCH = "release-please--branches--main"
REQUIRED_CHECKS = (
    {
        "workflow": "CI",
        "job": "CI / quality-gate",
        "context": "CI / quality-gate",
        "description": "Release PR CI passed on the exact head SHA.",
    },
    {
        "workflow": "Security",
        "job": "Security / security-gate",
        "context": "Security / security-gate",
        "description": "Release PR Security passed on the exact head SHA.",
    },
)


def _gh_json(args: list[str]) -> dict[str, Any]:
    result = subprocess.run(
        ["gh", *args],
        check=True,
        capture_output=True,
        text=True,
    )
    try:
        value = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise ValueError(f"GitHub CLI returned invalid JSON for {args[0]}.") from exc
    if not isinstance(value, dict):
        raise ValueError(f"GitHub CLI returned an unexpected response for {args[0]}.")
    return value


def _validate_identity(repo: str, sha: str, branch: str, pr_number: int) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise ValueError("GITHUB_REPOSITORY must be an owner/repository pair.")
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Release PR head SHA must be a full lowercase Git commit SHA.")
    if branch != RELEASE_BRANCH:
        raise ValueError(f"Unexpected Release PR branch: {branch!r}.")
    if pr_number < 1:
        raise ValueError("Release PR number must be positive.")


def validate_workflow_run(
    run: dict[str, Any],
    *,
    expected_workflow: str,
    expected_job: str,
    expected_branch: str,
    expected_sha: str,
) -> bool:
    """Validate exact run identity and return whether its aggregate job passed."""
    expected = {
        "event": "workflow_dispatch",
        "workflowName": expected_workflow,
        "headBranch": expected_branch,
        "headSha": expected_sha,
        "status": "completed",
    }
    for field, value in expected.items():
        if run.get(field) != value:
            raise ValueError(
                f"{expected_workflow} run has unexpected {field}: "
                f"{run.get(field)!r}; expected {value!r}."
            )

    jobs = run.get("jobs")
    if not isinstance(jobs, list):
        return False
    matching_jobs = [
        job for job in jobs
        if isinstance(job, dict) and job.get("name") == expected_job
    ]
    if len(matching_jobs) != 1:
        return False
    job = matching_jobs[0]
    return (
        run.get("conclusion") == "success"
        and job.get("status") == "completed"
        and job.get("conclusion") == "success"
    )


def _publish_status(
    gh_json: Callable[[list[str]], dict[str, Any]],
    *,
    repo: str,
    sha: str,
    context: str,
    state: str,
    description: str,
    target_url: str,
) -> None:
    response = gh_json(
        [
            "api",
            "--method",
            "POST",
            f"repos/{repo}/statuses/{sha}",
            "-f",
            f"state={state}",
            "-f",
            f"context={context}",
            "-f",
            f"description={description}",
            "-f",
            f"target_url={target_url}",
        ]
    )
    creator = response.get("creator")
    # The Commit Status API response does not include a `sha` field; the request
    # path pins the SHA. Verify the returned context, state, target and bot actor.
    if (
        response.get("state") != state
        or response.get("context") != context
        or response.get("target_url") != target_url
        or not isinstance(creator, dict)
        or creator.get("login") != "github-actions[bot]"
        or creator.get("type") != "Bot"
    ):
        raise ValueError(
            f"GitHub did not confirm the {context!r} {state} status, target URL, "
            f"and GitHub Actions bot creator for {sha}."
        )


def publish_release_statuses(
    *,
    repo: str,
    sha: str,
    branch: str,
    pr_number: int,
    state: str,
    management_run_url: str,
    ci_run_id: str | None = None,
    security_run_id: str | None = None,
    gh_json: Callable[[list[str]], dict[str, Any]] = _gh_json,
) -> bool:
    """Publish pending or final verified CI/Security commit statuses for a Release PR."""
    _validate_identity(repo, sha, branch, pr_number)
    if state not in {"pending", "finalize"}:
        raise ValueError("Status state must be 'pending' or 'finalize'.")
    expected_management_url = re.compile(
        rf"https://github\.com/{re.escape(repo)}/actions/runs/[0-9]+"
    )
    if not expected_management_url.fullmatch(management_run_url):
        raise ValueError("Management run URL does not belong to this repository.")

    target_urls: dict[str, str]
    check_results: dict[str, bool]
    if state == "pending":
        target_urls = {check["context"]: management_run_url for check in REQUIRED_CHECKS}
        check_results = {check["context"]: False for check in REQUIRED_CHECKS}
    else:
        if not ci_run_id or not ci_run_id.isdigit():
            raise ValueError("A numeric CI workflow run ID is required for success.")
        if not security_run_id or not security_run_id.isdigit():
            raise ValueError("A numeric Security workflow run ID is required for success.")
        if ci_run_id == security_run_id:
            raise ValueError("CI and Security must be separate workflow runs.")

        run_ids = (ci_run_id, security_run_id)
        verified_urls: dict[str, str] = {}
        check_results = {}
        # Validate both run identities before publishing either result.
        for check, run_id in zip(REQUIRED_CHECKS, run_ids, strict=True):
            run = gh_json(
                [
                    "run",
                    "view",
                    run_id,
                    "--repo",
                    repo,
                    "--json",
                    "event,conclusion,status,headSha,headBranch,workflowName,jobs",
                ]
            )
            check_results[check["context"]] = validate_workflow_run(
                run,
                expected_workflow=check["workflow"],
                expected_job=check["job"],
                expected_branch=branch,
                expected_sha=sha,
            )
            verified_urls[check["context"]] = (
                f"https://github.com/{repo}/actions/runs/{run_id}"
            )
        target_urls = verified_urls

    published_states: list[str] = []
    for check in REQUIRED_CHECKS:
        status_state = (
            "pending" if state == "pending"
            else "success" if check_results[check["context"]]
            else "failure"
        )
        description = (
            f"Release PR #{pr_number}: waiting for exact-SHA CI and Security validation."
            if status_state == "pending"
            else f"Release PR #{pr_number}: {check['description']}"
            if status_state == "success"
            else f"Release PR #{pr_number}: {check['workflow']} did not complete successfully on the exact head SHA."
        )
        _publish_status(
            gh_json,
            repo=repo,
            sha=sha,
            context=check["context"],
            state=status_state,
            description=description,
            target_url=target_urls[check["context"]],
        )
        published_states.append(status_state)
        print(f"Published {status_state}: {check['context']} for {sha}.")
    return all(status == "success" for status in published_states) if state == "finalize" else True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"), required=False)
    parser.add_argument("--release-sha", required=True)
    parser.add_argument("--release-branch", required=True)
    parser.add_argument("--pr-number", type=int, required=True)
    parser.add_argument("--state", choices=("pending", "finalize"), required=True)
    parser.add_argument("--management-run-url", required=True)
    parser.add_argument("--ci-run-id")
    parser.add_argument("--security-run-id")
    args = parser.parse_args()

    if not args.repo:
        parser.error("--repo or GITHUB_REPOSITORY is required")

    try:
        all_passed = publish_release_statuses(
            repo=args.repo,
            sha=args.release_sha,
            branch=args.release_branch,
            pr_number=args.pr_number,
            state=args.state,
            management_run_url=args.management_run_url,
            ci_run_id=args.ci_run_id,
            security_run_id=args.security_run_id,
        )
    except (ValueError, subprocess.CalledProcessError) as exc:
        detail = getattr(exc, "stderr", None)
        if isinstance(detail, str) and detail.strip():
            print(detail.strip(), file=sys.stderr)
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
