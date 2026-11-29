# CI/CD operations

## Workflows

| Workflow | Trigger | Purpose |
|---|---|---|
| `ci.yml` | Pull request, pushes to `main`, merge queue, manual, reusable call | Canonical version consistency, Go, Web, Android, .NET Windows, server/Web E2E, Docker build/healthcheck/scan, QEMU multi-platform OCI build and aggregate quality gate |
| `security.yml` | Pull request, pushes to `main`, merge queue, weekly schedule, manual, reusable call | Gitleaks, govulncheck, npm audit, Trivy, CodeQL, zizmor and actionlint |
| `nightly.yml` | Daily schedule or manual | Five-minute TOTP fuzz run; Go, Web, Android, and Windows regression |
| `release-management.yml` | Push to `main` or manual dispatch from `main` | Release Please Conventional Commit analysis, Release PR/version/CHANGELOG updates, exact-head CI/Security dispatch, immutable tag creation and release-workflow dispatch |
| `release.yml` | `v*` tag or explicit `workflow_dispatch` from Release management | Signed Android APK, WebView2 Windows executable, checksums, SBOM, attestations, scanned GHCR image and optional production rollout |

The two required merge checks are:

- `CI / quality-gate`
- `Security / security-gate`

These are the explicit job names in the workflows; keep them unique and unchanged when configuring the ruleset.

## Canonical version and release artifacts

The root `VERSION` file is the only product-version source. `.release-please-manifest.json` is Release Please's last-released-version cursor and must always match `VERSION`; `scripts/version.py check` enforces this. The current prepared version is `1.1.0`; it is **not a published SemVer release**. There are no stable `vMAJOR.MINOR.PATCH` tags/releases yet. The Release Please bootstrap SHA is the current pre-automation `main` commit `512136478db4daf18187bb25293fc8a4c2f95830`, so old history is not accidentally included in the first automated changelog.

Validate all mirrored metadata before changing or releasing a version:

```bash
python3 scripts/version.py check
python3 -m unittest discover -s scripts/tests -p 'test_version.py' -v
python3 -m unittest discover -s scripts/tests -p 'test_release_automation.py' -v
python3 -m unittest discover -s scripts/tests -p 'test_pr_title.py' -v
```

Normal releases do **not** require a manual version edit. Release Please analyzes merged PR titles and opens/updates one Release PR. It updates `VERSION`, `.release-please-manifest.json`, `CHANGELOG.md`, `web/package.json` and both root/package entries in `web/package-lock.json`. Android derives `versionName` and its monotonically increasing `versionCode` from `VERSION`; the version code is `MAJOR*1,000,000 + MINOR*1,000 + PATCH` (each component is limited to 0–999). .NET assembly/file metadata and OCI image labels also read or receive the canonical version. `scripts/version.py set MAJOR.MINOR.PATCH` remains an emergency/manual override and now updates the Release Please manifest as well; do not use it for routine releases or edit mirrors independently.

### Conventional Commit and SemVer policy

PR titles are validated by the required `CI / quality-gate`:

| PR title | Release effect |
|---|---|
| `feat(scope): ...` | MINOR |
| `fix(scope): ...`, `perf(scope): ...`, `build(scope): ...`, `revert: ...` | PATCH |
| Any release-triggering type with `!` | MAJOR |
| `[no-release] build(scope): ...`, `[no-release] docs: ...`, `[no-release] test: ...`, `[no-release] ci: ...`, `[no-release] refactor: ...`, `[no-release] chore: ...`, `[no-release] style: ...` | No version bump or release |

Release Please's default version strategy treats every parsed conventional commit other than `feat` and breaking changes as PATCH. Therefore maintenance-only PRs **must** use the explicit `[no-release] ` prefix; the prefix intentionally makes the title unparseable by Release Please while the remainder remains a Conventional Commit. The title validator rejects maintenance types without it and reserves the prefix for `build`, `chore`, `ci`, `docs`, `refactor`, `style`, and `test`; it cannot be used to suppress `feat`, `fix`, `perf`, or `revert` releases. Build/dependency updates are PATCH releases by policy (`build(deps): ...`), so the resulting binaries and container are versioned together. Runtime security/dependency fixes should use `fix(security): ...` or `fix(deps): ...`; standalone `security:` and `deps:` types are intentionally not accepted because Release Please's merge-message parser does not split those types consistently. Security maintenance that does not change shipped behavior should use `[no-release] chore(security): ...`; build-tool-only maintenance may use `[no-release] build(deps): ...`. Breaking changes cannot use `[no-release]` and must use `!` in the PR title with a `BEGIN_COMMIT_OVERRIDE` block as described below.

For a breaking PR, the GitHub merge commit message must preserve the `!` marker. The Release Please parser does not split `feat!:` out of GitHub's default merge-commit subject, so add a matching override block to the PR description (the title and first override line must be identical):

```text
feat(api)!: replace the session protocol

BEGIN_COMMIT_OVERRIDE
feat(api)!: replace the session protocol
END_COMMIT_OVERRIDE
```

Alternatively, put a `BREAKING CHANGE:` footer inside the override block. The required title check validates the block and rejects a breaking title that would otherwise be silently treated as PATCH/MINOR.

