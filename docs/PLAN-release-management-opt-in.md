# Release management opt-in — task ledger

## Owner requirement

Ordinary pushes to `main` must not fail merely because optional Release Please automation has not been provisioned. Release management must remain disabled by default, must require an explicit opt-in, and must fail closed if it is enabled without its required credential.

## Scope

- `.github/workflows/release-management.yml`: validate opt-in, gate the privileged Release Please job, preserve credential validation, and serialize only active release jobs.
- `scripts/tests/test_release_automation.py`: regression coverage for exact values, workflow bindings, job-level gating, concurrency scope, and the missing-token failure path.
- `deploy/README.md`: document the repository variable and Environment secret.
- `CHANGELOG.md` and `changelogs/`: record the operational change.

Out of scope: provisioning credentials, replacing the current Release Please credential mechanism, creating a release, publishing artifacts, production deployment, or changing production configuration.

## Verified root cause

Release management run #101 on the merge commit for PR #192 failed at the existing credential preflight because `RELEASE_PLEASE_TOKEN` was not available to the job. The workflow was triggered by every push to `main`, so an unprovisioned optional release process left a failing workflow on routine product changes.

The default `GITHUB_TOKEN` is not a drop-in replacement for the Release Please credential: GitHub documents that events created with it generally do not trigger follow-on workflow runs. The current credential guard therefore remains required.

## Acceptance criteria

- If `RELEASE_MANAGEMENT_ENABLED` is unset, GitHub skips the policy job before allocating a runner and the privileged manager is skipped.
- Exact lowercase `false` is accepted as disabled; exact lowercase `true` enables the manager.
- Uppercase, mixed-case, whitespace, and other non-empty values fail the case-sensitive policy check before any release credential is used.
- The manager job depends on the policy output and owns the release concurrency group; disabled runs do not hold that lock.
- If enabled but `RELEASE_PLEASE_TOKEN` is missing, the manager fails before invoking Release Please.
- Push and manual dispatch use the same policy.
- Tests execute the actual shell fragments and verify the Actions variable and secret bindings.
- Runbook and changelog accurately describe the behavior.
- Exact final PR head passes required CI and Security checks; all review findings are resolved. Merge only through normal repository protections.

## Progress

- [x] Confirmed PR #192 merged as `43ff1f3a03c34fe4197381a9d21fce398b77745e`.
- [x] Confirmed post-merge CI #1248 and Security #1009 passed.
- [x] Confirmed Release management #101 failed because the Release Please credential was absent.
- [x] Implemented default-off policy validation, exact case-sensitive values, output-gated manager job, and job-scoped concurrency.
- [x] Preserved the hard missing-credential failure before Release Please.
- [x] Added shell-level regression coverage and assertions for the workflow input bindings.
- [x] Updated the deployment runbook and changelog.
- [x] Opened focused PR #193; no production configuration or secrets were changed.
- [ ] Complete CI and Security on the exact final PR head.
- [ ] Resolve remaining review threads and confirm required approval/merge protection.
- [ ] Merge only if all required gates pass; then verify the post-merge Release management run skips cleanly when opt-in is absent.

## Current checkpoint

PR: https://github.com/Forexpuk/hypercord/pull/193

Current branch: `fix/release-management-explicit-opt-in`

Implementation SHA for the workflow and regression-test changes: `ed948072747bc7a8a82a0d5e2e340fc4dd1b0de7`. The current PR head is authoritative for the documentation-only follow-up commits.

No release, artifact publication, deployment, or live production operation has been performed.
