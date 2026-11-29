# Release PR workflow approvals

## Cause

GitHub places `pull_request` workflow runs from PRs created with `GITHUB_TOKEN` into an approval-required state. This blocks automatic CI and Security runs for Release Please PRs.

## Changes

- Release Please now uses the repository Actions secret `RELEASE_PLEASE_TOKEN`; the default `GITHUB_TOKEN` remains scoped to workflow dispatches, status reporting and other release-management operations.
- The workflow fails early with a clear error when the secret is not configured.
- CI/CD and repository governance documentation now describe the credential and intended narrow permissions.

## Security impact

The credential is passed only to the pinned Release Please action. Prefer a GitHub App installation token or a fine-grained token limited to this repository and the `Contents`, `Pull requests` and `Issues` write permissions. Do not commit the credential or expose it to build/test steps.

## Verification

- Static review of workflow and documentation changes completed.
- Automated tests and hosted Actions validation were not run in this change.
- The live `RELEASE_PLEASE_TOKEN` Actions secret was added separately from the repository contents.

## Remaining actions

- Confirm that the next Release Please run starts the normal CI and Security PR workflows without maintainer approval.
- Replace the credential with a GitHub App installation token or repository-scoped fine-grained token if the current secret is a classic PAT.
