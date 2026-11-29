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
- [x] Preserve Release Please-generated release notes in the published GitHub Release.
- [x] Disable shared Gradle caches in the signed release workflow.
- [x] Use PR events as the canonical feature-branch CI/Security trigger; remove duplicate feature-branch push runs and duplicate check names.
- [x] Add a required Docker/Buildx E2E that executes the real release build/promotion steps against a digest-pinned local OCI registry, including retry and atomic conflict rejection.
- [ ] Verify hosted CI and Security on the implementation PR.
- [ ] After merge, verify Release Please creates/updates a real Release PR and its dispatched checks appear on the exact PR SHA.
- [ ] Verify the first real draft tag dispatch and publication after owner-controlled signing/configuration prerequisites are met.

## Git state

- Initial base SHA: `512136478db4daf18187bb25293fc8a4c2f95830`.
- `origin/main` advanced through merged PR #22 to `44b84d872e24b415bfba8f56a681046d511f9f49`; the feature branch was cleanly rebased onto this exact main SHA on 2026-11-29.
- Work branch: `feature/automated-release-pipeline`.
- Implementation commit: `7c5868aec013fb2b6b8ebab72bdebb80233287d0` (`[no-release] build(release): automate SemVer release pipeline`).
- Pull request: [#23](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/23), title `[no-release] build(release): automate SemVer release pipeline`, base `main`. The branch push and PR creation succeeded; the PR's first hosted CI/Security runs were still queued/in progress when this ledger update began.
- Backup of original base: `/home/deadbabe/Dev/backups/HyperCord/automated-semver-20261129/hypercord-before-release-automation.bundle`; SHA-256 is in the adjacent `SHA256SUMS`.
- Prepared version: `1.1.0`; no stable tags/releases existed at task start and none were created by this work.
- Release Please labels `autorelease: pending` and `autorelease: tagged` exist in the repository.

## Owner/admin prerequisites — verified blockers

The connected `Forexpuk` identity has repository `Write`, not `Admin`.

- `GET /branches/main/protection` returned HTTP 404 and the repository rulesets API returned an empty list. `main` is currently unprotected.
- The Environments API returned `total_count=0`; `android-signing`, `release` and `production` are not configured.
- Actions policy endpoints returned HTTP 403, so **Allow GitHub Actions to create and approve pull requests** and default workflow-token policy could not be inspected.
- A repository administrator must restore main protection, enable GitHub Actions PR creation, create a `v*` ruleset that permits creation but blocks updates/deletion, and configure `android-signing`/`release` Environments and the existing signing secrets.
- Do not merge or publish a release on the assumption that these settings/secrets already exist. The account cannot make these admin changes, and `AGENTS.md` forbids bypassing governance or merging without explicit owner permission.

## Local verification performed

- Full Python regression suite: 49/49 passed (version 11/11, PR title policy 8/8, release automation 7/7, plus existing repository/security/OCI tests).
- `scripts/version.py check`: passed (`1.1.0`, Android build code `1001000`).
- Release Please config and manifest: valid against upstream JSON schemas; JSONPath mirror paths validated.
- `actionlint`: passed.
- Zizmor 1.33.1 at the exact CI policy threshold (`--min-severity medium --min-confidence high`): no findings.
- ShellCheck: all 24 Bash run steps extracted from release-management/release workflows passed.
- Release image build/promotion E2E: passed against a digest-pinned local registry. The exact candidate digest was preserved for version/commit tags, retry reused the version digest, and a conflicting commit tag was rejected without partial tag creation.
- Go: `gofmt`, `go vet ./...`, race-enabled unit tests and race-enabled server E2E passed.
- Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), typecheck, Vitest 107/107, security tests 14/14 and production build passed.
- Windows: locked win-x64 restore, URL policy tests 32/32 and self-contained single-file win-x64 publish passed.
- Android: strict dependency-verification `lintDebug`, `testDebugUnitTest` (15/15), `assembleDebug` and `assembleRelease` passed with JDK 21 and the isolated SDK. Direct Maven Central returned HTTP 404 for valid artifacts, so an ephemeral init script routed Maven Central to Google's mirror without changing project repository configuration. A temporary 3072-bit RSA test key signed the local Release APK; `apksigner` verified APK Signature Scheme v2. The temporary key was removed; no production signing secret was used.
- `git diff --check`: passed.

## Next actions

1. [x] Push `feature/automated-release-pipeline` and open PR #23 with title `[no-release] build(release): automate SemVer release pipeline`; the prefix prevents this infrastructure PR from generating a product release.
2. Wait for hosted `CI / quality-gate` and `Security / security-gate` on the new exact PR head after the feature-branch trigger change; fix any actual failures rather than bypassing checks.
3. Ask a repository administrator to complete the owner/admin prerequisites above. Do not merge from this non-admin identity or publish `1.1.0` automatically.
4. After an authorized merge and admin configuration, verify the first Release Please PR, exact-head CI/Security dispatches, draft tag, release workflow dispatch, signed artifacts, scanned GHCR digest promotion and final GitHub Release.
