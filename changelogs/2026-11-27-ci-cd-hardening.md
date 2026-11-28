# 2026-11-27 — CI/CD, dependency security and release hardening

## Scope and baseline

- Repository: HyperCord.
- Baseline commit: `b72c1770a9635682cb76987ce141efe4f41cdb23` (`main`).
- Working branch: `feature/ci-cd-hardening`.
- All changes are isolated from `main`.
- The repository PAT has admin permission. The `main` branch API currently reports `protected=false`; the rulesets endpoint and an attempted protection update return HTTP 403 (`Upgrade to GitHub Pro or make this repository public`) because this is a private organization repository on the current plan.
- Before editing, created and verified a Git bundle of all refs and a source archive. SHA-256 values are stored beside the backups in `/home/deadbabe/Dev/backups/HyperCord/ci-cd-hardening-20261127-GgWGLF/`.

## CI workflow changes

### Added `.github/workflows/ci.yml`

- Added PR, `main`, merge-queue, manual and reusable-workflow triggers to CI and Security.
- Restricted workflow tokens to read-only by default; only the release publication job receives tag/release write and provenance permissions.
- Added Go checks: `gofmt`, `go vet`, race-enabled tests, coverage artifact.
- Added Web checks: locked npm install, npm audit, TypeScript typecheck, Vitest, Next.js static build.
- Added a server E2E job that downloads the Web build from the same workflow run and replaces the checked-in `web/out` before running protocol tests.
- Added Flutter dependency-lock validation, analyzer, tests, Web build and Windows x64 release build.
- Added Android Gradle wrapper validation, strict dependency verification, lint, unit tests and Debug APK build artifact.
- Added Windows URL-policy tests and self-contained x64 publish.
- Added Compose validation, root/server Docker builds, production-container runtime smoke (`/healthz` and static Web entrypoint), and Trivy image scans.
- Added `quality-gate` so failures and skipped required jobs cannot silently produce a passing aggregate status.
- No path filters are used, avoiding skipped required checks.
- The required job names are explicitly `CI / quality-gate` and `Security / security-gate` for future `main` protection rules.

### Removed `.github/workflows/android.yml` and `.github/workflows/windows.yml`

- Removed automatic publication of Debug APKs and ordinary Windows builds from `main` pushes.
- Replaced those workflows with CI-only build artifacts and the controlled version-tag release pipeline.

## Security workflow changes

### Added `.github/workflows/security.yml`

- Added actionlint and hash-pinned zizmor workflow analysis; medium-or-higher, high-confidence zizmor findings fail the workflow.
- Added Gitleaks current-tree and full-history scans with a redacted reviewed baseline.
- Added `govulncheck`, npm audit and Trivy dependency/configuration scanning.
- Added CodeQL analysis for Go, Java/Kotlin, JavaScript/TypeScript and C#.
- CodeQL SARIF is stored as an artifact rather than uploaded to Code Scanning, avoiding a hard dependency on GitHub Advanced Security.
- Added `scripts/check_sarif_security.py` and six unit tests; a dedicated gate parses all language SARIF and fails on High/Critical security findings (`security-severity >= 7.0`).
- Added CycloneDX SBOM generation and upload.
- Added an aggregate `security-gate` status.

### Added `.gitleaks.toml` and `.gitleaks-baseline.json`

- The baseline contains three redacted findings from the pre-existing 18-commit history: one Firebase client API key and two occurrences of a hard-coded Giphy key.
- The Firebase client API key is explicitly allowlisted only in `android/app/google-services.json`; it is public client configuration, not a service-account credential. Its Google Cloud restrictions still require owner verification.
- Current source-tree scan is clean after removal of the Giphy fallback key and annotation of the public RFC 6238 test vector.
- The historical Giphy key must be revoked/rotated at the provider. No Git history rewrite was performed.
- The upgraded Firebase Messaging SDK reports the legacy registration-token API as deprecated. It is retained for compatibility because the server still accepts `fcm_token` and sends FCM HTTP v1 `token` targets; migrating to Firebase Installation IDs requires a coordinated Android/WebView/API/database/server change and remains a separate follow-up.

## Nightly regression

### Added `.github/workflows/nightly.yml`

- Added a five-minute TOTP parser fuzz run.
- Added race-enabled Go regression, Web tests/typecheck/dependency audit, Android lint/unit/build regression, Flutter analyze/tests, and Windows URL-policy tests.

## Controlled release pipeline

