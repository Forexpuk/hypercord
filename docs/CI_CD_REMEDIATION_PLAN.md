# HyperCord CI/CD remediation plan

**Baseline:** `b72c1770a9635682cb76987ce141efe4f41cdb23` (`main`, 2026-11-27)
**Merged implementation branch:** feature/ci-cd-hardening (integrated into main at fd0cce455d933abc994c86b2757b39a291838ab6).
**Current verification follow-up branch:** feature/ci-cd-first-run-fixes.

## Objective

Make every supported product component buildable and testable before merge, enforce dependency and source-security checks, and publish only versioned, traceable release artifacts. Preserve the existing Android and Windows rolling download aliases while ensuring that each alias points to the same source commit as its uploaded binary.

## Scope guard

This work is limited to the original request: improve the repository pipelines, add meaningful automated/regression tests, and enforce source/dependency/workflow security checks. Application changes are included only when they directly fix a confirmed issue discovered in this review or are required to make the checks reliable. Unrelated feature work, broad refactoring and opportunistic vulnerability remediation belong in separate findings/branches and must not be silently folded into this task.

Every security finding must have evidence, affected component, impact, reproducible test and disposition. Findings outside this scope are recorded for a separate decision rather than automatically implemented.

## Work plan and status

### 1. Preserve the baseline

- [x] Confirm the starting worktree is clean.
- [x] Create a Git bundle containing all refs.
- [x] Create a source archive of the baseline commit.
- [x] Verify the bundle and archive and record SHA-256 hashes.
- [x] Create an isolated feature branch; do not modify `main`.

Backup directory: `/home/deadbabe/Dev/backups/HyperCord/ci-cd-hardening-20261127-GgWGLF/`.

### 2. Fix source and toolchain security issues

- [x] Upgrade Next.js to patched `16.4.6`; add unit tests and a test command.
- [x] Pin the server toolchain to Go `1.26.11` and update vulnerable `golang.org/x/sys` to `0.44.0`.
- [x] Upgrade the Windows desktop target from unsupported .NET 8 to .NET 10 LTS.
- [x] Update Microsoft WebView2 SDK and lock NuGet dependencies.
- [x] Replace prefix-based WebView origin checks in Windows and Android with exact HTTPS-origin validation; block unsafe external schemes and userinfo.
- [x] Add regression tests for Windows and Android URL origin, userinfo, port, scheme, blob and external-navigation handling.
- [x] Remove the hard-coded Giphy API key; preserve curated fallback results and document the optional environment variable.
- [x] Add RFC 6238 TOTP vectors and malformed-input fuzz coverage.

### 3. Make builds reproducible

- [x] Upgrade Android to the Gradle 9.9.2 Wrapper and AGP 9.5.3 built-in Kotlin; verify the official Gradle distribution checksum and keep strict dependency verification enabled.
- [x] Add Gradle dependency locks and SHA-256 verification metadata; independently verify newly added Android artifacts against Google Maven / Maven Central checksum sidecars.
- [x] Lock and patch Android build-tool dependencies rather than excluding them from scanning: Guava `33.7.2-jre` and Bouncy Castle `1.85` in `androidLintTool` (plus the Kotlin build-tools Bouncy Castle configuration).
- [x] Add NuGet lock files for the Windows application and tests.
- [x] Update Docker build stages to Go 1.26.11 and Alpine 3.23; pin Go, Node, Alpine, Caddy and coturn base/runtime images to verified multi-platform OCI index digests and track them with Dependabot.
- [x] Reduce Docker build context and exclude local secrets and unrelated client products.

### 4. Add continuous integration

- [x] Go formatting, vet, race-enabled tests and coverage.
- [x] Next.js typecheck, unit tests, dependency audit and static build.
- [x] Server E2E against the web artifact built in the same workflow run.
- [x] Flutter analyze, tests, Web build and Windows x64 release build.
- [x] Android lint, 15 real JVM unit tests, strict Debug build and Release assembly pass locally; signed Release was previously verified with a temporary test keystore on the earlier toolchain and must be revalidated against AGP 9.5.3 before a production release.
- [x] Windows URL-policy tests and self-contained x64 publish.
- [x] Compose validation, both Docker image builds/scans and production-container runtime smoke (`/healthz` plus static Web entrypoint).
- [x] Production Compose now consumes a GHCR image reference rather than building from source on the VPS; release images are multi-platform (`linux/amd64`, `linux/arm64`) and server healthcheck checks the DB-backed `/healthz` endpoint.
- [x] Add a restricted SSH forced-command deployment script with ephemeral GHCR token input, offline data-volume backup, health validation and previous-digest rollback.
- [x] Add fake-Docker regression tests for successful rollout, backup retention, unhealthy image rollback, bootstrap guard, invalid SSH command, mutable digest/tag and duplicate image.env rejection, running-image/image.env mismatch, stopped-container discovery, unsupported architecture, volume inventory errors/mismatches and temporary credential cleanup; run digest-pinned ShellCheck and Bash syntax checks.
- [x] Add a required QEMU/Buildx multi-platform OCI build to CI; recursively parse nested OCI indexes, validate descriptor digests and require both `linux/amd64` and `linux/arm64` before merge. The actual local multi-platform OCI artifact passed the same parser. Release workflow scans both platforms independently.
- [x] Add release workflow to build/publish the GHCR image only after CI/Security and scan it by immutable digest; production rollout remains opt-in and disabled by default.
- [x] Aggregate all mandatory jobs into `CI / quality-gate`.

### 5. Add security automation

- [x] Gitleaks scans current source and Git history against a redacted, reviewed baseline.
- [x] `govulncheck` checks reachable Go vulnerabilities.
- [x] `npm audit` checks the Web dependency tree.
- [x] Digest-pinned Trivy 0.76.2 checks dependencies including development/build dependencies, configuration and generated SBOM.
- [x] CodeQL analyzes Go, Java/Kotlin, JavaScript/TypeScript and C#; SARIF is retained as an artifact without requiring GitHub Advanced Security. A tested SARIF gate blocks High/Critical security findings (`security-severity >= 7.0`).
- [x] Zizmor blocks medium-or-higher, high-confidence workflow findings; actionlint is a blocking syntax/expression check.
- [x] Dependabot checks GitHub Actions, Go, npm, Pub, Gradle, NuGet and Docker directories (`/`, `/server`) plus Docker Compose (`/deploy`) weekly, with a seven-day version-update cooldown that does not delay security updates.
- [x] Post-push Dependabot review found four open PostCSS alerts on `main` (8.4.31: two High, two Moderate). The feature branch resolves the vulnerable ranges with PostCSS 8.5.23 / 8.5.33; `npm audit --audit-level=moderate` passes with zero vulnerabilities. GitHub alerts remain attached to `main` until merge.
- [x] Aggregate mandatory checks into `Security / security-gate`.
- [x] Keep workflow tokens read-only by default; grant release publication write/attestation permissions only to the final publish job.

