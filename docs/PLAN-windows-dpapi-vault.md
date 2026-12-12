# Windows DPAPI vault hardening — task ledger

- **Updated:** 2026-12-12
- **Status:** active; product PR #182 remains open with changes requested
- **Product branch:** fix/windows-dpapi-origin-binding-and-atomic-io
- **Last code-bearing test subject:** 7ce5f6dbdb36b8172dc074335f282c1d6772a23a
- **Live PR head:** resolve from PR #182 at the time of each verification; do not treat a recorded SHA as current.
- **Base:** a82cda3b70b7dac5baa4a84c6d18cb41eb7f60ee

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
- [ ] Resolve cross-session concurrency: per-origin save/clear operations must be coordinated across processes and Windows logon sessions; concurrent writers must not let a stale KEK overwrite a newer value; clear must not report success while another save can recreate the entry.
- [ ] Verify Windows Release tests (including the full DPAPI regression set) and self-contained Windows x64 publish on the live PR head immediately before merge; historical results are recorded below.
- [ ] Verify the complete CI and Security workflows on the live PR head immediately before merge; never reuse run IDs from an earlier SHA.
- [x] HeyDeer rollback/changelog finding addressed; its inline thread was replied to and resolved. CodeRabbit's stale-temp finding addressed with origin-scoped cleanup and locked-temp regression. Rollback incompatibility and password-based recovery are documented.
- [x] Independent review completed for code-bearing head efb9423: HeyDeer reported no new findings; Sourcery reported two medium cross-session concurrency findings. Review #6309918444 requests changes and tags @Forexpuk; re-review is required after the author patch.
- [ ] Product PR #182 remains open. Merge or close only with explicit owner authorization; none is present in this task.

## Findings and compatibility boundaries

- Legacy v1 still uses fixed application entropy. A copied v1 blob can decrypt from another origin slot for the same Windows user. The v2 origin-substitution test does not cover this legacy exception.
- Previous Windows desktop builds cannot read v2 vault files. Rollback requires the account encryption password and normal sign-in/unlock; the old client must not rely on the DPAPI cache. There is no server recovery key.
- The DPAPI bridge still returns KEK to WebView. Repository search found no tracked Web caller of the bridge methods; this PR does not establish active session custody or same-origin JavaScript isolation.
- An interrupted save may leave a DPAPI-protected temp file. Clear now enumerates only the selected vault filename's temp pattern, deletes abandoned entries, and reports failure for a locked entry.
- Sourcery's independent review on `efb9423` confirmed two medium cross-session races: same-origin saves can commit in reverse order and leave a stale KEK, while `ClearSecret` can return `true` before another session's in-flight save recreates the entry. `Program`'s named Mutex has no `Global\\` prefix (the .NET default is session-local), while the vault path uses `LocalApplicationData` for the current user. See [Microsoft Mutex documentation](https://learn.microsoft.com/en-us/dotnet/api/system.threading.mutex) and [Environment.SpecialFolder documentation](https://learn.microsoft.com/en-us/dotnet/api/system.environment.specialfolder). Sourcery inline comments #4896365762/#4896365768 and review #6309918444 (`CHANGES_REQUESTED`) tag `@Forexpuk`. Treat both as blocking until fixed with cross-process coordination and Windows multi-process regression tests; do not self-fix under the serious-finding review policy.

## Verification record

- Historical code-bearing test subject 7ce5f6dbdb36b8172dc074335f282c1d6772a23a: GitHub Windows runner job 150443665766 passed the Release test assembly 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish; Security run 48916069409 passed all jobs on that exact SHA.
- Historical docs-only successor 139794d5f146c6f68b118161f238730c1e153929 reran Windows job 150445954263, again passing 42/42 and publish. Its CI run 48916851301 and Security run 48916833720 were superseded/cancelled before overall workflow acceptance; do not treat them as full passes.
- Live PR head observed 747622af69844ff2cf683bf72da31a264ccdca16 (2026-12-12): CI run 48917747459 passed all 10 jobs; Windows job 150449094906 passed 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish. Security run 48917747514 passed all 11 jobs on attempt 2. Attempt 1's third-party inventory job hit Maven Central HTTP 429 while resolving the Bouncy Castle BOM; retrying only failed jobs passed without dependency or workflow changes. These results apply only to SHA 747622a; any newer commit requires fresh exact-head checks.
- Live PR head observed `efb9423060fc004b12fc732b1988fdbb9b3ad8a2` (2026-12-12): Security run 48920113773 passed all 11 jobs. Windows job 150458759388 passed 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish. CI run 48920622856 was still running at last check: 7 jobs passed, with Server/Go race tests and Integration/live-browser E2E still in progress. Earlier CI run 48920113753 was cancelled after the later run started; do not count it as a pass. These results apply only to SHA `efb9423`; any newer commit requires fresh exact-head checks.
- Live-head acceptance: fetch PR #182 and resolve its current head SHA before checking workflows. A CI or Security result is applicable only when its head SHA exactly equals that live PR head. Do not reuse workflow run IDs from this historical record for a later revision.
- No real Windows WebView2 application E2E or installed-client rollback drill has been performed.
- The previous handoff reported Kilo 7.8.1 present with zero auth credentials. Recheck on the authorized `reaper` host (2026-12-12) found no `kilo`, `kilocode`, `kilo-code`, or `opencode` executable in PATH or searched install locations; only Kilo state/cache/log files remain, so the binary version and auth state could not be revalidated. No product-source edits were made in this continuation; only documentation was updated through GitHub's contents API. Product-source edits remain paused until Kilo is restored/authenticated, per the previous handoff.

## Next action

Wait for `@Forexpuk` to address the two cross-session vault races. Re-review the resulting code and Windows multi-process regressions; do not resolve those threads until verified. Then resolve the live PR #182 head and verify CI/Security on that exact SHA. Keep the PR open: merging or closing requires explicit owner authorization, and no such authorization is present.
