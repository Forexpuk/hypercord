# Release automation work ledger — 2026-11-29

## Original request

Implement and verify correct SemVer versioning and automatic publication in the current HyperCord repository. Preserve the existing CI, Security, Android/Windows artifacts, GHCR publication and optional deployment behavior.

## Scope and acceptance criteria

- [x] Base work on a dedicated feature branch; never edit `main` directly.
- [x] Keep `VERSION`, Release Please manifest, Web package metadata and lockfile synchronized.
- [x] Calculate MAJOR/MINOR/PATCH from Conventional Commit PR titles and document the exact policy.
- [x] Require `[no-release]` for maintenance-only PRs and prevent it from suppressing product changes or breaking changes.
- [x] Generate a reviewed Release PR and changelog rather than tagging every main push.
- [x] Validate the Release PR and run CI/Security against its exact head SHA despite GITHUB_TOKEN event suppression.
- [x] Make dispatch polling identify the newly created run, including retries for an unchanged PR head.
- [x] Create a versioned draft/tag, explicitly dispatch the release workflow and wait for its result.
- [x] Require the matching Release Please draft and exact `vVERSION` tag before the release workflow can publish.
- [x] Scan GHCR candidate digest on both architectures before promotion; never overwrite an existing version/commit tag and preflight all tags before writing any.
- [x] Align the GHCR image namespace with the personal repository owner and link the image to the source repository through OCI metadata.
- [x] Preserve Release Please-generated release notes in the published GitHub Release.
- [x] Disable shared Gradle caches in the signed release workflow.
- [x] Use PR events as the canonical feature-branch CI/Security trigger; remove duplicate feature-branch push runs and duplicate check names.
- [x] Add a required Docker/Buildx E2E that executes the real release build/promotion steps against a digest-pinned local OCI registry, including retry and atomic conflict rejection.
- [x] Verify hosted CI and Security on the implementation PR's exact head SHA; both required aggregate gates pass.
- [ ] After merge, verify Release Please creates/updates a real Release PR and its dispatched checks appear on the exact PR SHA.
- [ ] Verify the first real draft tag dispatch and publication after owner-controlled signing/configuration prerequisites are met.

## Git state