### 6. Make release publication safe and traceable

- [x] Add one canonical root `VERSION`, deterministic Android/Flutter build-number mapping, Web/Flutter/.NET metadata synchronization and a fail-closed CI consistency gate.
- [x] Require release tags to match `VERSION`; publish the complete Flutter Windows package alongside the existing WebView2 wrapper and Android client.
- [x] Make the versioned GitHub Release wait for the multi-platform OCI image scan as well as all client builds.

- [x] Remove automatic publication of Android Debug APKs and Windows builds from ordinary `main` pushes.
- [x] Require CI and Security reusable workflows before release builds.
- [x] Require stable `vMAJOR.MINOR.PATCH` tags pointing to commits already merged into `main`.
- [x] Build a signed Android Release APK from an environment-provided keystore.
- [x] Build the Windows x64 self-contained executable.
- [x] Generate checksums and a CycloneDX SBOM.
- [x] Generate public-repository artifact provenance attestations.
- [x] Update `android-latest` and `windows-latest` aliases only after a successful versioned release.

### 7. Document and validate

- [x] Document local commands, required GitHub settings, secrets and release procedure.
- [x] Add a detailed dated changelog and append the project journal.
- [x] Run complete GitHub-hosted CI and Security workflows for feature/ci-cd-first-run-fixes; all 10 CI jobs and all 9 Security jobs passed on commit 297981f. A later PR-specific attempt is recorded below and did not reach a runner.
- [x] Owner explicitly authorized merging the current root `AGENTS.md` engineering policy together with this feature branch. The expanded file preserves the original architecture map and verification commands and adds concrete E2E, security, deployment, Git and Definition-of-Done rules.
- [ ] Configure server-side branch protection for `main` and verify it through GitHub Settings/API. The repository is now public, so GitHub Free supports branch protection; the currently connected `Forexpuk` account has `Write`, not `Admin`, and cannot access repository options. No active protection rule has yet been verified.
- [ ] Enable repository Actions policy `Require actions to be pinned to a full-length commit SHA`. Current workflows already use full SHAs, but the repository setting currently reports `sha_pinning_required=false` and was not changed.
- [ ] Add Android signing secrets to the `android-signing` GitHub Environment after a repository administrator confirms Environment settings; keep all signing material environment-scoped.
- [ ] Revoke/rotate the historical Giphy API key at Giphy.
- [ ] Confirm Google Cloud restrictions on the Firebase Android client API key.
- [ ] Migrate the legacy FCM registration-token contract (`getToken` / `onNewToken`) to Firebase Installation IDs (`register` / `onRegistered`) across Android, the WebView bridge, `/api/push/register`, the database and the server FCM sender. The current backend still stores `fcm_token` and sends the FCM HTTP v1 `token` target, so a client-only switch would break push delivery.
- [ ] Add Windows Authenticode signing credentials if signed Windows releases are required.
- [ ] Configure the `production` GitHub Environment and its SSH deployment secrets; enable automatic deployment only after a repository administrator has verified `main` protection and the production host migration prerequisites are complete.
- [ ] Provision the production deployment account, restricted SSH key, GHCR package access and initial deployment directory. The server hostname, current Compose project/volume names and filesystem path have not yet been supplied or verified. The release image supports amd64 and arm64; confirm the host is one of those architectures before the first migration.
- [ ] Perform the one-time migration from the existing build-based Compose deployment to a digest-pinned GHCR image, preserving the current data volume and testing login, messages, uploads, calls, push and TURN before enabling automation.

## Acceptance criteria

1. A pull request cannot pass `CI / quality-gate` if any supported component fails to format, analyze, test, build or pass its high/critical container scan.
2. A pull request cannot pass `Security / security-gate` if a new secret, reachable Go vulnerability, high/critical dependency/configuration issue, or workflow validation failure is found.
3. E2E tests consume the current Web build artifact rather than stale checked-in static output.
4. A versioned release cannot publish unless CI and Security pass, the tag is on `main`, and Android signing material is available.
5. Release binaries, checksums and SBOM are tied to one immutable version tag; rolling aliases are moved to the same commit only after publication succeeds.
6. The GHCR image is published only after CI/Security and is deployed by immutable digest only when the production environment is enabled; failed health checks restore the previous image reference and preserve a data backup.
7. The application release only updates the HyperCord server image. Caddy/coturn are infrastructure updates and require reviewed, separate deployment; they are not silently restarted during application releases.

## External constraints

Repository branch protection, GitHub Environments, organization-level Actions policies and secret values are configured outside repository files. The repository visibility was changed to public on 2026-11-29; GitHub Free therefore supports public-repository branch protection and Environments. The connected browser/PAT identity `Forexpuk` has only `Write` permission, and the repository Settings page explicitly denies access to repository options. A repository administrator must inspect and configure the `main` rule, Actions SHA-pinning policy and Environments. Until that is verified, treat `main` as unprotected. Do not infer protection from green CI runs or local hooks.

## Local verification results — 2026-11-27

### Passed

