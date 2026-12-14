# Temporary TOTP reset code single-use

## Reason

Six-digit administrator reset codes shared the authenticator TOTP namespace. A legacy issuer could therefore create a reset credential that also authenticated as a TOTP value. Handling that collision with a permanent consumption-event journal would add unnecessary database state and migration complexity: the product already uses independent eight-digit reset codes, so the correct invariant is to enforce that format at the database boundary.

## Changes

- Administrator reset codes remain uniformly random eight-digit decimal values with a 15-minute TTL. Authenticator TOTP remains six digits; recovery-code format is unchanged.
- `SetTempTotpCodeWithExpiry` now accepts only eight ASCII digits. The collision-window scan is removed because the two credential formats are disjoint.
- Store migration `ensureTOTPResetCodePolicy` installs persistent SQLite `BEFORE INSERT` and `BEFORE UPDATE OF temp_totp_code` triggers. It invalidates existing malformed or non-eight-digit reset codes and rejects future legacy six-digit writes, including writes from an older server binary after application rollback.
- Existing eight-digit reset codes remain valid across the migration. Older login handlers can consume them through the existing temporary-code fallback; old issuers cannot reintroduce six-digit codes.
- `--migrate-only` applies the normal store migrations and exits without opening application listeners. It refuses a missing or empty database. Before stopping the old server, deployment verifies the existing database through a read-only volume mount; a missing, empty, or symlinked database aborts before downtime, preventing rollback from initializing a new empty database.
- `remote-deploy.sh` now performs: verify target-image labels for bundle CAS and offline migration support → read-only validation of the existing non-empty database → stop old server → create and verify offline data backup → run `--migrate-only` against the existing volume → start and health-check the new image. Missing capability labels or missing/empty databases abort before downtime; a migration failure aborts the rollout and invokes the existing application rollback path. The offline-migration label is required only on the target image; rollback images still require bundle CAS support but may use normal startup.
- The Web reset-enrollment prompt is bound to the exact bearer token and user ID that received `totp_reset_required`. Logout/account changes clear it; stale HTTP 401 responses cannot log out a newer session. The setup modal retries transient setup failures, aborts stale setup requests and ignores late setup/confirmation responses.

## Security impact

- The TOTP and administrator-reset credential namespaces are disjoint by format.
- A rollback to an older application image does not remove the database trigger. That image cannot issue a new six-digit reset code; it can still consume a valid eight-digit reset code.
- After restoring any database backup, `--migrate-only` alone is insufficient: always run `--invalidate-bundle-revisions-after-restore` with the current CAS-aware image before restart. It applies startup migrations and rotates the bundle restore generation.

## Verification

- `go vet ./...` — PASS.
- Targeted Go race tests for `internal/store`, `internal/api`, and `cmd/server` covering TOTP, reset-code migration, replay, `--migrate-only`, and restore-maintenance rejection of empty databases — PASS. The focused API test also verifies that an eight-digit reset code is single-use while the separate six-digit TOTP step remains independently single-use.
- Go server and MCP binaries build successfully with the current toolchain.
- Full local `go test -race -timeout=15m ./cmd/... ./internal/... ./pkg/...` — NOT COMPLETE: two existing non-TOTP tests hit their 15-minute package timeout (`TestDeleteMessageRechecksPersistedAuthority` in `internal/store` and `TestAdmittedMCPPinEditRechecksCommitAuthority` in `internal/ws`) while several race-enabled packages ran concurrently. Their timeout stacks were in SQLite WAL fsync during `Store.Open` on the local `/data` filesystem. This is not a full-suite pass; hosted CI must rerun the full suite before merge.
- `npm ci` and `npm audit --audit-level=high` — PASS; Web TypeScript, unit tests, Next.js production build, and the complete Firefox client-flow E2E suite — PASS. The E2E includes reset-code guidance, retry after setup failure, authenticated setup/confirmation, and prompt isolation across account switches.
- Deployment mock tests, Bash syntax, pinned ShellCheck, and Compose configuration with the same project-directory and env-file layout used by production — PASS. Tests verify target-image capability preflight (including rejection of an image without offline-migration support), that a rollback image without the new offline-migration label remains eligible when it has the required CAS guard, read-only database preflight before downtime, missing/empty database rejection without stopping the old server, backup → offline migration → startup ordering, migration-failure rollback, and fresh-volume behavior. The exact read-only mount command was also smoke-tested with the pinned Alpine image on a real Docker daemon (valid file accepted; empty file and symlink rejected). The release automation test checks the Dockerfile capability label, and the CI container job inspects the labels on the built image.
- Architecture boundary tests — PASS (6/6); scanner reports 48 existing legacy exceptions and zero new or stale edges. Web license tests and collection — PASS (13 browser packages, no missing licence metadata or notice files).
- `gofmt` and `git diff --check` — PASS.
- No production deployment or live database restore has been performed.

## Limitations and operator actions

- Existing active legacy six-digit reset codes are invalidated; an administrator must issue a new eight-digit code if an account is still waiting for a reset.
- A rollback to an older image intentionally makes its legacy six-digit reset-code issuer fail closed at the database layer. Do not remove the SQLite format triggers to restore that legacy behavior.
- If any database backup is restored, stop the server, restore the volume, run `--invalidate-bundle-revisions-after-restore` with a current CAS-aware image, then start the application. Do not substitute `--migrate-only`: it applies schema migrations but does not rotate the restore generation.
- Native-client TOTP enrollment UI and recovery-code format are unchanged.
