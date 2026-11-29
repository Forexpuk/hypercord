# Automated SemVer release management

## Change

- Added Release Please manifest/config bootstrapped at the prepared `1.1.0` baseline and the current pre-automation `main` SHA. Release Please calculates SemVer bumps from merged Conventional Commit PR titles and prepares one reviewed Release PR; maintenance-only PRs use an explicit `[no-release]` prefix so they cannot create accidental PATCH releases.
- Kept `VERSION` canonical and made `.release-please-manifest.json` a checked/synchronized version mirror, including the manual version override path.
- Added required PR-title validation and regression tests for title parsing, Release Please configuration, version-manifest synchronization and release workflow ordering. Added a Docker/Buildx E2E that executes the actual candidate/promotion shell steps against a disposable local registry, including retry and partial-promotion rejection, to the multi-architecture CI job.
- Added a serialized release-management workflow. It validates Release PR titles, dispatches CI and Security on the exact Release PR SHA (avoiding GITHUB_TOKEN event suppression), checks both aggregate results, creates draft versioned releases/tags and explicitly dispatches the tag-based release workflow.
- Hardened publication: GHCR first publishes a unique candidate tag, scans both platform manifests by immutable digest, and only then promotes the same digest to version/commit tags. Versioned GitHub Releases retain Release Please-generated notes and publish after the rolling aliases are updated.

## Verification

- `python3 scripts/version.py check`: passed (`1.1.0`, Android build code `1001000`).
- Full Python regression suite: 49/49 passed (`test_version.py` 11/11, `test_pr_title.py` 8/8, `test_release_automation.py` 7/7, plus existing repository/security/OCI tests).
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

## Owner prerequisites / limitations

- A repository administrator must enable **Allow GitHub Actions to create and approve pull requests** under Settings → Actions → General. The current `Forexpuk` identity has Write, not Admin, so this setting could not be inspected or changed.
- The Android signing Environment must contain the existing four required signing secrets before a production APK release can complete. No signing key was created or modified.
- Configure a `v*` tag ruleset that blocks updates/deletion while allowing new version tags. This also requires repository Admin.
- Windows WebView2 remains unsigned with Authenticode; checksum and provenance do not replace publisher signing.
- No GitHub Release/tag or production deployment was created by this change.
