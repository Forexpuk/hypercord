# Temporary TOTP reset code single-use

- Consume the temporary reset code, matching TOTP step or recovery code, device upsert and session creation in one `BEGIN IMMEDIATE` transaction. If device/session persistence fails, the transaction rolls back and the one-time credential remains available.
- Read the current TOTP secret and replay watermark only after acquiring the SQLite writer lock. Compute the accepted `currentStep ± 1` window from one post-lock timestamp; clock changes while waiting for the lock cannot widen the accepted window.
- If a reset code also matches a TOTP step, consume both in one successful login. Reject a replay if an older server already consumed the TOTP step but left the reset code behind; the reset code is invalidated without creating another session.
- Add `temp_totp_issued_at` with an additive SQLite migration. New reset codes record their issue time; legacy rows fall back to `expires_at - 15 minutes`. Collision checks are bounded to the reset code's validity interval, avoiding false rejection merely because a fresh reset code happens to equal a TOTP value consumed before issuance.
- Treat user lookup and recovery-code storage failures as service-unavailable errors, not invalid credentials. These infrastructure failures do not consume the authentication failure budget.
- Preserve the existing recovery-code and TOTP wire formats. No manual database migration is required; the server's normal startup migration adds the timestamp column.

## Verification

- `TMPDIR=/dev/shm go test -race -parallel=1 ./internal/store -run '^(TestCompleteTOTPLogin|TestCompleteTOTPLoginSamplesTimeAfterWriteLock|TestTempTotpCodeAtomicConcurrencyAndReplay|TestTempTotpCodeExpirySupersedeAndTargetValidation|TestMigrateAddsTemporaryTOTPCodeIssueTimestamp)$' -count=1 -timeout=300s` — PASS.
- `TMPDIR=/dev/shm go test -race -parallel=1 ./internal/api -run '^(TestTempTotpResetCodeAndTOTPCodeCollisionIsSingleUse|TestTempTotpResetHTTPExpiryAndConcurrency|TestVerifyTOTPTemporaryCodeMarksAccountVerifiedAndCreatesSession|TestLoginTOTPRecoveryCodeCreatesOneSessionAndConsumesOnce|TestTOTPLoginUserLookupStorageErrorsReturn503WithoutFailurePenalty|TestTOTPRecoveryCodeStorageFailureReturns503WithoutConsumingFailureBudget)$' -count=1 -timeout=300s` — PASS.
- `TMPDIR=/dev/shm go test -parallel=1 ./... -count=1 -timeout=360s` — PASS for all Go module packages, including API, Store, WebSocket, SFU, MCP and server E2E.
- `go vet ./...` — PASS.
- `gofmt -l .` — PASS; no unformatted Go files.
- Hosted CI and security gates on the updated PR head remain required before merge; they have not yet been rerun for the local follow-up commits.

## Limitations

- This change covers the Go server's TOTP verification/login endpoints. It does not change authenticator enrollment UX, native-client UI, recovery-code format, or the WebAuthn/passkey flows.
- No browser/native-client E2E or production-database restore test was run specifically for TOTP reset; verification is at Store and HTTP API layers.

## Manual actions

- No manual database migration is required. Normal server startup adds `temp_totp_issued_at` additively, with a 15-minute fallback for legacy rows.
- Deploy the updated server normally. During a rolling upgrade, the new handler detects a colliding TOTP step consumed by an older instance and invalidates the leftover reset code rather than issuing a second session.
