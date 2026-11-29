# CI/CD operations

## Workflows

| Workflow | Trigger | Purpose |
|---|---|---|
| `ci.yml` | Pull request, pushes to `main` and `feature/**`, merge queue, manual, reusable call | Canonical version consistency, Go, Web, Android, .NET Windows, server/Web E2E, Docker build/healthcheck/scan, QEMU multi-platform OCI build and aggregate quality gate |
| `security.yml` | Pull request, pushes to `main` and `feature/**`, merge queue, weekly schedule, manual, reusable call | Gitleaks, govulncheck, npm audit, Trivy, CodeQL, zizmor and actionlint |
| `nightly.yml` | Daily schedule or manual | Five-minute TOTP fuzz run; Go, Web, Android, and Windows regression |
| `release.yml` | Exact `v$(cat VERSION)` tag on `main` or manual dispatch from that tag | Signed Android APK, WebView2 Windows executable, checksums, SBOM, attestations, scanned GHCR image and optional production rollout |

The two required merge checks are:

- `CI / quality-gate`
- `Security / security-gate`

These are the explicit job names in the workflows; keep them unique and unchanged when configuring the ruleset.

## Canonical version and release artifacts

The root `VERSION` file is the only product-version source. The current prepared version is `1.1.0`; it is **not a published SemVer release**. The repository currently has only the historical `android-latest` and `windows-latest` rolling releases, not a stable `vMAJOR.MINOR.PATCH` release.

Validate all mirrored metadata before changing or releasing a version:

```bash
python3 scripts/version.py check
python3 -m unittest discover -s scripts/tests -p 'test_version.py' -v
```

Advance the version with `python3 scripts/version.py set 1.1.1` (use the next intended stable version). The command updates `VERSION` and the Web package/lockfile together. Android reads `VERSION` directly; its monotonically increasing `versionCode` uses `MAJOR*1,000,000 + MINOR*1,000 + PATCH` (each SemVer component is limited to 0–999). .NET assembly/file metadata and OCI image labels also read or receive the canonical version. Do not edit the mirrors independently.

A release tag must be exactly `v$(cat VERSION)`. The release validator rejects mismatched tags and commits not already contained in `main`. A successful versioned release publishes:

- `HyperCord-android.apk` — signed Android WebView + Push application.
- `HyperCord-win-x64.exe` — existing .NET/WebView2 desktop wrapper (kept under the existing `windows-latest` alias for compatibility; currently unsigned).
- SHA-256 checksums, CycloneDX SBOM and provenance attestations where GitHub supports them.
- A multi-platform GHCR image tagged by release and commit, with its immutable digest scanned for both `linux/amd64` and `linux/arm64`.


There are deliberately no workflow path filters. A required check must not remain pending merely because a changed path caused a workflow to be skipped.
Workflow tokens are read-only by default. The release publication job alone receives `actions: read`, `contents: write`, `attestations: write` and `id-token: write`; Android signing secrets belong in the `android-signing` Environment. The live repository is public, so GitHub Free supports public-repository branch protection and Environments. The current browser/PAT identity `Forexpuk` has repository `Write`, not `Admin`; GitHub Settings → Options reports that this identity cannot access repository options. Consequently branch protection, rulesets, Actions policy settings and Environment configuration must be inspected/configured by a repository administrator. Do not claim `main` is protected until an administrator verifies the active rule.
All current third-party GitHub Actions are pinned to full 40-character commit SHAs and are checked by actionlint. The repository-level `sha_pinning_required` setting is currently `false`; enable **Require actions to be pinned to a full-length commit SHA** under Settings → Actions → General so future workflow edits cannot silently introduce mutable action tags.

## Local verification commands

### Repository metadata

The executable modes of `android/gradlew` and `deploy/remote-deploy.sh` are part of the CI contract. Verify the Git index and checkout before running the component jobs:

```bash
python3 -m unittest discover -s scripts/tests -p 'test_repository_file_modes.py' -v
```

### Go server

```bash
cd server
gofmt -l .
go vet ./...
go test -race -coverprofile=coverage.out ./cmd/... ./internal/...
go test -race ./e2e
govulncheck ./...
```

The repository pins Go `1.26.11` through `go.mod`'s `toolchain` directive.

