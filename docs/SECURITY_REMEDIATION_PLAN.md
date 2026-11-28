# HyperCord security and defect remediation

**Status:** 2026-11-28 — integration candidate merged into local `main`; remote push pending
**Source branch:** `feature/security-p0-remediation`
**Target:** private GitHub repository only; no GitLab migration
**Execution:** local Linux validation only; no GitHub Actions run, no paid runner, no paid service

## Operating constraints

- Keep all source and build work on the Linux development host.
- Keep the changes isolated from `main`; do not merge until the local gates pass and the user authorizes it.
- Make a verified backup before material changes.
- Preserve existing user data and legacy account access; do not claim Zero-Knowledge completion while any legacy account still has a server-held key.
- Prefer local, offline, reproducible tests. GitHub workflows are statically checked but are not triggered.

## Implemented in this worktree

### P0 — Zero-Knowledge key bundle v2

- New registrations and first-admin setup require `bundle_version: 2`, a 16-byte KDF salt, and an empty `sync_key`.
- Web and Flutter now derive the 32-byte KEK locally with Argon2id v1.3: 64 MiB memory, 3 iterations, parallelism 1; password input is UTF-8 without normalization and constrained to 12–128 Unicode scalar values.
- The KEK encrypts the key bundle with the existing XChaCha20-Poly1305 implementation. The server stores only the salt and encrypted bundle for v2 accounts.
- TOTP login returns `sync_key` only for legacy v1 accounts. V2 login responses do not contain it.
- Updated clients migrate v1 accounts on first successful TOTP login: decrypt using the legacy key, derive a new KEK from the password chosen at migration, re-encrypt, and submit version 2. The server atomically sets `bundle_version=2` and clears `sync_key`.
- V2 bundle downgrade is rejected. New registration cannot create another v1 account.
- An admin-only `legacy_bundle_accounts` metric reports the remaining v1 account count without exposing usernames or keys.
- Web KEKs remain in memory only; old `localStorage` sessions containing keys are discarded. Reload requires login again.
- Native Flutter clients store the KEK only through `flutter_secure_storage` (Windows OS-protected storage); no plaintext KEK is written to JSON configuration. Flutter Web auto-login is disabled and keeps the KEK in memory only.
- Added a shared Argon2id test vector; WebAssembly and Dart implementations produce the same 32-byte output.

**Residual P0 condition:** existing v1 accounts remain server-decryptable until each account completes the migration with an updated client. Bulk migration without the user's key/password is not possible. Do not describe the entire installed user base as Zero-Knowledge until the remaining v1 accounts are migrated or retired.

### P1 — SSRF and external fetch resource controls

- Link previews use DNS validation and a pinned-IP transport, reject private/special-use address ranges, and revalidate redirects.
- Preview images are fetched server-side only from public HTTPS targets and returned as bounded data URLs; raw attacker-controlled image URLs are not forwarded to the browser.
- YouTube host matching is exact/suffix-based rather than substring-based.
- Giphy responses are bounded and only trusted HTTPS Giphy hosts are returned.
- Link-preview and live Giphy requests have per-IP/global rate limits and a 16-request concurrency cap. Giphy requests inherit request cancellation.

### P1 — Upload/storage lifecycle and authorization

- Blob reservations use an atomic quota check; expired reservations no longer consume quota accounting. Per-user limits cap total blobs at 1,000 and active uploads at 10; the global active-upload cap is 1,000.
- Chunk size/count and completion state are validated; owner checks apply to upload, completion, and deletion paths.
- Upload completion claims are owner-scoped, single-flight, and reject expired reservations.
- Expired blobs are excluded from listing, downloads, and quota reporting before the janitor runs.
- Expiry cleanup now uses a database transaction, checks scan/close/commit errors, returns only deleted IDs, and safely removes both final blobs and partial chunk directories.
- Startup recovers interrupted `completing` uploads to `uploading`, so a process crash does not permanently strand an upload.
- File download responses use `application/octet-stream`, attachment disposition, `no-store`, and `nosniff`.
- Delete helpers validate identifiers and log filesystem cleanup failures.

### P1 — Authentication, WebSocket and API hardening

