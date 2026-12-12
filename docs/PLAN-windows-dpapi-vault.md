# Windows DPAPI vault hardening — task ledger

**Updated:** 2026-12-12  
**Status:** active; product PR #182 remains open  
**Product branch:** fix/windows-dpapi-origin-binding-and-atomic-io  
**Last code-bearing test subject:** 7ce5f6dbdb36b8172dc074335f282c1d6772a23a  
**Live PR head:** resolve from PR #182 at the time of each verification; do not treat a SHA recorded here as current.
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
- [ ] Verify Windows Release tests (including the full DPAPI regression set) and self-contained Windows x64 publish on the live PR head immediately before merge; historical results are recorded below.
- [ ] Verify the complete CI and Security workflows on the live PR head immediately before merge; never reuse run IDs from an earlier SHA.
- [x] HeyDeer rollback/changelog finding addressed; its inline thread was replied to and resolved. CodeRabbit's stale-temp finding addressed with origin-scoped cleanup and locked-temp regression. Rollback incompatibility and password-based recovery are documented.
- [ ] Fresh independent review of the final head remains pending.
- [ ] Product PR #182 is merged only after the applicable gates and review are satisfied.

## Findings and compatibility boundaries

- Legacy v1 still uses fixed application entropy. A copied v1 blob can decrypt from another origin slot for the same Windows user. The v2 origin-substitution test does not cover this legacy exception.
- Previous Windows desktop builds cannot read v2 vault files. Rollback requires the account encryption password and normal sign-in/unlock; the old client must not rely on the DPAPI cache. There is no server recovery key.
- The DPAPI bridge still returns KEK to WebView. Repository search found no tracked Web caller of the bridge methods; this PR does not establish active session custody or same-origin JavaScript isolation.
- An interrupted save may leave a DPAPI-protected temp file. Clear now enumerates only the selected vault filename's temp pattern, deletes abandoned entries, and reports failure for a locked entry.

## Verification record

- Historical code-bearing test subject 7ce5f6dbdb36b8172dc074335f282c1d6772a23a: GitHub Windows runner job 150443665766 passed the Release test assembly 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish; Security run 48916069409 passed all jobs on that exact SHA.
- Historical docs-only successor 139794d5f146c6f68b118161f238730c1e153929 reran Windows job 150445954263, again passing 42/42 and publish. Its CI run 48916851301 and Security run 48916833720 were superseded/cancelled before overall workflow acceptance; do not treat them as full passes.
- Live PR head observed 747622af69844ff2cf683bf72da31a264ccdca16 (2026-12-12): CI run 48917747459 passed all 10 jobs; Windows job 150449094906 passed 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish. Security run 48917747514 passed all 11 jobs on attempt 2. Attempt 1's third-party inventory job hit Maven Central HTTP 429 while resolving the Bouncy Castle BOM; retrying only failed jobs passed without dependency or workflow changes. These results apply only to SHA 747622a; any newer commit requires fresh exact-head checks.
- Live-head acceptance: fetch PR #182 and resolve its current head SHA before checking workflows. A CI or Security result is applicable only when its head SHA exactly equals that live PR head. Do not reuse workflow run IDs from this historical record for a later revision.
- No real Windows WebView2 application E2E or installed-client rollback drill has been performed.
- The Kilo 7.8.1 binary is present on the authorized Linux host, but kilo auth list reports zero credentials. Further product-source edits are blocked until the Kilo provider is authenticated; do not substitute a different editor.

## Next action

Resolve the live PR #182 head from GitHub immediately before merge. Query CI and Security for that exact SHA and reconcile every current review thread. The recorded 747622a results are historical once a newer commit exists. Do not merge while any required job is failed, skipped, cancelled, missing, or pending.
