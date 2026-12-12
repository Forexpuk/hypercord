# Windows DPAPI vault hardening — task ledger

**Updated:** 2026-12-12  
**Status:** active; product PR #182 remains open  
**Product branch:** fix/windows-dpapi-origin-binding-and-atomic-io  
**Current candidate:** 7ce5f6dbdb36b8172dc074335f282c1d6772a23a  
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
- [x] Exact-current-head Windows Release tests passed 42/42 (0 failed, 0 skipped); self-contained Windows x64 publish passed.
- [x] Exact-current-head Security workflow 48916069409 passed all jobs.
- [ ] Full CI 48916106639 remains in progress; Server/Go race, Container and Integration jobs have not completed.
- [x] HeyDeer rollback/changelog finding addressed; its inline thread was replied to and resolved. CodeRabbit's stale-temp finding addressed with origin-scoped cleanup and locked-temp regression. Rollback incompatibility and password-based recovery are documented.
- [ ] Fresh independent review of the final head remains pending.
- [ ] Product PR #182 is merged only after the applicable gates and review are satisfied.

## Findings and compatibility boundaries

- Legacy v1 still uses fixed application entropy. A copied v1 blob can decrypt from another origin slot for the same Windows user. The v2 origin-substitution test does not cover this legacy exception.
- Previous Windows desktop builds cannot read v2 vault files. Rollback requires the account encryption password and normal sign-in/unlock; the old client must not rely on the DPAPI cache. There is no server recovery key.
- The DPAPI bridge still returns KEK to WebView. Repository search found no tracked Web caller of the bridge methods; this PR does not establish active session custody or same-origin JavaScript isolation.
- An interrupted save may leave a DPAPI-protected temp file. Clear now enumerates only the selected vault filename's temp pattern, deletes abandoned entries, and reports failure for a locked entry.

## Verification record

- Current live PR head 139794d5f146c6f68b118161f238730c1e153929 is a documentation-only descendant of code-bearing head 7ce5f6dbdb36b8172dc074335f282c1d6772a23a; the Windows source and tests are unchanged.
- On the exact current PR head, Windows job 150445954263 restored both locked projects, passed the Release test assembly 42/42 (0 failed, 0 skipped), and completed self-contained Windows x64 publish. Artifact upload was still in progress at the last readback.
- Security workflow 48916833720 and full CI workflow 48916851301 are still in progress on the exact current PR head. No exact-head Security or overall CI pass is claimed. The previous Security run 48916069409 passed all jobs on code-bearing head 7ce5f6d.
- No real Windows WebView2 application E2E or installed-client rollback drill has been performed.
- The Kilo 7.8.1 binary is present on the authorized Linux host, but kilo auth list reports zero credentials. Further product-source edits are blocked until the Kilo provider is authenticated; do not substitute a different editor.

## Next action

Read the live PR #182 head again before every verification update; never label a prior code-bearing SHA as the current head. Finish CI 48916851301 and Security 48916833720 on the exact current head, inspect fresh review findings, and update this ledger/changelog with their exact results. The latest HeyDeer review reported no issues and one handoff nitpick; this ledger now distinguishes the live PR head from the code-bearing test subject. Do not merge while a required job is failed, skipped, cancelled, or pending.