- Removed session-token query authentication. Browser/native clients request a 30-second, single-use WebSocket ticket over authenticated HTTPS.
- Tickets are bound to user/device/session hash, revalidate the session at handshake, have bounded storage and per-device issue rate limits, and are consumed once.
- WebSocket origin validation is enabled; inbound frames have a read limit, token-bucket rate limit, bounded payload fields, heartbeat timeout, and bounded history page size.
- Hub send paths hold the read lock through non-blocking channel sends, preventing send/close races.
- Auth challenge/ticket/external-fetch state is bounded; client IP selection uses the rightmost forwarded address supplied by the trusted reverse proxy.
- Metrics are admin-only and database errors are no longer silently ignored in the affected paths. The admin metrics endpoint includes the legacy-bundle account count.
- Logout revokes all sessions for the current device, invalidates outstanding WebSocket tickets, and disconnects its live socket. Web tabs revoke their separate sessions through the cross-tab logout signal; admin user/device revocation also clears outstanding tickets.
- Push tokens are excluded from JSON serialization.
- HTTP server header/idle limits are set. MCP and FCM HTTP clients have timeouts and bounded response reads.
- Soundpad uploads enforce audio MIME allowlists, a 2 MiB file limit, a 20 MiB per-user quota, 10 items per user, and uploader/admin deletion rights.
- Logout revokes every session for the current device, invalidates outstanding WebSocket tickets, and disconnects its live socket. Cross-tab web logout revokes each tab's separate device session. Admin user/device revocation also invalidates outstanding tickets.

## Local verification — 2026-11-28

| Gate | Result |
|---|---|
| Go `go vet ./...` | Pass |
| Go `go test -race ./...` | Pass, all 10 packages including server E2E |
| `govulncheck ./...` with Go 1.26.11 | No vulnerabilities found |
| Web `npm run typecheck` | Pass |
| Web `npm test` | Pass, 11 tests |
| Web `npm run build` | Pass |
| Web `npm audit --audit-level=high` | 0 vulnerabilities |
| Flutter `flutter test` | Pass, 2 tests including cross-client Argon2id vector |
| Flutter `flutter analyze` | No errors or warnings; 11 existing informational deprecation lints |
| Flutter `flutter build web --release` | Pass |
| Trivy pinned image, vuln + misconfig, CRITICAL/HIGH | 0 vulnerabilities across Go, npm, Pub, Gradle and NuGet; 0 Dockerfile misconfigurations |
| Gitleaks current tree | No leaks found |
| Actionlint | Pass |
| `git diff --check` | Pass |

The first `govulncheck` invocation was run with `GOTOOLCHAIN=local`, which forced the system Go 1.26.8 toolchain and produced standard-library findings. The scanner was rebuilt with Go 1.26.11 and rerun with the project toolchain; the final scan reports no vulnerabilities. The repository `go.mod`, Dockerfile and CI setup already pin Go 1.26.11.

## Not yet verified / remaining work

1. **Legacy migration coverage in production:** migration logic and API tests pass, and the admin-only `legacy_bundle_accounts` metric is implemented. The production count has not been queried because no production database was accessed. Remaining v1 accounts are still server-decryptable until migrated or retired.
2. **Windows runtime validation:** Flutter analysis/tests and Flutter Web release build pass. The native Windows DPAPI secure-storage plugin was not runtime-tested on a Windows host in this pass.
3. **Full browser E2E:** server WebSocket-ticket/logout E2E and Next.js build pass. `TestWebBrowserSmokeEdgeE2E` was skipped because `msedge.exe` is not installed on this Linux host; a real browser login/TOTP/password-migration/WebSocket reconnect scenario has not yet been run.
4. **Operational release checks:** container image build, deployment smoke test, rollback, and live reverse-proxy validation remain outstanding. No deployment or production database was modified.
5. **CI status:** workflows were checked with actionlint only. No GitHub Actions workflow or runner was started, and no claim is made that hosted CI is green.

## Backups

- `/data/Dev/backups/HyperCord/security-remediation-20261127-pre-review`
- `/data/Dev/backups/HyperCord/security-remediation-20261128-pre-zero-knowledge`

Each backup contains a Git bundle, worktree patch, status snapshot, archive, and SHA-256 checksums.

## Merge policy

The security changes are being integrated into local `main` alongside the CI/CD follow-up. This is a source merge only: no production database, deployment, or running server was modified. Hosted GitHub Actions remain unavailable while the organization Actions budget is blocked. Windows runtime and full browser E2E remain explicit verification items; do not describe them as passed.
