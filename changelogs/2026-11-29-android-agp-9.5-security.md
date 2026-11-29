# Android AGP 9.5.3 build and dependency security — 2026-11-29

## Reason

Dependabot PR #11 proposed AGP 9.5.3. Its Actions run (`46186212029`) was red. The initial run contained two repository executable-mode failures and an Android toolchain/CodeQL failure. The executable-mode defects were fixed by PR #12 and are already present in `main`; this follow-up focuses on the AGP 9.5.3 migration and its remaining supply-chain findings.

## Changes

- Updated the Android Gradle Wrapper to 9.9.2 and pinned the official distribution SHA-256.
- Migrated to AGP 9.5.3 built-in Kotlin. Removed `org.jetbrains.kotlin.android` plugin application and obsolete `kotlinOptions` DSL.
- Preserved strict Gradle dependency verification and dependency locking.
- Trivy identified vulnerable dependencies in the build-only `androidLintTool` configuration, which remains in scope for supply-chain scanning even though it is not packaged in the APK:
  - Guava `33.4.0-jre` — CVE-2026-102554, fixed in `33.7.2-jre`.
  - Bouncy Castle `1.80.2` — CVE-2026-8763 and CVE-2026-13506, fixed in `1.85`.
- Added narrowly scoped resolution rules for `androidLintTool`; locked Guava at `33.7.2-jre` and Bouncy Castle `bcpkix-jdk18on`, `bcprov-jdk18on` and `bcutil-jdk18on` at `1.85`. Kept the existing Kotlin build-tool Bouncy Castle override.
- Added Gradle verification metadata for the resolved toolchain. All 233 newly introduced SHA-256 records were independently checked against repository sidecars: 103 Google Maven SHA-256 sidecars, 38 Maven Central SHA-256 sidecars, and 92 Maven Central SHA-1 sidecars followed by SHA-256 rehashing.
- Incorporated current `origin/main` (`0ab435c3767a1ccd287fc65c5082b9cb56346624`) into the existing PR branch without conflicts. The merge is local until pushed; `main` was not modified.

## Verification

- Android Gradle 9.9.2 / AGP 9.5.3 with `--dependency-verification=strict`: clean `lintDebug`, `testDebugUnitTest`, `assembleDebug` and `assembleRelease` all passed.
- Android JVM tests: 15 passed, 0 failures, 0 errors, 0 skipped.
- Android lint task passed with 18 non-blocking findings; none were suppressed. Findings include obsolete lint metadata from an older AndroidX lint check, target-SDK/Picture-in-Picture recommendations, newer available SDK/library versions, obsolete SDK checks, unused resources and KTX suggestions. They remain a separate cleanup backlog.
- Debug APK: 4,903,813 bytes. Local Release APK: 3,850,519 bytes, unsigned because no production signing material was used.
- Exact pinned Trivy source scan (`--include-dev-deps --scanners vuln,misconfig --pkg-types os,library --severity CRITICAL,HIGH --ignore-unfixed`) reported zero High/Critical findings after the lock update.
- New dependency verification records were checked against Maven repository sidecars as described above.
- Python repository tests: 32/32.
- Go: `gofmt`, `go vet ./...` and `go test -race ./...` passed across all packages; server E2E passed.
- Web: `npm ci`, `npm audit --audit-level=high` (zero vulnerabilities), `npm run typecheck`, `npm test` (103 Vitest + 14 Node security tests) and `npm run build` passed.
- Local Gradle used a temporary init script to use Google's Maven Central mirror because this host's direct Maven Central endpoint did not return the required artifacts. No repository-level Maven configuration was changed.

## Not yet verified

- Fresh GitHub CI and Security runs on the updated PR #14 head are pending. Do not merge until both required quality gates pass on the exact pushed SHA.
- The local Release APK is unsigned; production signing still belongs to the protected release Environment.
- No GitHub repository settings, branch protection, Environment secrets, production deployment or Git history were changed.
