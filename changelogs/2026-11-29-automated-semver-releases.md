# Automated SemVer release management

## Change

- Added Release Please manifest/config bootstrapped at the prepared `1.1.0` baseline and the current pre-automation `main` SHA. Release Please calculates SemVer bumps from merged Conventional Commit PR titles and prepares one reviewed Release PR; maintenance-only PRs (including `build`) use an explicit `[no-release]` prefix so they cannot create accidental PATCH releases. Shipped dependency fixes use `fix(deps)`.
- Enforced squash-only PR merges so Release Please commit overrides remain effective, and restricted required aggregate status checks to GitHub Actions integration `15368`.
- Corrected the title validator to treat build-only changes as maintenance (`[no-release] build`) while permitting breaking maintenance-type changes to produce MAJOR releases.
- Kept `scripts/version.py set` usable as a recovery tool when version mirrors have drifted; it repairs them from canonical `VERSION` instead of requiring them to be consistent beforehand.
- Aligned the GHCR image namespace with the personal repository owner (`ghcr.io/nexxrt/hypercord`) and added the OCI source label so the repository-scoped `GITHUB_TOKEN` can publish the linked package.
- Fixed the restricted deployment command's actor grammar to accept `github-actions[bot]` on automated workflow dispatches without permitting arbitrary shell characters; added a regression case.
- Isolated private GHCR credentials in a per-job temporary Docker config, mounted it read-only for Trivy's remote digest scans, and removed it in an always-run cleanup step.
- Kept `VERSION` canonical and made `.release-please-manifest.json` a checked/synchronized version mirror, including the manual version override path.
- Added required PR-title validation and regression tests for title parsing, Release Please configuration, version-manifest synchronization and release workflow ordering. Added a Docker/Buildx E2E that executes the actual candidate/promotion shell steps against a disposable local registry, including retry and partial-promotion rejection, to the multi-architecture CI job.
- Added a serialized release-management workflow. It validates Release PR titles, dispatches CI and Security on the exact Release PR SHA (avoiding GITHUB_TOKEN event suppression), checks both aggregate results, creates draft versioned releases/tags and explicitly dispatches the tag-based release workflow.
- Hardened publication: GHCR first publishes a unique candidate tag, scans both platform manifests by immutable digest, and only then promotes the same digest to version/commit tags. Versioned GitHub Releases retain Release Please-generated notes and publish after the rolling aliases are updated.

## Verification

- `python3 scripts/version.py check`: passed (`1.1.0`, Android build code `1001000`).
- Full Python regression suite: 53/53 passed (`test_version.py` 12/12, `test_pr_title.py` 9/9, `test_release_automation.py` 9/9, plus existing repository/security/OCI tests).
- Go: `gofmt`, `go vet ./...`, race-enabled unit tests and race-enabled server E2E passed.
- Web: clean `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), TypeScript, Vitest 107/107, security tests 14/14 and production build passed.
- Windows: locked `win-x64` restore, URL policy tests 32/32 and self-contained single-file win-x64 publish passed.
- Android: strict dependency-verification `lintDebug`, `testDebugUnitTest` (15/15), `assembleDebug` and `assembleRelease` passed with JDK 21 and the isolated SDK. Direct Maven Central returned 404 for valid artifacts, so an ephemeral init script redirected Maven Central to Google's mirror without modifying repository configuration. A temporary 3072-bit RSA test key signed the local Release APK; `apksigner` verified APK Signature Scheme v2. The temporary key was removed; no production signing secrets were used.
- Release Please config and manifest validated against the upstream JSON schemas; JSONPath mirror paths were checked against the installed JSONPath implementation.
- `actionlint -color`: passed.
- Zizmor 1.33.1 using the repository CI policy (`--min-severity medium --min-confidence high`): no findings.
- ShellCheck on all 24 Bash steps extracted from the release workflows: passed.
- Release image promotion E2E passed against a digest-pinned local OCI registry: exact Buildx digest was preserved for both tags, retry reused the existing version tag, and a conflicting commit tag caused rejection before any version tag was created.
- Hosted CI and Security PR workflows passed on commit `de8a8f548e220c1c0204e6caa381df48147699a9` (run IDs `46253639495` and `46253639430`). A redundant feature-branch push Security run hit Maven Central HTTP 429 in CodeQL's Android build; the PR Security run passed. Feature-branch push triggers were removed so subsequent PR updates run only the canonical PR checks. The first real Release PR/tag/publication flow remains to be exercised. The current prepared `1.1.0` was not tagged or published.

## Repository settings and remaining publication prerequisite

- Applied and verified `main-protection` (ruleset `28334201`): PR required, squash-only merge, one approval, exact aggregate CI/Security checks restricted to GitHub Actions integration `15368`, up-to-date branch, conversation resolution, force-push/deletion blocked, no bypass actors.
- Applied and verified `immutable-version-tags` (ruleset `28334202`): `v*` tags may be created but cannot be updated or deleted.
- Enabled Actions PR creation while retaining read-only default `GITHUB_TOKEN` permissions; enforced full-length action SHA pinning.
- Created `android-signing`, `release` and `production` Environments, each restricted to `v*` tags. Production remains disabled because `AUTO_DEPLOY_ENABLED` is absent.
- The repository and `android-signing` Environment currently have no Actions secrets. The four Android signing secrets must be populated before the first signed APK can be published. No production signing key was created or changed.
- Windows WebView2 remains unsigned with Authenticode; checksum and provenance do not replace publisher signing.
- No GitHub Release/tag or production deployment was created by this change.

## Live repository configuration (2026-11-29)

The owner-level GitHub settings have now been applied and read back through the API. `main` and version tags are protected; Actions can create Release PRs; SHA pinning is enforced; the three release/deployment Environments exist with `v*` tag policies. The only known blocker to a successful signed Android publication is the absence of the four Android signing secrets. The optional production deployment remains off.
