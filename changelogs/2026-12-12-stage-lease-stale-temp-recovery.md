# STAGE Lease Stale-Temp Crash Recovery — 2026-12-12

## Summary
Fixed a crash-recovery defect in STAGE acceptance lease history archival where a process/power crash after successful hard-link + directory fsync but before temp file unlink left `.history-*.tmp` files behind. The `_collect_valid_lease_ids()` function treated all non-`.json` entries as invalid and refused future acquisitions permanently, contradicting the intended crash-safe/idempotent behavior.

## Changes

### Code Changes
**File:** `deploy/nonproduction/stage_acceptance.py`

1. **Added `_cleanup_stale_history_temps(history_dir)` private helper** (lines 70-95):
   - Runs only while `acquire()` holds `target_lock` (verified from call path: `acquire()` → `_collect_valid_lease_ids()` → cleanup)
   - Enumerates only exact `.history-*.tmp` names in the already-validated 0700 history directory
   - For each matching entry: `lstat()` and fail closed unless it is a regular non-symlink file owned by `os.geteuid()` with mode 0600
   - Unlinks matching files; does not follow symlinks, does not delete any other names, does not silently ignore unexpected types/permissions
   - If one or more files removed, fsyncs the history directory after unlink(s)

2. **Modified `_collect_valid_lease_ids()`** (line 158):
   - Invokes `_cleanup_stale_history_temps(history_dir)` after validating the history directory and before scanning entries
   - Covers both newly archived and pre-existing history directories
   - Runs under `target_lock` (held by `acquire()` caller)

### Test Changes
**File:** `deploy/nonproduction/tests/test_stage_lease.py`

Added to `StageLeaseHistoryTests`:
- `test_stale_history_temp_cleanup_on_acquire()` — Creates expired current lease, pre-creates 0700 history directory and a regular 0600 `.history-crash.tmp` file, calls `acquire()`. Asserts acquisition succeeds, stale temp path is gone, archived `<lease_id>.json` contains exact original lease bytes.
- `test_stale_history_temp_symlink_fails_closed()` — Stale `.history-*.tmp` symlink fails closed, no lease created.
- `test_stale_history_temp_wrong_mode_fails_closed()` — Stale `.history-*.tmp` with wrong mode (0644) fails closed, no lease created.
- `test_stale_history_temp_not_owned_fails_closed()` — Stale `.history-*.tmp` not owned by effective user fails closed; test simulates ownership mismatch by patching `os.geteuid`, so it works for both root and non-root.

## Security Impact
- **Fail-closed behavior preserved**: Any unexpected file type (symlink, directory, device), ownership mismatch, or permission deviation causes `Refusal` and aborts acquisition. No silent cleanup of suspicious entries.
- **No new attack surface**: Cleanup only runs on operator-invoked `acquire()` under existing `target_lock`. Temp files are created by the same codebase with 0600 mode and effective user ownership.
- **Crash recovery restored**: Legitimate crash residue (regular 0600 files owned by operator) is automatically removed, allowing lease rotation to proceed without manual intervention.

## Verification

- Nonproduction Python suite: **95/95 PASS**.
- Stale temporary-file cleanup, symlink, wrong-mode and wrong-owner cases: PASS.
- Focused real Docker STAGE lease/review E2E: PASS; exact revoked-lease bytes and permissions, old evidence association, restart invalidation and authorized replacement verified.
- Deployment backup-retention/rollback, Caddy, Coturn, encrypted backup/restore, TURN migration/rotation and Compose rotation E2E: PASS.
- SSH forced-command/sudo boundary E2E: PASS.
- ShellCheck 0.10.0 and shell syntax checks: PASS.
- Full production promotion local E2E: PASS in the disposable Docker lab using a local immutable image ID and synthetic data; no VPS or GHCR publish. Exact-head hosted CI/Security remains required.

## Limitations
- Automatic backup pruning remains intentionally disabled (see `deploy/README.md`). Backups accumulate; operator must monitor disk capacity and perform manual cleanup only under a separately reviewed recovery/retention procedure.
- Tests use synthetic fixtures; real SSH signature verification not exercised in unit tests.
- History validation does not re-verify cryptographic signatures on archived leases (audit-only).

## Files Modified
- `deploy/nonproduction/stage_acceptance.py` — Core crash-recovery cleanup implementation
- `deploy/nonproduction/tests/test_stage_lease.py` — Regression and negative tests
- `changelogs/2026-12-12-stage-lease-stale-temp-recovery.md` — This entry
- `CHANGELOG.md` — Summary entry added
- `docs/PLAN-artifact-retention.md` — Updated ledger with false-positive documentation