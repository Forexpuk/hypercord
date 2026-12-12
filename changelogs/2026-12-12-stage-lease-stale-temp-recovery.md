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

**Verified results in this session:**
- `python -m pytest tests/test_stage_lease.py::StageLeaseHistoryTests -v`: 13 passed.
- `python -m pytest tests/ -v` from deploy/nonproduction: 95 passed, 136 subtests passed.
- `bash -n deploy/remote-deploy.sh` and `bash -n deploy/tests/remote-deploy.test.sh`: passed.
- `bash deploy/tests/remote-deploy.test.sh`: passed (success, rollback, volume safety, architecture, no-token preflight and forced-command validation).
- `git diff --check`: passed.
- Source compile checks for `stage_acceptance.py`, `tests/test_stage_lease.py`, and `tests/stage_acceptance_lab.py` passed.
- ShellCheck v0.10.0 passed in the pinned local image `koalaman/shellcheck:v0.10.0` (image ID `sha256:825ac2db990b5c2d0f1409920611b7ca0daa17b54044f66f1610453b01aa46ff`), run with `--network none` and the worktree mounted read-only. The host ShellCheck binary is unavailable.
- `tests/stage_acceptance_lab.py` real Docker STAGE E2E: PASS; exact revoked-lease archival, private history modes, old evidence association, restart invalidation and authorized replacement verified. The disposable test project was cleaned up after execution.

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

## Additional isolated verification — 2026-12-12

- ShellCheck was unavailable as a host binary, but the changed deployment shell scripts were checked with the pinned `koalaman/shellcheck:v0.10.0` container using `--network none`: PASS.
- Full `production-rollout-e2e.py` local run: PASS in the disposable Docker lab using a local immutable image ID and synthetic data. Verified signed STAGE/PROD reviews, invalid approval refusal, backup failure/recovery, isolated archive restore, immutable running image, three-contour isolation and failed-candidate fencing. No production VPS was modified and no GHCR publish occurred. All disposable test containers, volumes, networks and temporary data were cleaned up.
- Additional Caddy hardening, Coturn transport, encrypted backup/restore, TURN migration/rotation and Compose rotation E2E, and SSH forced-command/sudo boundary E2E: PASS.

## Hosted CI/Security (implementation head)

- **PR**: #161 (draft)
- **Head SHA**: `cf1fef18fcf0b18ec1bcfdf21cc380b7af23145e`
- **CI run**: `48888960813` — success; gates: Container/Build multi-arch, ShellCheck, Terraform inventory/import safety, isolated SSH/sudo, Caddy/Coturn, backup/restore, DEV/STAGE Docker isolation and recovery, production promotion/recovery, media, release image immutability, all client/server jobs.
- **Security run**: `48888960989` — success; gates: Gitleaks, CodeQL (Go, JS/TS, Java/Kotlin, C#), dependency vulnerability/SBOM, YARA-X, GitHub Actions static audit, High/Critical findings gate.
- **Independent review**: absent; PR reviews endpoint returned `[]`, PR review comments endpoint returned `[]`.
- **Note**: These checks apply to the implementation/documentation commit `cf1fef1` and **predate** the current local documentation-only corrections. They do not cover uncommitted doc edits.
