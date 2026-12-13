# Temporary TOTP reset code single-use

- Consume the temporary reset code, matching TOTP step or recovery code, device upsert and session creation in one `BEGIN IMMEDIATE` transaction. If device/session persistence fails, the transaction rolls back and the one-time credential remains available.
- Read the current TOTP secret and replay watermark only after acquiring the SQLite writer lock. Compute the accepted `currentStep ± 1` window from one post-lock timestamp; clock changes while waiting for the lock cannot widen the accepted window.
- Generate uniformly random eight-digit numeric administrator reset codes. Authenticator TOTP remains six digits, so the two credential namespaces cannot collide, including during mixed-version server rollouts.
- Eight-digit codes are disjoint from six-digit authenticator TOTP. However, mixed-version authentication is not safe: old HTTP/MCP issuers can still create six-digit codes, and old login handlers have non-atomic fallback semantics. Stop and drain every pre-change issuer and login handler before routing authentication to the new version.
- New handlers treat any remaining six-digit reset value as legacy, never as an independent reset credential: it is consumed only when the submitted value independently authenticates a fresh TOTP step; otherwise it is invalidated and the administrator must issue a new eight-digit reset code. The rollout procedure expires outstanding six-digit values before enabling new traffic.
- Keep reset-code consumption, TOTP replay advancement, device upsert and session creation in the same `BEGIN IMMEDIATE` transaction. A replayed six-digit TOTP value cannot create a session or preserve a colliding legacy reset code.
- Treat user lookup and recovery-code storage failures as service-unavailable errors, not invalid credentials. These infrastructure failures do not consume the authentication failure budget.
- Preserve the existing six-digit authenticator TOTP and recovery-code formats. The administrator reset-code format changes to eight digits. No schema migration is required; a one-time data cleanup of outstanding six-digit reset codes is required during upgrade.

## Verification

- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/store -run '^(TestCompleteTOTPLogin|TestSetTempTotpCodeRejectsTOTPValuesWithinResetLifetime|TestGenerateTempTotpCodeAvoidsTOTPWindowCollisions|TestTempTotpCodeAtomicConcurrencyAndReplay|TestTempTotpCodeExpirySupersedeAndTargetValidation)$' -count=1 -timeout=180s` — PASS.
- `TMPDIR=/dev/shm go test ./internal/api -run '^(TestTempTotpResetCodeAndTOTPCodeCollisionIsSingleUse|TestTempTotpResetHTTPExpiryAndConcurrency|TestVerifyTOTPTemporaryCodeMarksAccountVerifiedAndCreatesSession|TestLoginTOTPRecoveryCodeCreatesOneSessionAndConsumesOnce|TestTOTPLoginUserLookupStorageErrorsReturn503WithoutFailurePenalty|TestTOTPRecoveryCodeStorageFailureReturns503WithoutConsumingFailureBudget)$' -count=1 -timeout=180s` — PASS.
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/api -count=1 -timeout=300s` — PASS (59.078s).
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/mcp -count=1 -timeout=300s` — PASS (15.540s); this verifies the MCP tool package after switching its reset-code path to the collision-safe generator.
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./... -count=1 -timeout=900s` — PASS (509.58s; all packages, including API, SFU, WebSocket and MCP) on the candidate merged with current `main`.
- `go vet ./...` — PASS.
- `TMPDIR=/dev/shm go test -race -p 1 -parallel=1 ./internal/store ./internal/api -run 'TOTP|Totp' -count=1 -timeout=600s` — PASS (store 12.819s; API 6.855s). Full Go race suite was not run on this final candidate.
- `gofmt` on all changed Go files and `git diff --check` — PASS.
- `npm test` — PASS (90 Vitest files, 670 tests; plus 57 Node security tests). The new TOTP UI/helper regressions account for 3 passing tests.
- `npm run typecheck` — PASS.
- `npm run build` — PASS (Next.js 16.4.6 production build and static generation).
- Final hosted CI and Security checks, including Gitleaks/CodeQL/architecture gates, remain mandatory on the updated PR head before merge.

## Limitations

- This change covers Go TOTP verification/login endpoints and the Web onboarding reset path. It does not change native-client UI, recovery-code format, or WebAuthn/passkey flows.
- No browser/native-client E2E or production-database restore test was run specifically for TOTP reset; verification is at Store and HTTP API layers.

## Manual actions

- Expire all outstanding six-digit administrator reset codes during the upgrade. Users who still need a reset must receive a fresh eight-digit code through the new administrator flow.
- Before enabling the new version, stop all old server instances and old HTTP/MCP reset-code issuers, wait for in-flight authentication requests to finish, and keep old handlers out of service. For a single-instance deployment, stop the old server completely before continuing. Do not route login traffic to old and new versions concurrently.
- With all old issuers stopped and the SQLite database offline, expire outstanding six-digit reset codes once using the installation’s normal offline SQLite maintenance procedure (do not put production paths or secrets in source control):

  ```sql
  BEGIN IMMEDIATE;
  UPDATE users
     SET temp_totp_code = '', temp_totp_expires_at = 0
   WHERE totp_reset_required = 1
     AND temp_totp_code GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]';
  COMMIT;
  ```

- Start only the new version. If a user still needs a reset, issue a fresh eight-digit code through the new HTTP or MCP administrator flow. Do not roll back to an old version while new-version login traffic is active; a rollback requires the same stop/drain boundary before old handlers are re-enabled.
