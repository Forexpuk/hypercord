# Artifact Retention / STAGE Lease Evidence Preservation — Task Ledger

**Branch:** `feature/nonproduction-environment-foundation`
**Worktree:** `/data/Dev/chatgpt-mcp-worktrees/hypercord-env-promotion-20261211`
**Started:** 2026-12-11
**Status:** Implementation and local verification complete; pending exact-head hosted CI, VPS credentials and live acceptance

## Objective

Implement immutable history archival for STAGE acceptance leases and evidence orphan detection to preserve audit trail and prevent silent evidence loss during lease rotation.

## Scope (Completed)

### 1. Backup Pruning Fix (Previously Completed)
- Modified `deploy/remote-deploy.sh` to disable automatic backup pruning
- Updated `deploy/README.md` and `deploy/remote-deploy.conf.example` to document retention policy
- Added test coverage in `deploy/tests/remote-deploy.test.sh`

### 2. STAGE Acceptance Lease History Archival (This Change)
**Files Modified:**
- `deploy/nonproduction/stage_acceptance.py` — Core implementation
- `deploy/nonproduction/tests/test_stage_lease.py` — Regression tests

**Behavior Implemented:**
- **Exact immutable history record**: Before `acquire()` replaces an expired or revoked lease, the exact raw bytes of `acceptance-lease.json` are archived to `acceptance-lease-history/<lease_id>.json` (ID-addressed by validated 32-hex lease_id). No wrapping, no reserialization, no added fields.
- **Strict permissions**: History directory 0700, history file 0600, owned by effective user.
- **No-clobber atomic install**: Temp file + hard link (FileExistsError handled by exact byte comparison). No `os.replace()` on final path. Temp files cleaned on all paths.
- **Idempotent pre-existing history**: Exact match leaves existing inode untouched; content mismatch fails closed.
- **Evidence orphan detection**: Before new lease write, enumerate `acceptance-evidence/` directories. Valid only if directory name matches current lease ID or a validated archived lease ID. Orphan directories cause `Refusal` — current lease remains byte-identical.
- **History validation for evidence**: Each history record validated as safe regular file, owner/private mode, valid JSON with duplicate-key rejection, filename ID equals record `lease_id`. Malformed history fails closed.
- **No reactivation**: Archived leases are audit-only; never made active again. Current review signature verification and active-lease semantics preserved exactly.

### 3. STAGE Lease Stale-Temp Crash Recovery (2026-12-12)
**Files Modified:**
- `deploy/nonproduction/stage_acceptance.py` — Added `_cleanup_stale_history_temps()` helper
- `deploy/nonproduction/tests/test_stage_lease.py` — Added regression and negative tests

**Behavior Implemented:**
- **Crash-recovery cleanup**: If a process/power crash occurs after successful hard-link + directory fsync but before temp file unlink in `_atomic_write_history()`, a `.history-*.tmp` file remains. The new `_cleanup_stale_history_temps()` helper runs under `target_lock` inside `_collect_valid_lease_ids()` (called by `acquire()`) to safely remove only legitimate crash residue.
- **Strict validation before cleanup**: Only regular non-symlink files owned by `os.geteuid()` with mode 0600 matching the exact `.history-*.tmp` pattern are unlinked. Any deviation (symlink, wrong mode, wrong owner, unexpected type) fails closed with `Refusal`.
- **Directory fsync after cleanup**: If one or more files are removed, the history directory is fsynced.
- **Covers both new and pre-existing history dirs**: Cleanup runs on every `acquire()` call that scans the history directory.

**Independent Review False-Positive (Documented 2026-12-12):**
An independent review initially flagged that expired leases retain `phase="active"` in the stored JSON record (since `acquire()` writes the new lease with `"phase": "active"` and the old lease is archived before its phase is changed). This was determined to be **correct behavior**, not a defect:
- `lease_active()` evaluates `expires_at` against `now` — an expired lease correctly returns `False` regardless of its stored `phase` field.
- `_validate_history_record()` accepts both `"active"` and `"revoked"` phases for archived records (line 132: `require(record.get("phase") in ("active", "revoked"), ...)`).
- The archived record preserves the exact bytes of the lease at the moment of archival, including its then-current phase. This is intentional for audit integrity.
- Do not restrict `_validate_history_record` to only accept `phase="revoked"` — it must accept both.

