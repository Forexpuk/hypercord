# Versioned release pipeline

## Change

- Added canonical `VERSION=1.1.0` and `scripts/version.py` to validate/update mirrored release metadata and reject mismatched release tags.
- Synchronized Flutter `pubspec.yaml`, Web package metadata, Android version name/code, .NET assembly/file metadata and OCI image version/revision labels. Android/Flutter build number is derived from SemVer as `MAJOR*1,000,000 + MINOR*1,000 + PATCH`.
- Added a required version-consistency CI job and exact `vVERSION` release validation.
- Added the complete Flutter Windows x64 release ZIP while preserving the existing Android and WebView2 artifacts; introduced `flutter-windows-latest` without changing the meaning of the existing `windows-latest` alias.
- Made the versioned GitHub Release wait for all client builds and the multi-platform GHCR image scan.

## Verification

- Version consistency and release-tag validator: passed in a network-disabled, resource-bounded container.
- Python regression suite: **24/24 passed**.
- Web: `npm ci --offline` installed 114 locked packages; TypeScript check passed; Vitest **9/9 passed**; Next.js static production build passed.
- Go 1.26.11: `go vet ./...`, race-enabled unit tests and race-enabled E2E tests passed.
- .NET 10.0.115: URL policy tests **32/32 passed**; cross-publish of the self-contained `win-x64` WebView2 executable succeeded and resolved assembly version `1.1.0.0`.
- Deployment rollback regression, digest-pinned ShellCheck, actionlint, Dockerfile `buildx --check` and both Compose configuration checks passed.
- Android Gradle build and Flutter SDK builds were not run locally: this host has no Android SDK or Flutter SDK. The release-only Flutter Windows job still requires its hosted Windows runner.
- Hosted GitHub Actions validation remains blocked because the organization-level Actions budget is `$0.00 / $0.00` and marked `Usage blocked` in Billing → Budgets. No SemVer release tag was created, no GitHub Release was published, and no production deployment occurred.

## Owner prerequisites

- Set an explicitly approved non-zero monthly Actions budget; the current organization budget is `$0.00` and blocks runner startup.
- Upgrade the organization from GitHub Free to GitHub Team to enable private-repository branch protection and protected Environments; keep the repository private.
- Configure the owner-controlled Android release signing keystore and secrets in the protected `android-signing` Environment before a signed Android release can be built.
