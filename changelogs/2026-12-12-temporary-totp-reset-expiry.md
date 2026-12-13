# Temporary TOTP reset expiry — 2026-12-12

## Changes

- Administrator-issued temporary TOTP reset codes expire after 15 minutes. Consumption is atomic and single-use; issuing a new code replaces the previous one.
- Reset requests for missing, disabled, or bot accounts return HTTP 404 rather than reporting successful issuance.
- Consumption acquires SQLite write access before sampling the expiry clock, preventing lock contention from extending a temporary code's lifetime. The explicit-time helper remains available for deterministic expiry-boundary tests.
- The database migration is automatic. Temporary codes outstanding before the upgrade must be reissued by an administrator; do not rely on those old codes after upgrading. No product version bump or release is included.

## Verification and limitations

- On integration head `3f4454a1baa6fce0e8a0e4b18a847cd99e02abda`, three targeted race-enabled HTTP and SQLite regression tests and `go vet` passed locally. This is not a full cross-platform E2E run.
- Added a second-connection SQLite writer-lock regression and made the HTTP fixture exclude the real TOTP window, removing random code-collision ambiguity.
- [Security run 48995864632](https://github.com/Forexpuk/hypercord/actions/runs/48995864632) passed on that exact head. Fresh hosted checks and outstanding code-review findings remain required before merging the final revision. No production migration or deployment is claimed.