- Initial base SHA: `512136478db4daf18187bb25293fc8a4c2f95830`.
- `origin/main` advanced through merged PR #22 to `44b84d872e24b415bfba8f56a681046d511f9f49`; the feature branch was cleanly rebased onto this exact main SHA on 2026-11-29.
- Work branch: `feature/automated-release-pipeline`.
- Implementation commit: `7c5868aec013fb2b6b8ebab72bdebb80233287d0` (`[no-release] build(release): automate SemVer release pipeline`).
- Pull request: [#23](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/23), title `[no-release] build(release): automate SemVer release pipeline`, base `main`. Every PR head update triggers the canonical hosted CI and Security workflows; the two aggregate gates are enforced by the active main ruleset.
- A verified pre-change Git bundle backup exists outside the repository; its SHA-256 is recorded in the local backup manifest.
- Prepared version: `1.1.0`; no stable tags/releases existed at task start and none were created by this work.
- Release Please labels `autorelease: pending` and `autorelease: tagged` exist in the repository.

## GitHub settings — applied and verified

The owner-authenticated PAT was used for repository administration; the PAT itself was not modified.

- [x] Active `main-protection` ruleset `28334201`: PR required, squash-only merge, zero required approvals and no required reviewers, both aggregate CI/Security gates restricted to GitHub Actions integration `15368`, up-to-date branch, conversation resolution, no force-push/deletion, no bypass actors (re-verified after the owner removed the approval requirement on 2026-11-29).
- [x] Active `immutable-version-tags` ruleset `28334202`: `v*` tags can be created but cannot be updated or deleted.
- [x] Enabled Actions PR creation while keeping default `GITHUB_TOKEN` permissions read-only.
- [x] Enforced full-length action SHA pinning.
- [x] Restricted merge strategy to squash-only and bound required status checks to GitHub Actions integration `15368`.
- [x] Corrected release-title validation: build-only maintenance cannot silently trigger a patch release; breaking changes remain major even when their Conventional Commit type is normally maintenance-only.
- [x] Created `android-signing`, `release` and `production` Environments with `v*` tag deployment policies.
- [x] Confirmed `AUTO_DEPLOY_ENABLED` is absent; production deployment remains disabled.
- [ ] Populate the four `android-signing` Environment secrets. Both repository-level and environment-level secret lists are currently empty. Do not generate a replacement key if the app has previously been distributed under another signing identity.

The only known blocker to a signed Android release is the missing signing material. No GitHub Release/tag has been published and no production deployment was enabled.

## Local verification performed

- Full Python regression suite: 53/53 passed (version 12/12, PR title policy 9/9, release automation 9/9, plus existing repository/security/OCI tests).
- `scripts/version.py check`: passed (`1.1.0`, Android build code `1001000`).
- Release Please config and manifest: valid against upstream JSON schemas; JSONPath mirror paths validated.
- `actionlint`: passed.
- Zizmor 1.33.1 at the exact CI policy threshold (`--min-severity medium --min-confidence high`): no findings.
- ShellCheck: all 24 Bash run steps extracted from release-management/release workflows passed.
- Release image build/promotion E2E: passed against a digest-pinned local registry. The exact candidate digest was preserved for version/commit tags, retry reused the version digest, and a conflicting commit tag was rejected without partial tag creation.
- Restricted deployment E2E: passed, including healthy rollout, failed health-check rollback, image mismatch refusal, legacy-volume refusal, forced-command validation and the `github-actions[bot]` actor used by workflow dispatch.
- GHCR path: corrected to `ghcr.io/nexxrt/hypercord` to match the personal repository owner. The package does not exist yet; the first successful release will create it using the repository-scoped `GITHUB_TOKEN`. The OCI source label links it to this repository. Private-registry credentials are isolated in a temporary Docker config and mounted read-only into Trivy for remote digest scans.
- Go: `gofmt`, `go vet ./...`, race-enabled unit tests and race-enabled server E2E passed.
- Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), typecheck, Vitest 107/107, security tests 14/14 and production build passed.
- Windows: locked win-x64 restore, URL policy tests 32/32 and self-contained single-file win-x64 publish passed.
- Android: strict dependency-verification `lintDebug`, `testDebugUnitTest` (15/15), `assembleDebug` and `assembleRelease` passed with JDK 21 and the isolated SDK. Direct Maven Central returned HTTP 404 for valid artifacts, so an ephemeral init script routed Maven Central to Google's mirror without changing project repository configuration. A temporary 3072-bit RSA test key signed the local Release APK; `apksigner` verified APK Signature Scheme v2. The temporary key was removed; no production signing secret was used.
- `git diff --check`: passed.

## Next actions

1. [x] Push `feature/automated-release-pipeline` and open PR #23 with title `[no-release] build(release): automate SemVer release pipeline`; the prefix prevents this infrastructure PR from generating a product release.
2. Review the exact PR #23 diff and current hosted checks; both required aggregate gates pass on the exact head SHA. Investigate the non-required `Release metadata / Version consistency` check, which GitHub currently displays as pending despite the job conclusion being success.
3. Approve and merge PR #23 under the newly active main ruleset only after the review is complete.
4. After merge, verify Release Please creates/updates a real Release PR and its dispatched checks appear on the exact PR SHA.
5. Configure the existing Android production signing secrets, then verify the first draft tag dispatch, signed artifact publication, scanned GHCR digest promotion and final GitHub Release. Keep production deployment disabled.


## Post-merge verification — 2026-11-29

