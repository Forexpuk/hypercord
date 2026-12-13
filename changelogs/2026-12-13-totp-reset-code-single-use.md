# Temporary TOTP reset code single-use

- Consume a matching temporary reset code and any matching TOTP time step atomically in one SQLite write transaction.
- Prevent a code that matches both mechanisms from authenticating twice.
- Recheck the TOTP acceptance window after obtaining the SQLite write lock.
- Return store errors to the authentication handler as service-unavailable responses; database contention is not recorded as an invalid credential.
- Add a real HTTP regression test proving a colliding code succeeds once and is rejected on reuse.

No wire-format or account recovery-code format changes.