The generated Release PR uses the `release-please--branches--main` branch and a Conventional Commit title. The management workflow dispatches `ci.yml` and `security.yml` against that exact branch head on every run with an open Release PR, including retries for an unchanged head SHA. This is deliberate: GitHub suppresses normal follow-on workflow events from `GITHUB_TOKEN`-created PRs. The resulting workflow-dispatch check runs are attached to the exact PR head SHA. Run IDs are compared against a pre-dispatch high-water mark so a previous successful run for the same commit cannot be mistaken for the current dispatch. After the Release PR is merged, Release Please creates a draft GitHub Release and the matching `vX.Y.Z` tag. The management workflow explicitly dispatches `release.yml` on that tag and waits for the newly created run, again using a run-ID high-water mark.

The prepared `1.1.0` remains a baseline, not an automatic initial release. The first automated release will include only releasable changes merged after the bootstrap SHA; a `fix`, `perf`, or `build` produces `1.1.1`, a `feat` produces `1.2.0`, and a breaking change produces `2.0.0`.

A release tag must be exactly `v$(cat VERSION)`. The release validator rejects mismatched tags, tags not on `main`, and tags without the expected Release Please draft. A successful versioned release publishes:

- `HyperCord-android.apk` — signed Android WebView + Push application.
- `HyperCord-win-x64.exe` — existing .NET/WebView2 desktop wrapper (kept under the existing `windows-latest` alias for compatibility; currently unsigned).
- SHA-256 checksums, CycloneDX SBOM and provenance attestations where GitHub supports them.
- A multi-platform GHCR image tagged by release and commit, with its immutable digest scanned for both `linux/amd64` and `linux/arm64`.


There are deliberately no workflow path filters. A required check must not remain pending merely because a changed path caused a workflow to be skipped.
Workflow permissions are empty by default. Only the release-management job receives `actions: write`, `checks: read`, `contents: write`, `issues: write` and `pull-requests: write` to manage Release Please PRs, labels and explicit workflow dispatches. The release publication job alone receives `contents: write`, `attestations: write` and `id-token: write`; the container job receives `packages: write`. Android signing secrets belong only in the `android-signing` Environment.

**Required one-time repository setting:** under Settings → Actions → General, a repository administrator must enable **Allow GitHub Actions to create and approve pull requests**. Release Please uses the scoped `GITHUB_TOKEN`; no long-lived PAT is stored in Actions. If this setting is disabled, Release Please cannot create its PR and the workflow fails closed. The `autorelease: pending` and `autorelease: tagged` labels are managed by the release automation. The `v*` tag ruleset must allow creation but block updates and deletion.

The live repository is public, so GitHub Free supports public-repository branch protection and Environments. On 2026-11-29, the API returned HTTP 404 for classic `main` branch protection and an empty repository ruleset list; `main` is currently unprotected. The Environments API returned `total_count=0`, so `release`, `android-signing` and `production` are not configured. The current `Forexpuk` identity has repository `Write`, not `Admin`; Actions policy endpoints return HTTP 403. A repository administrator must configure main protection, the `v*` tag ruleset, the **Allow GitHub Actions to create and approve pull requests** setting, SHA-pinning enforcement and the required Environments/secrets. Do not merge or publish a release on the assumption that these controls already exist.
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

1. Merge ordinary feature/fix PRs only after `CI / quality-gate` and `Security / security-gate` pass. Their titles must follow the Conventional Commit policy above.
2. On every push to `main`, `release-management.yml` runs Release Please. If there are no releasable changes, it does nothing. Otherwise it creates or updates the single Release PR, including the calculated SemVer bump and generated changelog.
3. The management workflow validates the generated PR title, dispatches CI and Security on the exact Release PR head SHA, waits for both workflows, and verifies both aggregate check runs on that SHA. Merge the Release PR only after those checks succeed.
4. Merging the Release PR causes Release Please to create a draft GitHub Release and the matching immutable-by-policy `vX.Y.Z` tag. The management workflow explicitly dispatches `release.yml` against that tag because the tag was created with `GITHUB_TOKEN` and therefore does not trigger a normal `push` workflow.
5. `release.yml` re-runs CI and Security, builds the signed Android APK and Windows WebView2 executable, and builds a uniquely named GHCR candidate image. Trivy scans both `linux/amd64` and `linux/arm64` from the candidate's immutable digest. Only after both scans pass does Buildx promote that exact digest to the version and commit tags; the workflow verifies each promoted tag resolves to the scanned digest.
6. The publish job generates SHA-256 checksums, CycloneDX SBOM and provenance attestations, updates the rolling platform aliases, then publishes the versioned GitHub Release using the release notes generated by Release Please. Production deployment remains a separate optional step and uses only the immutable image digest.
7. If a release run fails while the versioned release is still a draft, fix the cause and rerun `release.yml` on the existing tag; do not delete, move or recreate the tag. Example: `gh workflow run release.yml --ref v1.1.1`. The management workflow waits for the complete release run before it processes another `main` update.
8. If `AUTO_DEPLOY_ENABLED` is not `true`, the image and artifacts are published but production is not touched. If enabled, the workflow uses the restricted SSH deployment command and immutable digest.

The release workflow deliberately refuses tags without a Release Please draft. Do not manually tag `main` or edit version mirrors to force a release. For a deliberate version override, update the canonical version and Release Please manifest together in a reviewed PR, then verify the release configuration and CI before merging.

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

Pull-request events are the canonical CI/Security trigger for feature branches; pushes to `main` continue to run both workflows. Feature-branch push triggers are intentionally disabled because an open PR already runs the same workflows. Running both events duplicated every expensive Android/CodeQL/OCI job, produced duplicate check-run names, and increased dependency-registry rate limiting. Open a PR early to get the full validation; do not rely on a standalone feature-branch push for checks.