### Web client

```bash
cd web
npm ci
npm audit --audit-level=high
npm run typecheck
npm test
npm run build
```

The static export is written to `web/out`. The server E2E workflow replaces the checked-in copy with the export produced in that same CI run.

### Android client

```bash
cd android
./gradlew --dependency-verification=strict \
  :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --no-daemon
```

The Gradle 9.9.2 Wrapper and Android Gradle Plugin 9.5.3 are committed. AGP 9 provides built-in Kotlin, so the project does not apply a second `org.jetbrains.kotlin.android` plugin. Strict dependency verification remains enabled. The scanned, build-only `androidLintTool` configuration locks Guava at patched `33.7.2-jre` and Bouncy Castle (`bcprov`, `bcpkix`, `bcutil`) at `1.85`; these dependencies are part of the build supply chain even though they are not packaged into the APK. All 233 newly introduced SHA-256 verification records were independently checked against repository sidecars: 103 Google Maven SHA-256 sidecars, 38 Maven Central SHA-256 sidecars, and 92 Maven Central SHA-1 sidecars followed by SHA-256 rehashing (including `failureaccess:1.0.3`, for which SHA-256 sidecars are not published). Debug APKs are CI test artifacts only; they are not published as production releases. `kotlin-stdlib-common` also has manually maintained runtime lock entries: AGP 9.5 navigation resource processing resolves it from runtime variants even though Gradle's dependency report exposes it only as a constraint. `scripts/tests/test_android_dependency_lock.py` guards these entries and runs in the required CI metadata job; the Security workflow runs the complete Python test suite. AndroidX Dependabot updates must refresh both `gradle.lockfile` and `verification-metadata.xml`, without removing those runtime entries.

### Windows desktop wrapper

```powershell
dotnet restore windows/HyperCord.csproj -r win-x64 --locked-mode
dotnet restore windows/HyperCord.Tests/HyperCord.Tests.csproj --locked-mode
dotnet test windows/HyperCord.Tests/HyperCord.Tests.csproj --configuration Release --no-restore
dotnet publish windows/HyperCord.csproj --configuration Release --runtime win-x64 --self-contained true --no-restore -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
```

The desktop wrapper targets .NET 10 LTS. The test project compiles the same URL policy source as the application and can run cross-platform. Both Windows and Android WebView wrappers use exact-origin HTTPS allowlists; unsafe schemes and userinfo are rejected.

### Containers

```bash
cp .env.example .env
cp deploy/image.env.example deploy/image.env
docker compose --env-file .env --env-file deploy/image.env -p deploy --project-directory deploy -f deploy/docker-compose.yml config --quiet
rm -f .env deploy/image.env
docker run --rm -v "$PWD:/mnt:ro" \
  koalaman/shellcheck@sha256:2097951f02e735b613f4a34de20c40f937a6c8f18ecb170612c88c34517221fb \
  /mnt/deploy/remote-deploy.sh /mnt/deploy/tests/remote-deploy.test.sh
bash -n deploy/remote-deploy.sh deploy/tests/remote-deploy.test.sh
bash deploy/tests/remote-deploy.test.sh
docker build --pull -t hypercord:ci .
```

Do not use production secrets in local CI validation. The workflow uses `.env.example` and `deploy/image.env.example` only to validate Compose interpolation. The deployment rollback script is checked with digest-pinned ShellCheck, Bash syntax validation and fake-Docker success/rollback tests; the real server rollout is not run from CI. The production server runs as UID 10001 with a read-only root filesystem, all Linux capabilities dropped, no-new-privileges, and a bounded 128 MiB noexec/nosuid /tmp tmpfs for multipart upload spill files.
The multi-platform Dockerfile keeps the Node static-export and Go toolchain stages on `$BUILDPLATFORM`; Go binaries are cross-compiled using BuildKit's `TARGETOS` and `TARGETARCH`. This avoids running the CPU-heavy Node/Go build steps under ARM64 QEMU. The OCI verifier checks both manifest platforms and the ELF machine IDs of `hypercord-server` and `hypercord-mcp` in every required image, not just the index labels.

## GitHub repository settings