### Added `.github/workflows/release.yml`

- Requires a stable `vMAJOR.MINOR.PATCH` tag whose commit is already merged into `main`.
- Reuses CI and Security workflows before release builds.
- Android Release signing uses four secrets from the `android-signing` GitHub Environment and a temporary runner-local keystore.
- Windows is published as a self-contained x64 executable; it is currently unsigned.
- Added GHCR image publication after CI/Security and Android/Windows release builds, BuildKit SBOM/provenance metadata, and Trivy scan by immutable digest. Production rollout is opt-in and disabled until the protected environment and server bootstrap exist.
- Generates SHA-256 checksums and a CycloneDX SBOM.
- Generates GitHub artifact provenance attestations for public repositories.
- Publishes a versioned release and updates `android-latest` / `windows-latest` tags and release assets to the same source commit.
- The publish job references the `release` GitHub Environment; private-repository environment protections/secrets require GitHub Team/Enterprise for this organization and are not currently available on the repository plan.
- The production job uses a serialized `production` Environment rollout and remains skipped unless `AUTO_DEPLOY_ENABLED=true`; it requires a dedicated forced-command SSH key and the environment secrets documented in `deploy/README.md`.

## Dependency and build reproducibility

### Go

- Updated `server/go.mod` to Go `1.26.0` with toolchain `go1.26.11`.
- Updated `golang.org/x/sys` from `0.22.0` to `0.44.0`.
- Updated both Go Docker build stages to `golang:1.26.11-alpine3.23` and runtime stages to Alpine `3.23`.

### Web

- Updated Next.js to exact version `16.4.6`.
- Added exact Vitest version `5.1.2`.
- Added `typecheck` and `test` scripts.
- Added `web/src/lib/crypto.test.ts` covering base64url, key material, bundle encryption, room-key sealing, message and signalling AAD, file encryption, key separation, safety codes and UUIDs.
- Regenerated static export and lockfile.

### Android

- Added Gradle 8.13 Wrapper with the official distribution SHA-256.
- Updated Android Gradle Plugin to `8.13.2`, Kotlin Gradle Plugin to `2.2.21`, Google Services plugin to `4.6.0`, Firebase BoM to `35.2.0`, and Firebase Messaging to `26.0.2`.
- Added `android/app/gradle.lockfile` and `android/gradle/verification-metadata.xml`; the lock includes runtime, unit-test and Kotlin build-tool configurations, while AGP internal instrumentation-test configurations remain protected by checksum verification.
- Upgraded Kotlin's BouncyCastle tooling modules (`bcpg`, `bcpkix`, `bcprov`, `bcutil`) from vulnerable `1.80` / `1.80.2` to patched `1.85` and locked them.
- Added JUnit `4.13.2` and ten real JVM tests covering notification routing/fallbacks and Android WebView URL policy.
- Added conditional Release signing configuration driven only by environment variables.
- Independently checked 23 previously missing Android lint/AAPT2 artifact checksums against official Google Maven or Maven Central sidecars; SHA-256 verification metadata records the verified origin.

### Windows

- Updated target framework from `net8.0-windows` to `net10.0-windows`.
- Updated Microsoft WebView2 SDK to `1.0.4370.26`.
- Added locked NuGet restore, including the `win-x64` runtime graph.
- Added `windows/HyperCord.Tests` with exact-origin and unsafe-scheme regression tests.

## Application security fixes

### `windows/UrlPolicy.cs`, `windows/MainForm.cs`

- Replaced `StartsWith(StartUrl)` trust checks with exact HTTPS host, port, scheme and userinfo validation.
- Restricted top-level navigation to the application origin, `about:blank`, and blob URLs originating from the application.
- Restricted external browser launches to HTTP(S) URLs without userinfo.
- Permission auto-grants now apply only to the exact application origin.

### `android/AndroidUrlPolicy.kt`, `android/MainActivity.kt`

- Replaced the vulnerable `startsWith("https://hc.nexxrt.com")` WebView check with exact HTTPS host, port and userinfo validation.
- Kept `about:blank` and blob URLs from the trusted application origin inside the WebView.
- External browser handoff and DownloadManager accept only HTTP(S) URLs without userinfo; `javascript:`, `file:`, `data:`, `intent:` and malformed URLs are blocked.

### `server/internal/api/handlers.go`, `.env.example`