### 4. Regression Tests in `test_stage_lease.py`
**New regression tests for ENV-129 (StageLeaseHistoryTests):**
- `test_expired_lease_archival_exact_bytes_and_id_addressed` — Expired lease archived byte-for-byte to ID-addressed path
- `test_revoked_lease_archival_exact_bytes` — Revoked lease archived byte-for-byte
- `test_preexisting_exact_history_record_idempotent_not_overwritten` — Pre-existing exact history not replaced (inode preserved)
- `test_same_id_history_content_mismatch_fails_closed` — Content mismatch fails closed, current lease unchanged
- `test_orphan_evidence_directory_fails_closed` — Orphan evidence directory fails closed, current lease unchanged
- `test_active_lease_acquisition_refusal_no_archive` — Active lease refusal leaves lease byte-identical, no history created
- `test_history_directory_and_file_modes` — History dir 0700, file 0600, correct ownership
- `test_atomic_install_failure_leaves_lease_unchanged_no_partial_files` — OSError on os.link raises, lease byte-identical, no history file created, no .history-*.tmp file remains
- `test_invalid_history_entry_non_json_suffix_fails_closed` — Non-.json suffix (e.g. .txt) fails closed, no lease created
- `test_stale_history_temp_cleanup_on_acquire` — Crash-residue .history-*.tmp file cleaned up during acquire(); archival succeeds with exact bytes
- `test_stale_history_temp_symlink_fails_closed` — Stale .history-*.tmp symlink fails closed, no lease created
- `test_stale_history_temp_wrong_mode_fails_closed` — Stale .history-*.tmp with wrong mode (0644) fails closed, no lease created
- `test_stale_history_temp_not_owned_fails_closed` — Stale .history-*.tmp not owned by effective user fails closed; test simulates ownership mismatch by patching `os.geteuid`, so it works for both root and non-root

**Test isolation:** `acquire()` calls `target.validate()` before locking; tests keep this validation real and stub only the expected Docker network-inspect response. They patch `stage_acceptance.observe` to return the synthetic deployment record, bypassing only container-runtime/health/application-policy observation, because these tests cover lease archival/orphan handling rather than full deployment acceptance. The separate `stage_acceptance_lab.py` was executed against real disposable Docker containers and asserts exact revoked-lease archival, permissions, evidence association, restart invalidation and replacement.

**Pre-existing tests (StageLeaseTests):**
- `test_expiry_boundary_and_revocation` — Lease expiry boundary and revocation phase
- `test_invalid_leases_fail_closed` — Invalid schema/phase/lease_id/timestamps fail closed
- `test_active_stage_lease_does_not_block_dev` — Active STAGE lease blocks STAGE but not DEV
- `test_expired_lease_allows_new_rollout` — Expired lease permits new rollout
- `test_duplicate_or_untrusted_lease_record_rejected` — Duplicate JSON keys and wrong file mode rejected

## Out of Scope
- No changes to public API, database schema, or cryptographic protocol
- No deletion/cleanup of backups, images, GHCR versions, volumes, GitHub Actions artifacts, restic snapshots, or acceptance evidence
- No live VPS deployment, secret-value access, GHCR package mutation or production mutation; a read-only SSH inspection of the existing production VPS was performed on 2026-12-12
- No changes to the protected `main` branch ruleset or immutable version-tag ruleset

## Local Verification Performed — 2026-12-12

- `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deploy/nonproduction/tests -v`: **95/95 PASS**.
- `bash deploy/tests/remote-deploy.test.sh`: PASS; old backups preserved across successful and failed deployment paths.
- Caddy hardening and Coturn UDP/TCP/TLS tests: PASS.
- Encrypted off-site backup/restore fixture: PASS (encrypted archive, repository check, byte-identical archive restore, SQLite integrity and attachment recovery).
- TURN secret migration, rotation and real Compose rotation/rollback E2E: PASS.
- SSH forced-command/sudo boundary E2E in a disposable container: PASS.
- Focused real Docker STAGE lease/review E2E: PASS; exact revoked lease bytes, history permissions, evidence association, restart invalidation and replacement verified.
- ShellCheck 0.10.0, shell syntax and `git diff --check`: PASS.
- Full `production-rollout-e2e.py` local run: **PASS** in a disposable Docker lab. Verified signed STAGE and distinct PROD reviews, stale/missing/invalid approval refusal, lock denial, backup failure and mid-backup revocation recovery, isolated archive restore, immutable running image, three-contour health/isolation, failed-candidate fencing, periodic backup recovery and preservation of rollback archives. The lab used a local immutable image ID and synthetic data; it did not publish to GHCR or contact a VPS.

## Limitations
- Tests use synthetic fixtures; real SSH signature verification not exercised in unit tests
- Evidence orphan detection validates root and child directory type, owner, mode, and lease-ID names; it does not inspect evidence file contents beyond existing `verify_review` logic
- History validation does not re-verify cryptographic signatures on archived leases (audit-only)
- **Automatic backup pruning is intentionally disabled**; backups accumulate and operator must monitor disk capacity and perform manual cleanup only under a separately reviewed recovery/retention procedure. No automated deletion or retention-days config reintroduced.