Configure branch protection for `main` now that the repository is public (GitHub Free supports branch protection for public repositories). Use a repository administrator account; the currently connected `Forexpuk` identity has only `Write` access and cannot open repository options. A classic branch-protection rule is sufficient:

1. Require pull requests before merging.
2. Require one approval and dismiss stale approvals if another maintainer is available. For a single-maintainer repository, use zero approvals but keep the PR requirement, required checks and admin enforcement.
3. Require `CI / quality-gate` and `Security / security-gate`.
4. Require branches to be up to date before merging.
5. Require conversation resolution.
6. Block force pushes and branch deletion.
7. Do not configure bypass actors; enforce the rules for administrators as well.

Configure a tag ruleset for `v*` that prevents updates and deletion. Keep `android-latest` and `windows-latest` outside that immutable pattern; the release workflow updates only those two rolling aliases with its scoped token.

Because the repository is public, GitHub Free supports GitHub Environments, environment secrets and deployment protection rules. Configure `release`, `android-signing` and `production`; restrict release to `v*` tags, require an authorized reviewer for signing/production where operationally appropriate, and keep secrets scoped to the specific Environment. Do not move signing or production secrets to repository-wide secrets.
Historical billing note (2026-11-27): the organization Actions budget was `$0.00 / $0.00` and blocked workflow startup at that time. Subsequent hosted CI and Security workflows have completed successfully on PR #12 and the merged `main` commit. The current Actions budget and billing configuration have not been re-inspected; do not assume the old blocker is still active.

## Android signing secrets

Add these Environment secrets to `android-signing`:

- `ANDROID_KEYSTORE_BASE64` — base64-encoded JKS/PKCS12 keystore.
- `ANDROID_KEYSTORE_PASSWORD` — keystore password.
- `ANDROID_KEY_ALIAS` — signing key alias.
- `ANDROID_KEY_PASSWORD` — signing key password.

Create and back up the keystore securely outside the repository. Example encoding on Linux:

```bash
base64 -w0 hypercord-release.jks
```

The workflow writes the keystore to the ephemeral runner's temporary directory, uses it only for the Release build, verifies the APK signature, and does not upload the keystore.

Until these secrets are configured, the Android release job fails with an explicit missing-secret error. This is intentional: an unsigned or debug-signed APK must not be published as a production release.

## Release procedure

1. Before the release PR is merged, advance the version with `python3 scripts/version.py set MAJOR.MINOR.PATCH` and update `CHANGELOG.md` with the matching release heading and user-visible notes. Run the version, application and security checks; do not tag an unmerged feature branch.
2. Merge the release commit into `main` only after the required CI and Security checks have actually executed and passed.
3. Create and push an annotated tag that is derived from the merged `VERSION` file:

   ```bash
   git switch main
   git pull --ff-only
   python3 scripts/version.py check
   VERSION="$(cat VERSION)"
   git tag -a "v$VERSION" -m "HyperCord $VERSION"
   git push origin "v$VERSION"
   ```

4. `release.yml` rejects any tag other than the exact `vVERSION` value and rejects commits that are not already contained in `main`.
5. CI and Security run before release builds. Android is built and signed with the `android-signing` environment; the existing .NET/WebView2 wrapper is built as a self-contained x64 executable.
6. The multi-platform GHCR image is built for `linux/amd64` and `linux/arm64`, pushed with release and commit tags, then scanned separately by immutable digest. The versioned GitHub Release and rolling aliases wait for that scan and all client builds to succeed.
7. The publish job generates SHA-256 checksums and a CycloneDX SBOM, creates provenance attestations where supported, publishes the versioned release, and moves the rolling aliases to the same commit.
8. If the repository-level Actions variable `AUTO_DEPLOY_ENABLED=true`, the workflow sends the immutable digest and short-lived `GITHUB_TOKEN` through a restricted SSH forced command. The server backs up its data volume, updates the container, checks health and rolls back to the previous image reference on failure. Otherwise the image is published but production is not touched.

The Windows WebView2 executable is currently not Authenticode-signed. Its SHA-256 checksum and source provenance improve traceability but do not replace publisher code signing. Configure a trusted Windows code-signing certificate before broad distribution if SmartScreen reputation and publisher identity are required.