- Removed the committed Giphy API key fallback.
- When `GIPHY_API_KEY` is unset, the handler returns curated local GIF results rather than making an external request.
- Documented `GIPHY_API_KEY` as an optional runtime secret.

## Test additions

- `server/internal/totp/totp_test.go`: RFC 6238 SHA-1 known-answer vectors, time-window and malformed-code tests, secret generation, URI encoding, fuzz target.
- `server/internal/api/handlers_test.go`: Giphy fallback behavior without a configured API key.
- `web/src/lib/crypto.test.ts`: nine focused cryptographic regression tests.
- `windows/HyperCord.Tests/UrlPolicyTests.cs`: exact-origin, userinfo, suffix-domain, port, scheme, blob and external URL cases.
- `android/app/src/test/kotlin/com/nexxrt/hypercord/PushMessagePolicyTest.kt`: seven notification-routing and payload-fallback tests.
- `android/app/src/test/kotlin/com/nexxrt/hypercord/AndroidUrlPolicyTest.kt`: three WebView/external URL policy tests.

## Docker and repository hygiene

- Reworked `.dockerignore` to exclude secrets, generated files, local caches and unrelated client products from the server build context.
- Added `server/.dockerignore`.
- Added .NET build-output and Web coverage ignore rules.

## Documentation

- Added `SECURITY.md`.
- Added `.github/dependabot.yml` for GitHub Actions, Go, npm, Pub, Gradle, NuGet and both Docker build contexts, with a seven-day version-update cooldown (security updates remain immediate), plus `.github/zizmor-1.33.1.txt` with wheel hashes.
- Added `docs/CI_CD.md` with local commands, GitHub settings, signing secrets and release steps.
- Added `docs/CI_CD_REMEDIATION_PLAN.md` with completed work and external follow-ups.
- Updated `README.md` with current toolchains and CI/CD entry points.
- Appended the project journal in `log.md`.

## Verification performed locally

- Baseline Go tests, race detector and `go vet` passed.
- Next.js 16.4.6 production static build passed.
- TypeScript typecheck passed.
- Vitest cryptography suite passed.
- `npm audit --audit-level=high` passed after the Next.js upgrade.
- Go 1.26.11 `go test -race ./...` passed.
- Go 1.26.11 `go vet ./...` passed.
- Go 1.26.11 `govulncheck ./...` passed after the `golang.org/x/sys` update.
- Windows URL policy test project passed locally under .NET 10.
- Windows application cross-target build and self-contained x64 publish passed with `EnableWindowsTargeting=true`; removed the unused WebView2 WPF assembly reference and the prior WindowsBase conflict warning.
- Gradle 8.13 wrapper checksum verified; strict dependency verification passed for the Kotlin BouncyCastle tooling configuration and Android lint/unit/debug build.
- Android test suite: 10 tests passed, 0 failed, 0 skipped.
- Android Release build passed with a temporary test keystore; `apksigner verify --verbose --print-certs` confirmed a valid v2-signed APK. The temporary key was deleted; no production signing key was created or stored.
- Gitleaks current-tree scan passed; historical scan passed against the redacted baseline.
- Trivy 0.76.2 source scan including development/build dependencies: 0 High/Critical vulnerabilities and 0 misconfigurations; both Docker images: 0 OS/library High/Critical vulnerabilities.
- Docker Compose validation, both Docker builds and a root-image runtime smoke test (`/healthz` plus static web entrypoint) passed.

## Not yet verified / external prerequisites

- The first GitHub-hosted CI/Security runs were executed on main; their results and two blocking root causes across three failed jobs are recorded below. The corrective feature branch has since passed both full push-triggered workflows; a PR run remains required before merge.
- Android Debug lint/tests/build and a temporary-key Release signing test passed locally. Production release signing still requires the four `android-signing` GitHub Environment secrets.
- Flutter 3.50.1 locked package resolution, analyze, unit test and Web build passed locally. The Windows x64 Flutter build is verified by the GitHub-hosted CI job, which passed on the first main run.
- Release approval requires configuring the `release` Environment and branch/tag rulesets.
- Giphy key rotation must be performed at Giphy.
- Firebase Android API key restrictions must be confirmed in Google Cloud.
- Windows Authenticode signing is not configured.

## Live GitHub repository settings

