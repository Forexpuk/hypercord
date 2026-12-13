# Temporary TOTP reset code single-use

- Consume the temporary reset code, matching TOTP step or recovery code, device upsert and session creation in one `BEGIN IMMEDIATE` transaction. If device/session persistence fails, the transaction rolls back and the one-time credential remains available.
- Read the current TOTP secret and replay watermark only after acquiring the SQLite writer lock. Compute the accepted `currentStep ± 1` window from one post-lock timestamp; clock changes while waiting for the lock cannot widen the accepted window.
- Generate uniformly random eight-digit numeric administrator reset codes. Authenticator TOTP remains six digits, so the two credential namespaces cannot collide, including during mixed-version server rollouts.
- Older handlers reject an eight-digit value in the six-digit TOTP verifier and then compare it as an opaque temporary reset code. No legacy-handler drain is required for this format change.
- Legacy six-digit reset values on TOTP-enabled accounts are never accepted independently: they are consumed only when the submitted value independently authenticates a fresh TOTP step; otherwise they are invalidated and the administrator must issue a new eight-digit reset code.
- Keep reset-code consumption, TOTP replay advancement, device upsert and session creation in the same `BEGIN IMMEDIATE` transaction. A replayed six-digit TOTP value cannot create a session or preserve a colliding legacy reset code.
- Treat user lookup and recovery-code storage failures as service-unavailable errors, not invalid credentials. These infrastructure failures do not consume the authentication failure budget.
- Preserve the existing six-digit authenticator TOTP and recovery-code formats. The administrator reset-code format changes to eight digits; no database migration is required.

## Verification

- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/store -run '^(TestCompleteTOTPLogin|TestSetTempTotpCodeRejectsTOTPValuesWithinResetLifetime|TestGenerateTempTotpCodeAvoidsTOTPWindowCollisions|TestTempTotpCodeAtomicConcurrencyAndReplay|TestTempTotpCodeExpirySupersedeAndTargetValidation)$' -count=1 -timeout=180s` — PASS.
- `TMPDIR=/dev/shm go test ./internal/api -run '^(TestTempTotpResetCodeAndTOTPCodeCollisionIsSingleUse|TestTempTotpResetHTTPExpiryAndConcurrency|TestVerifyTOTPTemporaryCodeMarksAccountVerifiedAndCreatesSession|TestLoginTOTPRecoveryCodeCreatesOneSessionAndConsumesOnce|TestTOTPLoginUserLookupStorageErrorsReturn503WithoutFailurePenalty|TestTOTPRecoveryCodeStorageFailureReturns503WithoutConsumingFailureBudget)$' -count=1 -timeout=180s` — PASS.
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/api -count=1 -timeout=300s` — PASS (59.078s).
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./internal/mcp -count=1 -timeout=300s` — PASS (15.540s); this verifies the MCP tool package after switching its reset-code path to the collision-safe generator.
- `TMPDIR=/dev/shm go test -p 1 -parallel=1 ./... -count=1 -timeout=600s` — PASS (432.4s; all packages, including API, SFU, WebSocket and MCP).
- `go vet ./...`, `gofmt` on all changed Go files and `git diff --check` — PASS on the local candidate. Full race suite and final Gitleaks/architecture checks remain pending.
- Hosted CI and Security on the final pushed PR head remain mandatory before merge.

## Limitations

- This change covers the Go server's TOTP verification/login endpoints. It does not change authenticator enrollment UX, native-client UI, recovery-code format, or the WebAuthn/passkey flows.
- No browser/native-client E2E or production-database restore test was run specifically for TOTP reset; verification is at Store and HTTP API layers.

## Manual actions

- Existing six-digit reset codes on TOTP-enabled accounts must be reissued through the administrator reset flow as eight-digit codes.
- No database migration or authentication-handler drain is required. Older server versions already accept temporary codes as opaque strings after their six-digit TOTP check, so the new eight-digit format remains compatible during rolling upgrades.
