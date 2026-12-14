# Release management opt-in — task ledger

## Owner requirement

Ordinary pushes to `main` must not fail merely because optional Release Please automation has not been provisioned. Release management must remain disabled by default, must require a repository-local explicit opt-in, and must fail closed if it is enabled without its required credential. Organization-level settings must not implicitly enable the publisher, and a queued manager must not publish after opt-out.

## Scope

- `.github/workflows/release-management.yml`: validate repository marker, gate the privileged Release Please job, revalidate after concurrency wait, preserve credential validation, and serialize only active release jobs.
- `scripts/check_release_management_marker.sh`: validate the repository-local marker and optional credential preflight.
- `scripts/tests/test_release_automation.py`: regression coverage for marker values, symlinks, workflow wiring, queued-job revalidation, and missing-token behavior.
- `deploy/README.md`: document the marker and Environment secret.
- `CHANGELOG.md` and `changelogs/`: record the operational change.

Out of scope: provisioning credentials, replacing the current Release Please credential mechanism, creating a release, publishing artifacts, production deployment, or changing production configuration.

## Verified root cause

Release management run #101 on the merge commit for PR #192 failed at the existing credential preflight because `RELEASE_PLEASE_TOKEN` was not available to the job. The workflow was triggered by every push to `main`, so an unprovisioned optional release process left a failing workflow on routine product changes.

The first opt-in proposal used `vars.RELEASE_MANAGEMENT_ENABLED`. Review correctly rejected it: organization-level Actions variables can be inherited, so the presence of a value in the `vars` context does not prove that the repository itself opted in. Review also identified that a manager queued behind the concurrency lock could retain an earlier enabled output after opt-out. The implementation therefore uses a tracked repository marker and revalidates it after acquiring the release lock.

The default `GITHUB_TOKEN` is not a drop-in replacement for the Release Please credential: GitHub documents that events created with it generally do not trigger follow-on workflow runs.

## Acceptance criteria

- The publisher runs only in canonical repository `Forexpuk/hypercord`; forks skip it. The policy job has only `contents: read` and does not occupy the release lock.
- If `.github/release-management.enabled` is absent, the policy job reports disabled and the manager is skipped. The marker must be a non-executable regular Git blob (mode `100644`) with exact bytes `true\n` or `false\n`; symlink, executable, malformed, NUL, or extra-newline markers fail closed.
- Exact lowercase `true` enables the manager; exact lowercase `false` disables it; uppercase, mixed-case, whitespace, malformed, directory, and symlink markers fail closed.
- The manager job depends on the validated output and owns the release concurrency group.
- After acquiring the lock, the manager fetches current `main` and revalidates the marker immediately before Release Please. If the marker was removed or disabled while queued, all release actions are skipped.
- If enabled but `RELEASE_PLEASE_TOKEN` is missing from the `release-management` Environment, the manager fails before invoking Release Please.
- The workflow is push-only on canonical `main`; manual dispatch is removed so a branch-sourced workflow definition cannot reach the release Environment. Manual retries use Re-run on an existing main-branch run.
- Tests execute the marker-validation script and credential guard, and verify workflow bindings and downstream step gates.
- Runbook and changelog accurately describe the behavior.
- Exact final PR head passes required CI and Security checks; all review findings are resolved. Merge only through normal repository protections.

## Progress

- [x] Confirmed PR #192 merged as `43ff1f3a03c34fe4197381a9d21fce398b77745e`.
- [x] Confirmed post-merge CI #1248 and Security #1009 passed.
- [x] Confirmed Release management #101 failed because the Release Please credential was absent.
- [x] Rejected the inherited-variable opt-in after review identified organization-variable inheritance.
- [x] Rejected the stale queued-manager path after review identified opt-out could occur while waiting for concurrency.
- [x] Removed `workflow_dispatch` from the privileged workflow to prevent branch-sourced workflow definitions from reaching the release Environment.
- [x] Implemented a repository-tracked marker, canonical-repository gate, and post-lock revalidation.
- [x] Preserved the hard missing-credential failure before Release Please.
- [x] Added shell-level regression coverage and updated the release runbook, changelog, and task ledger.
- [ ] Complete CI and Security on the exact final PR head.
- [ ] Resolve remaining review threads and confirm required approval/merge protection.
- [ ] Merge only if all required gates pass; then verify the post-merge Release management run skips cleanly when the marker is absent.

## Current checkpoint

PR: https://github.com/Forexpuk/hypercord/pull/193

Current branch: `fix/release-management-explicit-opt-in`

Implementation SHA for the workflow, both marker scripts, and regression tests: `a5cf4bc55b9d67b3ac6ab2ce1b1c98e694ef2ac0`. The current PR head is authoritative for subsequent documentation-only commits. The current PR head is authoritative for subsequent documentation-only commits.

No release, artifact publication, deployment, or live production operation has been performed.