- Confirmed repository visibility is private and PAT permissions include `admin=true`.
- Confirmed Actions default workflow permissions are `read`; `can_approve_pull_request_reviews=false`.
- Confirmed all current external Action references use full commit SHAs. Repository enforcement `sha_pinning_required` is still `false`; the UI setting is documented for the owner to enable.
- The `main` branch currently reports `protected=false`. GitHub rejects the rulesets endpoint and protection updates at the plan level, so no classic protection is active and any parent ruleset state cannot be inspected.

## Production Docker deployment preparation

- Replaced the production Compose `server.build` with `image: ${HYPERCORD_IMAGE}` and `pull_policy: always`; image reference is supplied by ignored `deploy/image.env`, with a non-secret example template.
- Added a Docker healthcheck for `/healthz`, graceful stop period and a real database readiness check. `/healthz` now returns HTTP 503 with `ok=false` if the SQLite query fails; regression tests cover both healthy and unavailable DB behavior.
- Added `deploy/remote-deploy.sh` as a restricted SSH forced command. It accepts only a GitHub actor and a SHA-256 digest, reads the short-lived GHCR token from stdin, authenticates using a temporary `DOCKER_CONFIG`, preserves the existing Compose project/volume, creates an offline backup of the stopped `/data` volume, checks the new container health and rolls back to the previous image reference on failure.
- Added fake-Docker tests for successful rollout, volume backup, unhealthy-image rollback, first-time migration guard and invalid SSH command rejection; ShellCheck v0.10.0 is pinned by image digest and runs in CI.
- Extended `release.yml`: after CI/Security, build and push `ghcr.io/pohek-ltd/hypercord` with release/commit tags and BuildKit SBOM/provenance metadata, scan the pushed digest with Trivy, and optionally deploy it through the restricted SSH command. `production` rollout requires `AUTO_DEPLOY_ENABLED=true` and is disabled by default.
- Added `deploy/README.md`, `authorized_keys.example`, `remote-deploy.conf.example` and `image.env.example` with bootstrap, SSH restrictions, secrets, backup and recovery instructions.
- Production server deployment has not been executed: hostname, current Compose project/volume names, deployment user and host key are not yet known. Release images support 64-bit x86 (`amd64`) and ARM (`arm64`); confirm the host architecture and complete the one-time migration from the current build-based deployment before enabling automatic rollout.
- GitHub reported four open Dependabot alerts on `main`, all for PostCSS 8.4.31 (two High, two Moderate). The feature branch resolves the affected ranges with PostCSS 8.5.23 / 8.5.33; `npm audit --audit-level=moderate` reports zero vulnerabilities. Alerts remain attached to `main` until merge.
- Tightened deployment rollback to accept only immutable GHCR digests; made rollback cleanup best-effort so temporary Docker credentials are removed even when recovery commands fail. Volume inventory failures now fail closed rather than silently treating an unknown volume state as empty. Existing unexpected `app_data` volume names are rejected to prevent a fresh empty volume from masking production data. The deploy script discovers stopped containers, rejects ambiguous/duplicate `image.env` values, verifies the running image matches the recorded digest, and refuses to replace data on mismatch.
- Moved backup retention pruning until after the new server passes its health check; failed deployments retain both the previous and the new pre-deployment backups. Regression tests cover stopped-container recovery, image mismatch, duplicate config, volume inventory failure/mismatch and backup retention.
- Pinned the backup utility image (`alpine:3.23`) by digest in both the default and example deployment configuration; the forced-command script rejects mutable backup image references.
- Corrected the production enable switch to a repository-level Actions variable. GitHub evaluates the job-level `if` before the `production` Environment is made available; Environment-level secrets remain scoped to the deployment job.
- Added a separate Dependabot Docker Compose update target for `/deploy`, so Caddy/Coturn image updates arrive as reviewed dependency PRs rather than being silently changed during an application release.
- Expanded the existing AGENTS.md while preserving its project map and verification commands; the owner subsequently authorized its inclusion in the main merge. The current follow-up adds the OCI verifier to the map.
- The production image now publishes both `linux/amd64` and `linux/arm64` manifests. The release workflow uses digest-pinned QEMU/Buildx Actions and scans both platforms independently before deployment; the production host architecture still must be confirmed as one of these supported architectures.
- CI now executes the same Compose-style Docker healthcheck against the built production image and includes a required QEMU/Buildx multi-platform OCI build. The job parses `index.json` and fails unless both `linux/amd64` and `linux/arm64` manifests are present, so the production release path is tested on PRs rather than first during release.

## Verification results