Only the HyperCord server image is automatically rolled out on release. Caddy and coturn updates arrive as reviewed Dependabot PRs and require a separate infrastructure deployment; they are not restarted by the application rollout. The one-time production bootstrap and restricted SSH deployment command are documented in [`deploy/README.md`](../deploy/README.md). The initial `deploy/image.env` value must be a verified immutable `ghcr.io/pohek-ltd/hypercord@sha256:...` reference; mutable tags are rejected by the deployment script so rollback always targets the exact previous image. The production job is disabled unless the **repository-level** Actions variable `AUTO_DEPLOY_ENABLED=true` is set under Settings → Secrets and variables → Actions → Variables. Do not set this switch only at Environment level: the job-level `if` is evaluated before the runner declares the Environment. The protected `production` Environment stores `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_PRIVATE_KEY` and `PRODUCTION_SSH_KNOWN_HOSTS` secrets and may require an authorized reviewer. The server must be manually migrated from the existing build-based Compose deployment before enabling the repository variable.


## Local Trivy verification

The Trivy CLI image is pinned by digest to `aquasec/trivy@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb` (0.76.2). The source scan includes development dependencies:

```bash
TRIVY_IMAGE='aquasec/trivy@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb'
docker run --rm -v "$PWD:/work" -v "$HOME/.cache/trivy:/root/.cache" -w /work \
  "$TRIVY_IMAGE" fs --include-dev-deps --scanners vuln,misconfig \
  --pkg-types os,library --severity CRITICAL,HIGH --ignore-unfixed --exit-code 1 /work
```

For image scans, mount `/var/run/docker.sock` and pass the local image reference to `trivy image`.

## Known compatibility follow-up

The Android build currently retains Firebase's legacy registration-token flow because the server contract stores `fcm_token` and sends FCM HTTP v1 messages using the `token` target. Firebase has deprecated the legacy token APIs in favor of Firebase Installation IDs; changing the Android client alone would break push delivery. Track the coordinated Android/WebView/API/database/server migration in `CI_CD_REMEDIATION_PLAN.md` before the legacy API is removed.

## Security scanning behavior

- Gitleaks scans both the current source tree and Git history. `.gitleaks-baseline.json` contains only redacted, reviewed pre-existing findings. New findings are not automatically accepted.
- Dependabot tracks GitHub Actions, Go, npm, Gradle, NuGet, the root Dockerfile and Docker Compose (`/deploy`). The root Dockerfile and Caddy/Coturn production images are pinned by verified OCI index digests; Dependabot opens reviewable digest-update PRs. Version updates have a seven-day cooldown; GitHub security updates bypass this cooldown.
- `.gitleaks.toml` allows the public Firebase client API key only in `android/app/google-services.json`; restrict that key in Google Cloud to the expected app and APIs.
- The hard-coded Giphy key was removed from current source. It remains in historical commits and must be revoked/rotated at Giphy; rewriting shared Git history is intentionally not part of this change.
- `govulncheck` uses Go call reachability; Trivy additionally checks dependency and configuration manifests, including Android build-tool and test dependencies.
- CodeQL writes SARIF files as workflow artifacts, so scanning does not depend on a GitHub Advanced Security license. `scripts/check_sarif_security.py` parses all language SARIF and blocks findings with `security-severity >= 7.0`; the gate itself is unit-tested. Zizmor runs from a hash-locked PyPI wheel and blocks medium-or-higher, high-confidence findings; actionlint and the dependency/security jobs are also blocking checks.
- Trivy 0.76.2 is pinned by container-image digest. Source scans include development dependencies; image scans cover OS and application libraries. The scanner ignores vulnerabilities without a published fix and blocks on fixed High/Critical findings. Review any ignored/unfixed findings during scheduled maintenance.

## Changelog and plan

- Detailed change record: [`changelogs/2026-11-27-ci-cd-hardening.md`](../changelogs/2026-11-27-ci-cd-hardening.md)
- Remediation checklist: [`CI_CD_REMEDIATION_PLAN.md`](CI_CD_REMEDIATION_PLAN.md)

### Feature-branch push validation

CI and Security run on pushes to `main` and `feature/**`, in addition to pull requests and their existing scheduled/manual triggers. This lets contributors validate a feature branch before opening a PR; it does not replace required PR checks or main-branch protection.