- PR #24 merged as `312eae9cec5b78d8f1ced09b845f37bf70e3f625`.
- Release Management created Release PR #25 (`chore(main): release 1.1.1`) but failed before dispatching CI/Security because the validator expected `github-actions[bot]`; GitHub reports the current Release Please author as bot `app/github-actions` (`is_bot=true`).
- Follow-up fix accepts only those two exact bot identities, requires the API `is_bot` flag, and aligns the CI title exception and restricted SSH actor grammar. It does not accept arbitrary app names or arbitrary slash-containing actors.
- [x] Follow-up branch validation: `actionlint` passed; all 57 Python regression tests passed; deployment E2E passed; Bash syntax passed; digest-pinned ShellCheck passed.
- [x] Keep the SSH forced-command actor allowlist unchanged: the Release PR author identity is not used to widen the deployment actor grammar.
- [x] Re-run Release Management after the fix merges; CI and Security dispatches both passed against Release PR #25 head SHA `e50a88157573696b49acf1509ac8631c05edbbdc`.
- [x] Confirmed from GitHub documentation and API state that `workflow_dispatch` job checks do not satisfy required PR checks; the PR rollup remained empty despite successful exact-SHA dispatch runs.
- [x] Implemented the commit-status bridge on `fix/release-pr-required-statuses`; local tests verify both exact-SHA dispatch runs and aggregate jobs before publishing success. Hosted ruleset recognition remains to be verified after merge.
- [ ] Do not merge Release PR #25 or create a release tag until the owner reviews the generated 1.1.1 release and its signing prerequisites.


## Required-check bridge follow-up — 2026-11-30

- Root cause: GitHub does not evaluate checks created by `workflow_dispatch` jobs as PR checks or as branch-ruleset required checks. This is why the exact-SHA CI/Security dispatch runs were successful but Release PR #25 remained blocked with an empty PR check rollup.
- Implemented on `fix/release-pr-required-statuses`: Release Management sets the existing required commit-status contexts to pending before dispatch, waits for new CI/Security workflow-dispatch run IDs, validates each run's workflow name, event, branch, exact SHA, overall conclusion and unique aggregate job, then marks each context successful or failed according to its own verified aggregate result. No ruleset check names, source restrictions, required checks or deployment controls are weakened.
- The status publisher uses only the repository-scoped `GITHUB_TOKEN` and the narrowly scoped `statuses: write` permission on the release-management job; it does not use a PAT or create check runs through the Checks API.
- Regression coverage includes exact-SHA validation, wrong event/branch/workflow/SHA, failed or duplicate aggregate jobs, no success publication if either workflow fails, per-workflow success/failure publication, status API response validation, and pending/finalize context mapping.
- [x] Full local regression: 68/68 Python tests, `actionlint`, extracted Release Management Bash syntax, digest-pinned ShellCheck and deployment E2E all passed.
- [ ] Push the branch and verify hosted CI/Security on the exact PR head SHA.
- [ ] After the PR is merged, verify GitHub reports both commit statuses from GitHub Actions integration `15368` on Release PR #25 and that `main-protection` recognizes them.
- [ ] Keep Release PR #25 open for owner review; do not create a version tag or publish/deploy anything until separately authorized and Android signing prerequisites are met.


## Commit-status response validation follow-up — 2026-11-30

- The first post-merge Release Management E2E run (`46314333018`) reached the pending-status publisher and failed because the Commit Status API response does not include a `sha` property. GitHub had already created `CI / quality-gate` as `pending` on Release PR #25's current head `2cccafa37c274e0e849b90ebb171dde8e40e881e`; the returned creator was `github-actions[bot]`. CI/Security dispatch did not start, and no release or deployment ran.
- Corrected response validation to verify the exact context, state, target URL and `github-actions[bot]` Bot creator. The SHA remains pinned in the POST request path; it is not inferred from the response.
- [x] Local regression: 68/68 Python tests, `actionlint`, extracted Release Management Bash syntax, digest-pinned ShellCheck and deployment E2E passed. The validator also accepted the actual GitHub status response, including its `github-actions[bot]` creator and absence of a `sha` field.
- [ ] Push the correction and verify hosted CI/Security.
- [ ] Verify the next Release Management run creates both pending statuses, dispatches both workflows, finalizes each status, and GitHub recognizes both required contexts from integration `15368` on PR #25.
- [ ] Keep PR #25 open for owner review; no release tag, artifact publication or production deployment.

- PR #28 uses `[no-release] ci(release): ...` rather than `fix(release): ...`: the repository title policy permits explicit no-release maintenance types such as `ci`, not a release-triggering `fix` with a no-release marker.