- Go: formatting, vet, race tests and E2E passed; measured statement coverage 14.1% for `cmd/...` and `internal/...` (no threshold enforced).
- Web: locked npm install, audit (0 vulnerabilities), typecheck, 9/9 unit tests and static production build passed.
- Android: fresh dependency verification, clean Debug build, lint, 10/10 JVM tests and temporary-key signed Release APK verification passed. Temporary signing material was deleted. Firebase token and Kotlin compiler deprecation warnings remain.
- Windows: locked restore, 32/32 URL policy tests and self-contained win-x64 publish passed.
- Docker: Compose validation, production and standalone image builds, DB-backed healthcheck, `/healthz`, static Web response and both Trivy image scans passed (0 High/Critical).
- Security: Gitleaks (working tree and 21 commits) no leaks; govulncheck no reachable vulnerabilities; Trivy source scan 0 High/Critical and 0 misconfigurations; Zizmor no findings at configured threshold; actionlint, ShellCheck, Bash syntax and SARIF tests (6/6) passed.
- Fake-Docker deployment regression suite passed.
- Flutter 3.50.1 locked package resolution, analysis, unit test and Web build passed locally; the Windows Flutter build and the first GitHub CI/Security workflow results are recorded below. Production deployment and GitHub branch protection remain blocked pending host details and GitHub Team/Enterprise respectively.
- Pinned the root/server Docker build stages and production Caddy/Coturn images to OCI index digests verified directly against Docker Registry manifests. Dependabot tracks Dockerfiles in / and /server plus the Docker Compose manifest in /deploy.
- Hardened the rollout against overlapping deployments with a host-side `flock` lock. The service-stop step now arms rollback before invoking Compose, covering partial-stop failures; fake-Docker tests verify the previous digest is restored and the old server is restarted. A lock-contention regression test ensures a second deploy exits before invoking Docker.
- Fixed the multi-platform CI validator to recurse through nested OCI image indexes, validate SHA-256 descriptors, and confirm both `linux/amd64` and `linux/arm64`. The actual Buildx OCI artifact was built for both architectures and passed this corrected parser.
- Documented the production host prerequisite for `flock` (`util-linux`) and the global deployment serialization lock.


## Live CI corrective follow-up

- Inspected the first GitHub Actions run at job/step level. Android CI and CodeQL Java/Kotlin both failed before invoking Gradle because gradle/actions at the repository root is not an action entry point. Replaced it with the official gradle/actions/wrapper-validation and gradle/actions/setup-gradle sub-actions at the verified pinned commit in CI, Security, Nightly and Release workflows.
- Fixed the blocking ShellCheck SC2034 finding in the production-container smoke test by including the attempt counter in the timeout diagnostic. Extracted all 69 Bash/POSIX workflow run scripts and verified them with the same digest-pinned ShellCheck image used in CI.
- Extracted OCI platform validation into scripts/verify_oci_platforms.py, with recursive nested-index traversal and SHA-256 descriptor verification. Added ten OCI verifier unit tests for real BuildKit nested index shape, malformed root/index/descriptor/platform data, missing architecture/blobs, corrupted descriptor digest, oversized index payloads and empty requirements. Both saved two-platform Buildx OCI archives passed the hardened verifier for linux/amd64 and linux/arm64.
- Follow-up local checks: actionlint passed; 69/69 workflow shell blocks passed ShellCheck; the combined Python suite now passes 16/16; the real OCI archive had previously verified linux/amd64 and linux/arm64. PR-specific validation is recorded below.


## Dependabot /deploy correction

- The first scheduled Dependabot run for /deploy failed because the Docker ecosystem searches for Dockerfiles/Kubernetes manifests and does not parse Compose manifests. Changed that entry to the documented docker-compose ecosystem, retaining /deploy, weekly updates, cooldown and PR limit. Root and server Dockerfile entries remain on the docker ecosystem.


## Follow-up PR creation (owner-created PR)