- Go: `gofmt`, `go vet ./...`, race-enabled unit tests and server E2E passed. Statement coverage for `cmd/...` + `internal/...` was **14.1%**; no minimum coverage threshold is currently enforced.
- Web: `npm ci`, `npm audit --audit-level=high` (**0 vulnerabilities**), TypeScript typecheck, Vitest (**9/9**) and Next.js static production build passed.
- Android: fresh Gradle dependency cache with `--dependency-verification=strict`, clean Debug build, lint and JVM tests (**10/10**) passed. Release APK also built with a temporary test keystore; `apksigner` verified APK Signature Scheme v2. The temporary keystore was removed. Remaining compiler warnings concern deprecated Firebase token APIs and Kotlin `jvmTarget` DSL.
- Windows: locked NuGet restore, URL policy tests (**32/32**) and self-contained `win-x64` publish passed.
- Docker: both production and standalone server images built; Compose interpolation passed; production image healthcheck became `healthy`; `/healthz` returned `ok=true`; static Web entrypoint served successfully. Trivy found **0 High/Critical** vulnerabilities in either image.
- Security: Gitleaks scanned the working tree and **21 Git commits** with no leaks; `govulncheck` found no reachable Go vulnerabilities; Trivy source/development-dependency/config scan found **0 High/Critical vulnerabilities and 0 misconfigurations**; Zizmor reported no findings at the configured threshold; actionlint and digest-pinned ShellCheck passed; SARIF gate tests passed (**6/6**).
- Deployment: Bash syntax and fake-Docker regression suite passed, including immutable digest enforcement, pinned backup image, volume inventory fail-closed behavior, backup retention, rollback, unsupported architecture, and ephemeral credential cleanup.

### Not yet verified / external blockers

- Flutter 3.50.1: `pub get --enforce-lockfile`, `analyze --no-fatal-infos`, unit tests (1/1) and release Web build passed locally. Analyzer reported 11 informational deprecation notices, none fatal under the workflow policy. The Flutter Windows desktop build was not run on Linux; the required `windows-latest` CI job must verify it.
- The actual local QEMU/Buildx OCI build completed for both amd64 and arm64, and the GitHub-hosted multi-platform CI job passed on run 46033597085. The release-time amd64/arm64 Trivy scans have not run because no versioned release has been triggered. ARM64 runtime execution on this x86_64 Docker host was not independently verified; the production host architecture remains unknown.
- The first GitHub-hosted CI/Security runs executed on main commit f1040332 and exposed two root causes across three failed jobs: the Gradle action was referenced at the repository root instead of its setup-gradle / wrapper-validation subpaths (Android CI and CodeQL Java/Kotlin failed before build); ShellCheck flagged an unused attempt variable in the container smoke test (Security workflow audit failed). The other CI components passed, including the actual multi-platform QEMU/Buildx job; Go, Web, Flutter, Windows, server/Web E2E and Docker jobs completed successfully. The corresponding follow-up fixes are isolated in feature/ci-cd-first-run-fixes and were validated by successful feature-branch push workflows 46043982638 (CI) and 46043982566 (Security).
- The subsequent main runs on fd0cce45 completed with the same known pre-fix defects: CI 46033734478 failed Android setup because gradle/actions was referenced at the repository root; Security 46033734534 failed actionlint on ShellCheck SC2034 and CodeQL Java/Kotlin on the same invalid Gradle action path. Other jobs in those runs passed. The feature branch corrected both causes and later passed all CI/Security jobs.
- No production host was contacted or changed. Hostname, deployment account, existing Compose project/volume names, host key and data path are still unknown. The initial build-based Compose migration remains a manual, backup-verified prerequisite.
- Historical note (2026-11-27/28): `main` branch protection and private GitHub Environments were blocked while the repository was private on the then-current plan. This state was superseded when the repository became public on 2026-11-29; current configuration still requires repository Admin access.
- Repository `sha_pinning_required` remains `false`; all workflow Actions in the repository are SHA-pinned, but the repository-wide enforcement setting was not changed.
- Root AGENTS.md was merged into main with the owner-approved CI/CD implementation; the current follow-up only adds the reusable OCI verifier to its project map.


## First live GitHub Actions run — corrective work (2026-11-27)

The first real GitHub-hosted runs were inspected at job and step level. Two distinct root causes across three failed jobs were confirmed and corrected on feature/ci-cd-first-run-fixes:

1. Client / Android and CodeQL / java-kotlin failed in the Gradle setup step before Gradle itself ran. gradle/actions at the repository root is not a valid action path. Both workflows now call the separate gradle/actions/wrapper-validation and gradle/actions/setup-gradle sub-actions, pinned to the same verified commit. The correction was applied consistently to CI, Security, Nightly and Release.
2. GitHub Actions / Static audit failed because ShellCheck reported SC2034 for the unused attempt loop variable in the Docker healthcheck smoke test. The counter is now used in the timeout diagnostic. A local audit extracted all 69 Bash/POSIX run blocks from the workflows and ran them through the same digest-pinned ShellCheck image; all passed.
3. Separately, the existing recursive multi-platform verifier was extracted into a reusable scripts/verify_oci_platforms.py utility rather than remaining a long inline block. It recursively follows nested OCI indexes, validates SHA-256 descriptor blobs, ignores BuildKit unknown/unknown attestation descriptors and enforces the required architecture set. Ten OCI verifier unit tests cover nested indexes, malformed JSON structures, missing platforms/blobs, digest mismatch, missing root index, empty requirements and oversized index input. The previously built real OCI archive passed both linux/amd64 and linux/arm64 checks.

Local verification after these fixes: actionlint passed; all 69 extracted workflow shell scripts passed ShellCheck; the combined Python test suite passed 16/16; both saved real Buildx OCI archives passed the hardened verifier for linux/amd64 and linux/arm64. The first GitHub run's other jobs passed: Go, Web, Flutter, Windows desktop, Flutter Windows, server/Web E2E, single-platform container build/scan and the actual QEMU multi-platform build. CodeQL Go, C#, JavaScript/TypeScript, Gitleaks and dependency/SBOM jobs passed. The Android build and Java/Kotlin CodeQL analysis had not started because of the invalid action path.

The first main CI run (46033597085, commit f1040332) failed on the now-corrected Gradle action-path issue. The subsequent main runs (46033734478 / 46033734534, commit fd0cce45) also completed with the same pre-fix defects: CI Android setup failed on the invalid Gradle action path; Security static audit failed ShellCheck SC2034 and CodeQL Java/Kotlin failed on that Gradle action path. Other jobs in those runs passed. The follow-up feature-branch runs completed successfully: CI 46043982638 and Security 46043982566, both on commit 297981f.


### Dependabot /deploy correction

The first scheduled Dependabot run for /deploy failed with dependency_file_not_found: the Docker ecosystem looked for /deploy/Dockerfile and did not recognize the Compose manifest. The entry now uses the documented docker-compose ecosystem; / and /server remain docker because they contain Dockerfiles. This is a configuration correction, not a missing Dockerfile.


