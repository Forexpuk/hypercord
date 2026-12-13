# Temporary TOTP reset code single-use

- Consume the temporary reset code, matching TOTP step or recovery code, device upsert and session creation in one `BEGIN IMMEDIATE` transaction. If device/session persistence fails, the transaction rolls back and the one-time credential remains available.
- Read the current TOTP secret and replay watermark only after acquiring the SQLite writer lock. Compute the accepted `currentStep ± 1` window from one post-lock timestamp; clock changes while waiting for the lock cannot widen the accepted window.
- If a reset code also matches a TOTP step, consume both in one successful login. Reject a replay if an older server already consumed the TOTP step but left the reset code behind; the reset code is invalidated without creating another session.
- Add `temp_totp_issued_at` with an additive SQLite migration. New reset codes record their issue time; legacy rows fall back to `expires_at - 15 minutes`. Collision checks are bounded to the reset code's validity interval, avoiding false rejection merely because a fresh reset code happens to equal a TOTP value consumed before issuance.
- Treat user lookup and recovery-code storage failures as service-unavailable errors, not invalid credentials. These infrastructure failures do not consume the authentication failure budget.
- Preserve the existing recovery-code and TOTP wire formats. No manual database migration is required; the server's normal startup migration adds the timestamp column.

## Verification

- Race-enabled Store tests cover collision consumption, exact expiry after a real SQLite lock wait, TOTP-window evaluation after lock acquisition, clock rollback, mixed-version replay, device conflicts, and rollback of temporary/recovery credentials when session creation fails.
- Race-enabled API tests cover single-use collision login, temporary-code concurrency/expiry, TOTP verification, recovery-code login/replay, and 503 handling for database/recovery storage failures.
- Full Go module tests, `go vet ./...`, and hosted CI are required before merge; results are recorded in the PR and private migration ledger.

## Limitations

- This change covers the Go server's TOTP verification/login endpoints. It does not change authenticator enrollment UX, native-client UI, recovery-code format, or the WebAuthn/passkey flows.
- No manual production action is required beyond normal deployment; database schema migration is additive and automatic.