- Pushed feature/ci-cd-first-run-fixes to origin; functional CI/OCI/deployment test fixes are in 297981f. The fine-grained PAT still receives HTTP 403 for `createPullRequest`, but the owner opened PR [#28](https://github.com/Pohek-LTD/HyperCord/pull/28) manually. It targets `main` from `feature/ci-cd-first-run-fixes`; it was initially opened at 4baf09c and the latest pushed head is e2cf030. The branch's prior push-triggered workflows passed: CI 46043982638 (10/10 jobs) and Security 46043982566 (9/9 jobs) on 297981f.
- The first main CI run 46033597085 exposed the known Android action-path issue. Later main runs 46033734478 (CI) and 46033734534 (Security) completed with the same pre-fix defects: Android Gradle setup, ShellCheck SC2034 and CodeQL Java/Kotlin Gradle setup. Other jobs passed. The feature branch corrected these defects and passed both full workflows.

## Feature-branch push validation

- Added `feature/**` to the push filters for CI and Security. The earlier feature-branch workflows passed on `297981f`: CI `46043982638` (10/10) and Security `46043982566` (9/9). The later push runs `46053001221` (CI, 9 jobs) and `46053001224` (Security, 8 jobs), and PR runs `46053008263` (CI, 9 jobs) and `46053008245` (Security, 8 jobs), were all blocked before job startup by the same GitHub Actions billing/spending-limit annotation. No code or test step ran in those four runs.

## Deployment lock test reliability follow-up

- First feature-branch GitHub CI passed Go, Web, Android, Flutter, Windows desktop, Flutter Windows and server/Web integration. The container job failed in the lock-contention regression: the background `flock -c sleep 4` holder was not observed inside the fixed polling window. Replaced it with an explicit lock-owning subshell, ready marker and FIFO release signal. The test now verifies lock ownership before checking rejection of a concurrent deployment and cleans up the holder on exit.
- Reproduced locally and ran the complete deployment regression suite 10 consecutive times; all 10 passed. The correction was confirmed by the subsequent GitHub CI run 46043982638: the container build/scan job and the complete CI quality gate passed.


## Successful feature-branch hosted validation

- CI run 46043982638 on commit 297981f completed successfully: 10/10 jobs, including Android, Go, Flutter Linux/Windows, Windows desktop, Web, server/Web integration, production Docker build+scan, multi-platform OCI build and CI quality gate.
- Security run 46043982566 completed successfully: 9/9 jobs, including all four CodeQL languages, Gitleaks, dependency/SBOM, static workflow audit, High/Critical SARIF gate and final Security gate.
- The OCI verifier passed on GitHub and confirmed linux/amd64 plus linux/arm64. The deployment lock regression passed on GitHub after the FIFO-based deterministic test correction; local deployment suite passed 10 consecutive runs.
- PR #28 is open after owner creation. Initial PR runs `46051412762`/`46051412724` and later push/PR runs `46053001221`, `46053001224`, `46053008263` and `46053008245` failed before runner assignment. The GitHub UI now exposes the exact generic annotation: `The job was not started because recent account payments have failed or your spending limit needs to be increased.` This confirms an account/organization Actions billing or spending-limit block; the message does not identify which of the two billing conditions applies. No job steps ran. Do not change code/workflows or retry until the owner resolves Billing & plans. Afterward rerun the failed jobs in the two PR workflows and require both quality gates to pass. No merge to main or production deployment was performed.


## PR #28 hosted-runner blocker confirmed — 2026-11-27

- Inspected the four latest GitHub Actions runs directly in the authenticated repository UI. Push CI `46053001221` (9 jobs), push Security `46053001224` (8), PR CI `46053008263` (9) and PR Security `46053008245` (8) all failed before runner startup. Every job annotation reports: `The job was not started because recent account payments have failed or your spending limit needs to be increased.`
- This confirms an account/organization Actions billing or spending-limit block. The annotation is generic and does not distinguish failed payment from a spending cap. Earlier `runner_id=0` / `BlobNotFound` observations were consequences of jobs never starting, not evidence of a code defect. No test steps ran. Do not retry or modify workflow code until the owner resolves Billing & plans; then rerun the PR CI and Security failed jobs.
- GitHub Settings → Rulesets shows no rulesets and explicitly states that rulesets will not be enforced on this private repository until the organization upgrades to GitHub Team. The Branches page has no active classic protection rule. Keep the repository private; `main` remains unprotected until the plan constraint is resolved.
- Revalidated the current local feature checkout: Python security/OCI tests `16/16`; Bash syntax; fake-Docker deployment regression; digest-pinned ShellCheck; actionlint `v1.7.12`; root and production Docker Compose config validation using temporary sample env files; and `git diff --check` all passed. Temporary `.env` and `deploy/image.env` copies were removed. These local checks do not replace the still-blocked hosted PR workflows.
- PR #28's pushed head remains `e2cf030`. Local documentation-only follow-up commits are not pushed. Production has not been deployed or modified.
