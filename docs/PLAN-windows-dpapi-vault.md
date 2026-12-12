# Windows DPAPI vault hardening — task ledger

**Updated:** 2026-12-12  
**Status:** active; product PR #182 remains open  
**Product branch:** fix/windows-dpapi-origin-binding-and-atomic-io  
**Current candidate:** 344309d457996e42cba0efdf18858ac9a5b68ce5  
**Base:** a82cda3b70b7dac5baa4a84c6d18cb41eb7f60ee

## Objective

Harden the Windows DPAPI cache against cross-origin blob substitution and interrupted writes, preserve legacy-v1 read compatibility, report clear failures accurately, and document rollback behavior. Keep the Web E2EE KEK client-derived and memory-only. Do not change the wire protocol or claim full F49 acceptance.

## Acceptance criteria

- [x] New v2 records are bound to normalized origin through DPAPI optional entropy.
- [x] Saves use a flushed temporary file and atomic replacement.
- [x] Legacy v1 remains readable without being silently rewritten; an explicit save writes v2.
- [x] Clear reports failure instead of claiming success when deletion fails.
- [x] Clear removes abandoned temporary files for the selected origin without deleting another origin's files.
- [x] Locked temporary-file cleanup fails closed and can be retried after the lock is released.
- [x] Rollback incompatibility and the password-based recovery action are documented.
- [ ] Exact-current-head Windows tests, full CI, and Security workflow complete successfully.
- [ ] Review findings are reconciled on the exact current head.
- [ ] Product PR #182 is merged only after the applicable gates and review are satisfied.

## Findings and compatibility boundaries

- Legacy v1 still uses fixed application entropy. A copied v1 blob can decrypt from another origin slot for the same Windows user. The v2 origin-substitution test does not cover this legacy exception.
- Previous Windows desktop builds cannot read v2 vault files. Rollback requires the account encryption password and normal sign-in/unlock; the old client must not rely on the DPAPI cache. There is no server recovery key.
- The DPAPI bridge still returns KEK to WebView. Repository search found no tracked Web caller of the bridge methods; this PR does not establish active session custody or same-origin JavaScript isolation.
- An interrupted save may leave a DPAPI-protected temp file. Clear now enumerates only the selected vault filename's temp pattern, deletes abandoned entries, and reports failure for a locked entry.

## Verification record

- On previous head dde77b0f239b8de142db9bd8a5b9e52d45765f5c, the Windows Desktop job ran the Release test project: 40 passed, 0 failed, 0 skipped; self-contained Windows x64 publish also succeeded. The overall CI run was cancelled, and Security was still in progress at that observation.
- Current head 344309d457996e42cba0efdf18858ac9a5b68ce5 adds two Windows-only tests; exact-head hosted results are pending.
- No real WebView2 application E2E or installed-client rollback drill has been performed.

## Next action

Read back CI and Security for the exact current candidate. Inspect all review findings and their resolution status. If the Windows test count and all mandatory gates pass, update this ledger and changelog with the exact results, then re-read PR #182's head/base/reviews before any merge decision. Do not merge while a required job is failed, skipped, cancelled, or pending.