## Next Step
The GitHub Actions artifact inventory and environment settings are recorded in [DEPLOYMENT-READINESS-2026-12-12.md](DEPLOYMENT-READINESS-2026-12-12.md). The existing VPS endpoint and host identity are now confirmed through read-only SSH; privileged Docker/journal inspection and remote DEV/STAGE/PROD artifact inventory remain blocked by missing privileged access. GHCR package-version inventory remains pending `read:packages` access. GitHub Actions artifact TTLs (2/7/14/30 days) remain platform-enforced; only deployment-backup pruning was disabled. Agree a separate archival policy before changing those TTLs.

## Verification Checklist (Definition of Done)
- [x] Acceptance criteria implemented
- [x] Regression tests added covering all specified scenarios
- [x] Negative scenarios tested (fail-closed behavior)
- [x] Mandatory analyzers/builds pass (no suppression)
- [x] Diff reviewed for unrelated changes, secrets, generated artifacts
- [x] Documentation updated (this ledger, CHANGELOG.md, dated changelog)
- [x] Changes in isolated worktree on feature branch
- [x] Test suite executed in isolated worktree (95 passed; 136 subtests)
- [x] Deployment backup pruning disabled and regression verified
- [x] Hosted CI and Security passed for PR #161 head cf1fef1 (run IDs above)
- [x] Branch ruleset verified: zero required PR approvals; no reviewer requested per owner policy
- [x] Existing VPS endpoint and pinned SSH host identity confirmed read-only
- [ ] Privileged Docker/journal access and live DEV/STAGE inventory completed
- [ ] GitHub Actions artifact archival/expiry policy approved

## Verification continuation — 2026-12-12

The local owner-verification gate has been executed in the isolated worktree:

- Nonproduction Python suite: **95/95 PASS**, including the ENV-129 lease history tests and stale-temp crash-recovery tests.
- Deployment backup-retention/rollback, Caddy, Coturn, encrypted backup/restore, TURN migration/rotation and real Compose rotation E2E: PASS.
- Disposable SSH forced-command/sudo boundary E2E: PASS.
- Focused real Docker STAGE lease/review E2E: PASS, including byte-exact revoked-lease archival, 0700/0600 permissions and stale-review denial.
- ShellCheck 0.10.0, shell syntax and `git diff --check`: PASS.
- Full production promotion local E2E: **PASS** in the disposable Docker lab using a local immutable image ID and synthetic data. Exact-head hosted CI/Security still must rerun after the final commit; no live VPS or registry publish was performed.

The read-only GitHub inventory and environment configuration are recorded in [DEPLOYMENT-READINESS-2026-12-12.md](DEPLOYMENT-READINESS-2026-12-12.md). All nine workflow Environments are provisioned with the documented branch/tag and reviewer rules. Repository variables/secrets and all environment secrets remain absent; deployment and publication remain disabled. The existing production VPS was contacted read-only only; no live deployment or production mutation occurred.

**Hosted CI/Security (PR #161, implementation head cf1fef1):**
- CI run `48888960813`: success — Container/Build multi-arch, ShellCheck, Terraform inventory/import safety, isolated SSH/sudo, Caddy/Coturn, backup/restore, DEV/STAGE Docker isolation and recovery, production promotion/recovery, media, release image immutability, all client/server jobs.
- Security run `48888960989`: success — Gitleaks, CodeQL (Go, JS/TS, Java/Kotlin, C#), dependency vulnerability/SBOM, YARA-X, GitHub Actions static audit, High/Critical findings gate.
- PR reviews: `[]`; PR review comments: `[]`; no independent review submitted; PR remains draft.
- These checks apply to `cf1fef1`, the implementation/documentation commit before current local docs-only corrections.

**Important retention distinction:** automatic local backup pruning is disabled by this change. GitHub Actions artifact `retention-days` values (2/7/14/30) remain active and GitHub will expire those artifacts automatically. Do not claim that all automated deletion is disabled. GHCR package inventory remains pending because the current token lacks `read:packages`; remote DEV/STAGE backup/evidence inventory remains incomplete pending privileged host access.

A follow-up hardening change gates the push-triggered Release Management job behind `RELEASE_MANAGEMENT_ENABLED=true`; the variable is absent by default, so the merge cannot trigger a tokenless Release Please failure. The release-automation unit test asserts this gate.

The next required action is exact-head hosted CI/Security, then privileged read-only inspection and backup-verification diagnosis on the existing VPS, followed by a capacity decision and scoped DEV/STAGE credentials before any deployment. PROD promotion and release publication remain separately disabled until those gates pass.