### PR #28 opened; GitHub Actions blocked by account billing

The repository owner opened PR [#28](https://github.com/Pohek-LTD/HyperCord/pull/28) manually. It targets `main` from `feature/ci-cd-first-run-fixes`; the current pushed PR head is `e2cf030` (10 commits). The earlier feature-branch push workflows on `297981f` passed: CI run `46043982638` (10/10 jobs) and Security run `46043982566` (9/9 jobs). However, the final PR head also includes the later OCI verifier hardening in `a775d92`; hosted validation of that exact head remains outstanding.

The GitHub UI exposed the exact reason for the subsequent failed runs. All four runs below failed before starting their jobs:

| Event | Workflow | Run ID | Jobs blocked |
|---|---|---:|---:|
| `push` | CI | `46053001221` | 9 |
| `push` | Security | `46053001224` | 8 |
| `pull_request` | CI | `46053008263` | 9 |
| `pull_request` | Security | `46053008245` | 8 |

Every job annotation states: `The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings.` The runs lasted approximately 6–7 seconds and produced no job steps or runner assignment. Earlier API inspection showed `runner_id=0`, an empty runner name and `BlobNotFound` when requesting logs. The UI annotation confirms an account/organization Actions billing or spending-limit block; GitHub's generic message does not distinguish a failed payment from an exhausted spending cap. The same condition affects both `push` and `pull_request`, so it is not a source-code or event-specific workflow defect. No tests ran in these four runs.

Do not change source or CI configuration to mask this infrastructure failure, and do not retry while the billing condition remains unresolved. The repository owner must inspect the applicable GitHub **Billing & plans** settings and resolve the failed payment or increase the Actions spending limit. After that, rerun the failed jobs for PR CI `46053008263` and PR Security `46053008245`; confirm that jobs receive runners, execute steps and both `CI / quality-gate` and `Security / security-gate` pass. The push-triggered runs are also blocked, but the PR-triggered runs are the required merge evidence. Do not merge until the PR workflows execute successfully.

The local checkout contains unpushed documentation-only follow-up work; it is not part of PR #28. The PR's latest pushed head remains `e2cf030` until that work is pushed.

### Local revalidation after OCI verifier hardening — 2026-11-27

- Python security/OCI regression suite: **16/16 passed**.
- `bash -n deploy/remote-deploy.sh deploy/tests/remote-deploy.test.sh`: passed.
- `bash deploy/tests/remote-deploy.test.sh`: passed, including successful rollout, offline backup, unhealthy-image rollback, image-reference mismatch, first-migration guard, volume mismatch, pinned backup image and forced-command rejection.
- Digest-pinned ShellCheck container: passed for both deployment scripts.
- `actionlint -color=false .github/workflows/*.yml` (`v1.7.12`): passed.
- Root and production Docker Compose `config --quiet`: passed using temporary copies of `.env.example` and `deploy/image.env.example`; temporary files were removed.
- `git diff --check`: passed.
- These checks cover the local code state including `a775d92`; they do not replace hosted validation of PR head `e2cf030`, which remains blocked by GitHub Actions billing. Flutter and Windows runner-only builds were not repeated locally.

### Deployment lock regression correction

The first feature-branch CI run (46041448988) passed Go, Web, Android, Flutter, Windows desktop, Flutter Windows and server/Web integration. The container job exposed a flaky lock-contention test: the background `flock -c sleep` holder was not observed inside the fixed 5-second polling window on the GitHub runner. Replaced it with a dedicated background subshell that owns the lock FD, publishes a ready marker, and waits on a FIFO release signal. The test now waits for confirmed lock ownership, asserts a second acquisition fails, invokes the deployment command while the lock is held, then releases and reaps the holder. Local deployment regression passed 10 consecutive runs. The correction was confirmed by GitHub CI run 46043982638: the deployment regression, container build/scan job and complete CI quality gate passed.

### Successful feature-branch GitHub validation (2026-11-27)

- CI run 46043982638, commit 297981f0122905b380f970e64690854b37f0e9c4: success, 10/10 jobs. Server/Go, Web/Next.js, server+Web integration, Flutter Linux, Flutter Windows x64, Android Debug, Windows Desktop, production Docker build+scan, multi-platform OCI build and final CI quality gate all passed.
- Security run 46043982566, same commit: success, 9/9 jobs. Gitleaks, workflow static audit, dependency/vulnerability/SBOM, CodeQL C#, Go, Java/Kotlin, JavaScript/TypeScript, High/Critical SARIF gate and final Security gate all passed.
- The multi-platform OCI build completed successfully; the OCI verifier confirmed both linux/amd64 and linux/arm64. Build step duration was approximately 11m34s on this GitHub-hosted run.
- The deployment regression test passed on GitHub after replacing the timing-sensitive background flock test with a lock-owning subshell, explicit ready marker and FIFO release. The full local deployment regression suite also passed 10 consecutive runs.
- The feature-branch push workflows passed on commit 297981f. PR #28 is now open. Its PR-specific CI/Security runs failed before runner assignment (zero steps and no logs). The organization Billing → Budgets page confirms the Actions budget is `$0.00 / $0.00` and `Usage blocked`; the billing overview shows the included usage discount still covers current usage. The zero-dollar budget is the confirmed runner-dispatch blocker. No merge to `main` and no production deployment have been performed.


## Versioned release path follow-up — 2026-11-27

- The previous repository had no stable `vMAJOR.MINOR.PATCH` tag. Existing `android-latest` and `windows-latest` are rolling releases only. Component metadata was inconsistent: Flutter `0.1.0+1`, Web `0.2.0`, Android `1.1.0`/code 2 and .NET `1.0.0`.
- Added root `VERSION=1.1.0` as the canonical source. Flutter/Web metadata is synchronized; Android derives `versionName` and an increasing version code from SemVer; .NET reads the root version through `Directory.Build.props`; both Dockerfiles carry OCI version/revision labels. `scripts/version.py` validates, advances and checks release tags.
- CI now has a dedicated version-consistency job included in `CI / quality-gate`. Release validation rejects tags that differ from `vVERSION`.
- The release workflow now packages the actual Flutter Windows build as `HyperCord-Flutter-win-x64.zip`, while preserving the existing WebView2 EXE and rolling alias. It adds a dedicated `flutter-windows-latest` alias. The versioned GitHub Release waits for the amd64/arm64 GHCR image scan and all client builds.
- These workflow changes have not yet run on GitHub because the repository's latest Actions jobs were blocked before runner startup by the account/organization Billing & plans error. No stable release tag was created and no production deployment was attempted. Android release still requires the owner-controlled signing keystore/secrets.


### GitHub Actions billing blocker confirmed — 2026-11-27

- Inspected `Pohek-LTD` organization Billing → Budgets. The organization-level **Actions** budget is `$0.00 / $0.00`, marked **100% — Usage blocked**. This directly explains why push and pull-request workflows were rejected before any runner/job steps.
- Billing Overview shows GitHub Free, `$12.00` included usage consumed and `$0.00` billable after `$12.16` of discounts. This does not override the explicit zero-dollar Actions budget. The generic job annotation also mentions failed payments, but the UI evidence available here confirms the zero budget as a sufficient blocker; no payment method or budget was changed.
- Owner action: choose and set a non-zero monthly Actions budget, then rerun the failed jobs in PR CI `46053008263` and PR Security `46053008245`. Do not rerun before the budget is changed.
- Historical snapshot (2026-11-27): the repository was private, and its then-current GitHub Free configuration did not enforce branch protection or private-repository Environment protections. This is superseded by the public visibility change recorded on 2026-11-29; current branch protection still needs verification by a repository administrator.


### Local release/versioning verification — 2026-11-27

- Version checker: canonical `1.1.0`, Flutter build metadata `1.1.0+1001000`, Android version code `1001000`, .NET assembly version `1.1.0.0`; exact `v1.1.0` tag validation passed. Eight dedicated version tests passed.
- Full Python suite: **24/24**. Web offline locked install (114 packages), typecheck, **9/9** Vitest tests and static Next.js production build passed.
- Go 1.26.11 `go vet`, race-enabled unit tests and race-enabled server E2E passed. .NET 10.0.115 URL policy tests passed **32/32**; cross-publish of the self-contained Windows x64 WebView2 wrapper succeeded.
- Deployment rollback tests, digest-pinned ShellCheck, actionlint, Dockerfile `buildx --check`, root/production Compose configuration and `git diff --check` passed.
- Not locally verified: Android Gradle/Release build (Android SDK absent), Flutter builds (Flutter SDK absent), hosted Windows Flutter package job and hosted security/CI workflows (GitHub Actions budget is zero). No version tag, GitHub Release, merge or production deployment occurred.


## 2026-11-28 integration follow-up

- `feature/ci-cd-first-run-fixes` was revalidated locally at `94f3e5a`: Python 24/24; Go 1.26.11 vet and race tests; Web offline install, typecheck, 9/9 tests, static build and npm audit (0 vulnerabilities); Flutter locked restore, analyzer under the workflow's `--no-fatal-infos` policy, tests and Web release build; Windows URL policy 32/32 and win-x64 cross-publish; ShellCheck, Bash syntax, actionlint, Gitleaks tree/history baseline, govulncheck, Trivy source scan, Docker Compose config, both Docker builds, container `/healthz` and static entrypoint smoke test, and both image vulnerability scans.
- Android Gradle verification was not repeated: this Linux host has only Android platform-tools (`adb`), with no SDK platform or build-tools installed. Flutter Windows runtime was not run on Linux. Those platform-specific jobs previously passed on the earlier validated feature head; no claim is made that hosted CI reran for `94f3e5a`.
- The 3 local follow-up commits were pushed to the existing GitHub feature branch. GitHub Actions remain blocked by the organization's `$0.00` Actions budget; no runner was started and no budget/payment setting was changed.
- The CI/CD follow-up was fast-forwarded into local `main` on 2026-11-28. The separate security P0 branch was then merged as a second integration batch. Remote `main` publication is tracked separately from local merge validation.

## 2026-11-28 authentication abuse protection integration

- `feature/auth-abuse-protection` (`b34409c`) was validated on the Linux host and fast-forwarded into `main`; `origin/main` now points to the same commit.
- Added bounded per-IP/action authentication request limits, account-aware failure tracking without permanent account lockout, and step-up Cloudflare Turnstile with server-side Siteverify, hostname/action validation, and IP/account/device/action-bound single-use grants.
- Web and Flutter native clients can complete the step-up flow through the static CAPTCHA page; the Docker image was rebuilt without cache, started locally, and `/healthz` plus `/captcha` were verified. Trivy found 0 CRITICAL/HIGH findings in the resulting image.
- CAPTCHA activation is intentionally pending owner configuration of the free Turnstile widget: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, and `TURNSTILE_HOSTNAMES`. Without keys, rate limits stay active but step-up CAPTCHA is disabled. No production environment or server was changed.
- OAuth/OIDC login was not added. The current password/TOTP/device-key model remains primary; optional OIDC account linking is deferred until there is a concrete product requirement. The decision and future security requirements are recorded in `docs/AUTH_ABUSE_PROTECTION.md`.


## 2026-11-28 — free-plan enforcement boundary

- `actionlint` passes for the current workflow set. The corrected Gradle action paths are present in the current branch.
- Local validation is available without paid runners: Web, Flutter Web, Go race tests/vet, .NET Windows cross-publish/tests, npm audit, Gitleaks and actionlint all ran locally.
- Historical snapshot (2026-11-28): GitHub settings confirmed no classic branch-protection rules and no enforceable rulesets while this organization repository was private on the then-current plan. The repository became public on 2026-11-29; the current protection state is unverified because the connected account lacks Admin access. The tracked `.githooks/pre-push` remains only a best-effort local guard.
- Recent Dependabot PRs remain red or lack runner logs. Do not merge them based only on a green local subset; validate each update independently. No paid plan or self-hosted runner was enabled.


## 2026-11-28 current architecture follow-up

The Flutter client and native Flutter E2E harness were intentionally removed from main by commit 4b52bf8. Prior Flutter test results are historical; current CI must gate the maintained Web, Android WebView, .NET/WebView2, Go server and production container paths. The root Dockerfile and deploy/docker-compose.yml are the canonical image/deployment definitions. This follow-up removes stale CI/release/versioning/Dependabot references without restoring the retired application.

## 2026-11-28 CI/CD alignment publication status

- Based on `origin/main` `44448086fa6b6c294c375f8bc874a7dc4b19ff57`, published branch `fix/remove-stale-flutter-ci-20261128` to GitHub. Published HEAD: `2788439653d5adcfba5eaef5a403fee1730fc5e7`; local and remote refs were fetched and compared equal. The branch is four commits ahead of main and zero behind at publication time. No force-push or direct main update was performed.
- The branch removes CI/nightly/release jobs and Dependabot entries for the retired Flutter client and duplicate server image, fixes canonical version checking/advancement for the maintained architecture, hardens the production server container and adds runtime assertions to the CI smoke test. AGENTS.md, README, CI/CD guidance and changelog now describe the maintained Web, Android and .NET clients.
- Branch-specific verification: `actionlint` and YAML parsing pass; Python script suite 26/26; canonical version metadata check passes; Dependabot config parses; .NET Windows security tests 32/32 and self-contained win-x64 cross-publish pass; production Docker build and Compose config pass; runtime smoke passes as UID 10001 with read-only root, all capabilities dropped, no-new-privileges and 128 MiB noexec/nosuid `/tmp`; deployment rollback tests and pinned ShellCheck pass; pinned Trivy reports zero CRITICAL/HIGH findings; current-source Gitleaks reports zero leaks.
- Exact base-main application verification: Go race suite (10 packages), vet, module verification, govulncheck (0 findings), Web npm audit (0), Vitest 77/77, media-worker Node tests 14/14, TypeScript, production build, Firefox P2P/media/server-file E2E all pass. Firefox media capture was 1280x720@30 and receive 960x540; server file E2E transferred 8,388,645 bytes across three authenticated chunks. Lossless WebRTC audio and 4K120–240 remain unimplemented/unverified.
- Android Gradle lint/unit/APK build remains locally blocked because the host has only `/usr/lib/android-sdk/platform-tools`, no Android SDK platform/build-tools and no `ANDROID_HOME`/`ANDROID_SDK_ROOT`. This is not marked passed; the hosted Android job remains required.
- GitHub returned the PR creation URL `https://github.com/Pohek-LTD/HyperCord/pull/new/fix/remove-stale-flutter-ci-20261128`. No PR was created in this session because `gh auth status` is unauthenticated. Hosted CI/Security results for this new head have not been verified and must not be treated as passing. Create the PR, wait for actual required checks, and do not merge around missing/failed checks.

## 2026-11-28 — live first-run CI failures and correction

**Baseline:** `fa65760d7bfa6dc03a37d9e3f3a7bd5aed5b3571` (`origin/main`).
**Working branch:** `fix/ci-pipeline-failures-20261128` (rebased onto latest `origin/main`; implementation commit `d4fb8ce20c1d6a1cd9a34139314a738bcd59ac33`; subsequent commits record post-rebase verification and publication status).
**Backup:** `/home/deadbabe/Dev/backups/HyperCord/ci-pipeline-fix-20261128/` (`hypercord-all-refs.bundle` and `hypercord-fa65760-source.tar.gz`; hashes recorded in `SHA256SUMS`).

### Confirmed failures

- Main CI run `46185795452` failed Android because `android/gradlew` was stored as Git mode `100644` and could not execute (`Permission denied`, exit 126).
- The same main CI run failed the deployment regression because `deploy/remote-deploy.sh` was also stored as `100644`; the test invokes it directly.
- The two executable-mode defects explain the repeated baseline Android/container failures across Dependabot PRs #1–#11. PRs #4–#6 also fail Web and multi-platform builds because Noble v2 changed its subpath exports; PRs #9–#11 additionally fail the Java/Kotlin CodeQL job, whose exact update-specific cause is not yet confirmed.
- Noble v2 update PRs #4–#6 exposed actual package export changes: Noble v2 requires `.js` subpath imports (`ed25519.js`, `hkdf.js`, `sha2.js`, `chacha.js`). The old import paths break typecheck and the production Docker build.
- Gradle Dependabot PRs #9–#11 have Android and Java/Kotlin CodeQL failures; #9 also had its multi-platform build cancelled, while #10 and #11 passed that job. The available run summaries do not establish whether the CodeQL failures are caused by the proposed Gradle changes or the base wrapper-mode defect. Do not disable strict dependency verification or add unreviewed hashes; re-run these PRs after the base fixes and investigate any remaining CodeQL/Gradle failure from its actual log.

### Changes in this branch

- [x] Set `android/gradlew` and `deploy/remote-deploy.sh` to Git mode `100755`.
- [x] Add `scripts/tests/test_repository_file_modes.py` and execute it as a required CI job step.
- [x] Upgrade the three Noble packages to 2.4.0 and migrate all affected imports to explicit `.js` exports.
- [x] Preserve the existing cryptographic protocol and verify the known cross-client XChaCha20-Poly1305 and HKDF-SHA-256 vectors through the existing tests.
- [x] Restrict `/home/deadbabe/hypercord_githubtoken.txt` to owner-only mode `0600`; the token value is not included in repository files or logs.
- [x] Run local repository checks where supported: Python 32/32; actionlint; digest-pinned ShellCheck; Bash syntax and deployment success/rollback regression; Compose validation; Web typecheck, Vitest 83/83, media security tests 14/14, npm audit (0), production build and Firefox P2P/media/server-file E2E; Go vet, race tests across all Go packages, module verification and govulncheck (0 findings); .NET locked restore, URL policy tests 32/32 and self-contained win-x64 publish; production Docker build including both server/MCP binaries and restricted runtime smoke; Trivy image scan (0 Critical/High), Trivy source/dependency/misconfiguration scan (0 Critical/High and 0 misconfigurations); Gitleaks tree/history (0 findings, 22 commits); Zizmor 1.33.1 (no findings).
- [x] Install an isolated Android SDK under `/tmp/hypercord-android-sdk` after verifying the official command-line tools archive checksum. With JDK 17 and strict dependency verification, `:app:lintDebug`, `:app:testDebugUnitTest` and `:app:assembleDebug` all passed; produced `android/app/build/outputs/apk/debug/app-debug.apk` (4,870,972 bytes). The host's direct Maven Central endpoint returned HTTP 404 for valid artifacts, so an ephemeral Gradle init script used Google's Maven Central mirror for this local run; no project repository settings or verification metadata were changed.
- [x] Complete a multi-platform Buildx OCI export with provenance/SBOM after moving Node and Go builder stages to `$BUILDPLATFORM`; Go cross-compilation uses `TARGETOS`/`TARGETARCH`. The OCI verifier now validates both platform descriptors and the actual ELF architecture of `hypercord-server` and `hypercord-mcp`. The final code-commit archive at `/tmp/hypercord-ci-final.oci.tar` verified `linux/amd64` and `linux/arm64`, including both Go ELF machine IDs; SHA-256 `a007f3bce66c4a36999f2ee642d990a1c46c320de13484b5d9da645a921fe51f` (built from code commit `02cb26c4aff709c3d57ad70ff8acaec002ec0db9`). Warm-cache local multiarch build completed in about 37 seconds; the previous QEMU-based ARM64 Node build spent several minutes in Next.js compile/typecheck.
- Strict Android dependency verification remained enabled throughout. No Gradle checksums were added or verification rules weakened.
- Latest baseline GitHub evidence: CI run `46190081720` failed the Android and deployment-regression steps and the multi-platform build was cancelled at its 60-minute timeout. The subsequent run `46191092576` repeated the Android/deployment failures but completed the multi-platform job in about 7 minutes; Security run `46191092505` passed. The cross-build change in this branch removes the expensive ARM64 Node/Go emulation path.
- Dependabot PRs #1–#3 and #7–#8 currently fail Android and Container / Build and scan; PRs #4–#6 additionally fail Web and Multi-platform because the Noble v2 imports are not migrated. PRs #9–#11 fail Android, Container and Java/Kotlin CodeQL; #10/#11 multi-platform builds pass, while #9 was cancelled. Keep all these PRs open and unmerged until the base fixes are merged and their checks are rerun; the unrelated major upgrades still need independent compatibility review.
- [x] Publish `fix/ci-pipeline-failures-20261128` and verify the remote ref equals local HEAD `15c7e06b95361a20fa58bc8f18446b337318ce48`. Created PR [#12](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/12), based on `main`; no force-push or direct `main` update was performed.
- [x] Verify hosted CI run `46201963555` on that exact HEAD: Android lint/unit tests/debug APK, Windows locked restore/URL policy tests/win-x64 publish, Go, Web/Next.js, production container build/runtime smoke/Trivy, AMD64+ARM64 OCI build, server+built-Web protocol E2E, version consistency and CI quality gate all passed.
- [x] Verify hosted Security run `46201963519` on that exact HEAD: dependency vulnerability scan and SBOM, CodeQL C#/Go/Java-Kotlin/JavaScript-TypeScript, High/Critical SARIF gate, actionlint/zizmor audit, Gitleaks and Security quality gate all passed. No job failed.
- The new PAT was validated as `Forexpuk` with `repo, workflow` scopes and effective `push: true` on this repository. It is stored in `/home/deadbabe/hypercord_githubtoken.txt` with mode `0600`; the previous token was preserved in an owner-only backup.
- PR #12 was merged on 2026-11-28 at `33f12d9b22973f09c1bd5cbbd1ff2bb9071d9136`. Post-merge CI run `46202882008` and Security run `46202881982` both completed successfully on that exact `main` SHA. Branch protection remains unverified because the connected `Forexpuk` identity has no repository Admin access.
- [ ] Reassess Dependabot PRs after the executable-mode, Noble and multiarch fixes. Keep Gradle updates unmerged until Android and Java/Kotlin CodeQL checks pass on their exact heads and the proposed Gradle versions receive independent compatibility review.

PR #12 has been merged into `main`. No Dependabot PR was merged or closed by this remediation, and no production deployment was performed.


## 2026-11-29 — public repository and governance follow-up

- The GitHub repository API reports `visibility=public` and `private=false`. GitHub Free public-repository eligibility removes the previous private-repository plan restriction for branch protection and GitHub Environments. Earlier statements that the repository must remain private or that a Team upgrade is required are historical and superseded.
- The connected browser is authenticated as `Forexpuk`; the repository API reports `permission=write`, and the Settings → Options page says this identity cannot access repository options. It cannot configure branch protection, rulesets, repository Actions policies or Environments. A repository administrator must perform and verify those settings.
- The intended `main` protection policy is: require PRs; require `CI / quality-gate` and `Security / security-gate`; require the branch to be up to date; require conversation resolution; block force pushes and deletion; enforce for administrators; use one approval when an independent maintainer is available, otherwise zero approvals while retaining PR and required-check enforcement.
- Current tracked files were audited for the retired identifier. Five occurrences existed only as fake GitHub actor strings in `deploy/tests/remote-deploy.test.sh`; they are replaced with the neutral test actor `hypercord-test-actor`. No production command, API, deployment identity or runtime behavior changes. The initial Git commit still contains the old string in its historical file snapshot; removing that historical object would require rewriting public Git history and force-updating branches, which is intentionally not done as part of this cleanup.
- Backup: `/home/deadbabe/Dev/backups/HyperCord/public-governance-cleanup-20261129/hypercord-before-public-governance.bundle`; verified before edits.

## 2026-11-29 — Android AGP 9.5.3 and build-tool dependency remediation

- **Original migration PR:** [#14 — build(android): migrate to AGP 9.5 built-in Kotlin](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/14), merged at old head `e6bdd43f421b114aaefa2a2bc32aa591e98689fa` on 2026-11-29 08:49:31 UTC as `f539eaecfee88a00edf9f8e2ac4b91ad31c5919d`. Its dependency scan and Security gate were failing at merge time.
- **Security follow-up PR:** [#19 — fix(android): patch AGP lint toolchain vulnerabilities](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/19), merged as `efc54aa6628b666e349b0f0d17b9bbbd727a763d` after both quality gates passed.
- **Branch:** `fix/android-agp-9.5-trivy-remediation`.
- **Latest main incorporated before PR #19:** `f1be8bc04b01400a747f00ad36552399d3ba715a` (includes PR #17).
- **Post-merge verification:** CI run `46245304929` and Security run `46245305005` both passed on the exact PR #19 merge commit.
- **Backup:** `/home/deadbabe/Dev/backups/HyperCord/agp-9.5-trivy-followup-20261129/hypercord-before-followup-pr.bundle` (bundle verification and SHA-256 recorded in `SHA256SUMS`).

### Evidence and changes

- The original Actions run `46186212029` failed Android because the wrapper was not executable and failed the deployment test because `deploy/remote-deploy.sh` was not executable. Both Git modes were restored in PR #12 and are present on current `main`; the original run is historical and must not be treated as a current-main failure.
- The AGP 9.5.3 Dependabot update required the Gradle 9.9.2 wrapper and AGP built-in Kotlin. The separate `org.jetbrains.kotlin.android` plugin and legacy `kotlinOptions` block were removed; strict dependency verification and dependency locking remain enabled.
- PR #14 CI passed, including Android lint/tests/build and CodeQL Java/Kotlin. Its Security run failed only in Trivy: the `androidLintTool` lock contained Guava `33.4.0-jre` (CVE-2026-102554) and Bouncy Castle `1.80.2` (CVE-2026-8763 and CVE-2026-13506).
- Added narrow resolution rules to the `androidLintTool` configuration and refreshed its locks: Guava `33.7.2-jre`; Bouncy Castle `bcpkix-jdk18on`, `bcprov-jdk18on` and `bcutil-jdk18on` `1.85`. The existing Kotlin build-tool Bouncy Castle override remains. No scanner exclusion or dependency-verification bypass was added.
- Added verification metadata for the new artifacts. All 233 newly introduced SHA-256 verification records were independently checked against repository sidecars: 103 Google Maven SHA-256 sidecars, 38 Maven Central SHA-256 sidecars, and 92 Maven Central SHA-1 sidecars followed by SHA-256 rehashing.
- After PR #14 had already merged without the dependency fix, merged latest `origin/main` (including PR #17) into a separate follow-up branch. Resolved one `CHANGELOG.md` conflict by preserving both dated entries. PR #19 then passed CI and Security, was merged as `efc54aa`, and passed both post-merge workflows.

### Local verification after the changes

- Android: clean strict-dependency build passed for `:app:lintDebug`, `:app:testDebugUnitTest`, `:app:assembleDebug` and `:app:assembleRelease`; 15 JVM tests, 0 failures/errors/skips. Debug APK and unsigned Release APK were produced. No production signing secrets were used.
- Android lint completed successfully with 18 non-blocking findings. They include existing target-SDK/PiP recommendations, outdated library-lint metadata, newer available SDK/dependency versions, obsolete SDK checks, unused resources and KTX suggestions. These were not hidden or auto-upgraded as part of this dependency remediation.
- Pinned Trivy 0.76.2 source scan (`--include-dev-deps`, vulnerability and misconfiguration scanners) reported 0 High/Critical findings after the lockfile update.
- Python repository tests: 32/32. Go: `gofmt`, `go vet ./...`, and `go test -race ./...` passed across all packages, including server E2E. Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), TypeScript, Vitest 103/103, Node security tests 14/14 and production build passed. Server E2E passed against the built Web output.
- Local Gradle used an ephemeral init script to route Maven Central artifacts through Google's Maven Central mirror because this host's direct Maven Central endpoint did not return valid artifacts. No project repository configuration was changed.

### Close-out

- [x] PR #19 passed both required CI and Security quality gates and was merged as `efc54aa`.
- [x] Post-merge CI run `46245304929` and Security run `46245305005` passed on the exact merge SHA.
- Existing administrative tasks (branch protection, repository Actions policy settings, Environment/secrets and any public Git-history rewrite) remain explicitly deferred; no such settings or history were changed here.

## 2026-11-29 — AndroidX lockfile regression after AppCompat 1.8.0

- **Cause:** Dependabot PR #18 (`androidx.appcompat` 1.7.0 → 1.8.0) updated the dependency graph but dropped three AGP 9.5 runtime lock configurations for `org.jetbrains.kotlin:kotlin-stdlib-common:2.2.10`: `debugRuntimeClasspath`, `debugUnitTestRuntimeClasspath`, and `releaseRuntimeClasspath`. AGP 9.5's `processDebugNavigationResources` resolves this module from runtime variants although Gradle's dependency report emits it only as a constraint.
- **Observed failures:** main CI run `46245883825` failed `Client / Android`; Security run `46245883797` failed `CodeQL / java-kotlin`. Both failed with `LockOutOfDateException` for `kotlin-stdlib-common:2.2.10`. The Android failure was reproduced locally on unmodified main before the fix.
- **Strict verification issue:** the AppCompat 1.8.0 graph also introduced nine artifacts absent from `verification-metadata.xml`: AppCompat/AppCompat Resources 1.8.0 AARs and Gradle module metadata, Collection/Collection-JVM 1.4.2 module metadata, ProfileInstaller 1.4.0 AAR/module metadata, and JSpecify 1.0.0 module metadata. Gradle added 12 SHA-256 records across seven components; all 12 were independently verified against published sidecars (10 Google Maven SHA-256, 2 Maven Central SHA-256).
- **Fix:** restored the three runtime lock entries; added `scripts/tests/test_android_dependency_lock.py` to assert they remain present; wired it into the required CI metadata job (the Security workflow already discovers all `test_*.py` files). The regression test failed before the lock repair and passed after it. Strict dependency verification remains enabled.
- **Repository hygiene:** normalized the stored `android/gradlew.bat` blob to LF in Git while retaining CRLF in Windows worktrees as required by `.gitattributes` (`i/lf`, `w/crlf`). This removes a persistent Linux-only dirty-worktree artifact without changing Windows checkout bytes.
- **Local verification:** clean Gradle 9.9.2 / AGP 9.5.3 strict build passed `lintDebug`, `testDebugUnitTest`, `assembleDebug`, `assembleRelease`; 15 JVM tests passed. Python suite 33/33. Pinned Trivy source scan including dev dependencies reported 0 High/Critical. `actionlint` and `git diff --check` passed. Debug APK and unsigned Release APK were produced; no production signing material was used.
- **Backup:** `/home/deadbabe/Dev/backups/HyperCord/android-lock-regression-20261129/hypercord-before-android-lock-regression.bundle` (verified; SHA-256 in `SHA256SUMS`).
- **Follow-up PR:** [#21 — fix(android): restore runtime dependency locks after AppCompat 1.8.0](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/21), branch `fix/android-stdlib-runtime-lock`. Hosted CI and Security checks on this exact PR head are required before merge.
- Administrative repository settings remain deferred; no branch protection, Actions policy, Environment secret or Git-history changes were made.
