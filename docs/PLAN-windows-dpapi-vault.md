# Windows DPAPI vault hardening — task ledger

- **Updated:** 2026-12-13
- **Status:** implementation and review fixes complete; PR #182 remains open. On the observed exact head, Security passed and Windows tests passed 44/44; CI failed only on the 75-second Firefox session-start budget. Local Web security (57/57) and Firefox client-flow E2E now pass with a 120-second session budget. Fresh hosted checks and formal review remain pending.
- **Product branch:** fix/windows-dpapi-origin-binding-and-atomic-io
- **Last code-bearing test subject:** 0cc46b87863a54d5fc72a7037315deb3bffa8126
- **Latest verified native Windows run:** CI 49103555652, Windows Desktop job 151046917903, exact head 2adebab; 44/44 tests and self-contained publish passed.
- **Pre-synchronization PR head:** 7e9aeff1ec1fc548ba27d26be539cbaf176b207b.
- **Prepared main synchronization commit:** c76c8c7036536306b6d47399de115e6a131a2f63, based on main be3a9f31f58d8ac326615883d8342cae2307e4b8.
- **Latest observed live PR head:** 2adebab2160ca3c6335a79259801ea324d150c2e (2026-12-13); resolve PR #182 again before every write or verification.
- **Base:** resolve current main dynamically before each verification.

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
- [x] Coordinate same-origin SaveSecret and ClearSecret across participating processes with one stable sibling lock file opened using exclusive FileShare.None; retain the empty lock file after release so waiters cannot lock different inodes.
- [x] Add an independent Windows PowerShell process regression: both save and clear fail closed while the child holds the origin lock, then save/load/clear succeed after release.
- [x] Resolve the two medium cross-session concurrency findings from review #6309918444; their corresponding inline review threads are resolved as of the latest review-thread query.
- [x] Verify the native Windows regression on exact code-bearing head 0cc46b8: Windows Desktop job 150833755985 passed 44/44 tests (0 failed, 0 skipped), locked restore, self-contained Windows x64 publish, notice collection and artifact upload.
- [ ] Re-run Windows Release tests and self-contained Windows x64 publish on the final synchronized PR head before merge; the historical 0cc46b8 run is not current-head evidence.
- [ ] Verify the complete CI and Security workflows on the final synchronized PR head; never reuse run IDs from an earlier SHA.
- [ ] Obtain a fresh independent review of the final synchronized head. The existing formal CHANGES_REQUESTED review is anchored to efb9423; all inline threads were resolved, but the review decision must be refreshed rather than ignored.
- [ ] Merge only after all current-head gates, review requirements and branch protection conditions are satisfied.

## Findings and compatibility boundaries

- Legacy v1 still uses fixed application entropy. A copied v1 blob can decrypt from another origin slot for the same Windows user. The v2 origin-substitution test does not cover this legacy exception.
- Previous Windows desktop builds cannot read v2 vault files. Rollback requires the account encryption password and normal sign-in/unlock; the old client must not rely on the DPAPI cache. There is no server recovery key.
- The DPAPI bridge still returns KEK to WebView. Repository search found no tracked Web caller of the bridge methods; this PR does not establish active session custody or same-origin JavaScript isolation.
- An interrupted save may leave a DPAPI-protected temp file. Clear now enumerates only the selected vault filename's temp pattern, deletes abandoned entries, and reports failure for a locked entry.
- Sourcery's independent review on efb9423 identified two medium cross-session races: same-origin saves could commit in reverse order and leave a stale KEK, while ClearSecret could report success before another session's save recreated the entry. The fix in f8d6fc8 makes save and clear acquire the same stable per-origin exclusive file handle; the Windows process regression in 0cc46b8 verifies OS-level contention and release behavior. The two corresponding inline review threads are resolved. This coordinates cooperating updated builds only: older builds that do not acquire the lock can bypass it, and the mechanism does not impose chronological ordering on retries or provide an account-generation CAS. Treat a failed lock acquisition as a failed operation; do not report success or proceed without the lock.

## Verification record

- Historical code-bearing test subject 7ce5f6dbdb36b8172dc074335f282c1d6772a23a: GitHub Windows runner job 150443665766 passed the Release test assembly 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish; Security run 48916069409 passed all jobs on that exact SHA.
- Historical docs-only successor 139794d5f146c6f68b118161f238730c1e153929 reran Windows job 150445954263, again passing 42/42 and publish. Its CI run 48916851301 and Security run 48916833720 were superseded/cancelled before overall workflow acceptance; do not treat them as full passes.
- Live PR head observed 747622af69844ff2cf683bf72da31a264ccdca16 (2026-12-12): CI run 48917747459 passed all 10 jobs; Windows job 150449094906 passed 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish. Security run 48917747514 passed all 11 jobs on attempt 2. Attempt 1's third-party inventory job hit Maven Central HTTP 429 while resolving the Bouncy Castle BOM; retrying only failed jobs passed without dependency or workflow changes. These results apply only to SHA 747622a; any newer commit requires fresh exact-head checks.
- Live PR head observed `efb9423060fc004b12fc732b1988fdbb9b3ad8a2` (2026-12-12): Security run 48920113773 passed all 11 jobs. Windows job 150458759388 passed 42/42 (0 failed, 0 skipped) and self-contained Windows x64 publish. CI run 48920622856 was still running at last check: 7 jobs passed, with Server/Go race tests and Integration/live-browser E2E still in progress. Earlier CI run 48920113753 was cancelled after the later run started; do not count it as a pass. These results apply only to SHA `efb9423`; any newer commit requires fresh exact-head checks.
- Live-head acceptance: fetch PR #182 and resolve its current head SHA before checking workflows. A CI or Security result is applicable only when its head SHA exactly equals that live PR head. Do not reuse workflow run IDs from this historical record for a later revision.
- No real Windows WebView2 application E2E or installed-client rollback drill has been performed.
- Verified native Windows evidence for the independent-process regression: run 49036852651 completed successfully on exact head 0cc46b87863a54d5fc72a7037315deb3bffa8126; Windows Desktop job 150833755985 reported 44 passed, 0 failed, 0 skipped, and completed locked restore, self-contained publish, notice collection and artifact upload.
- Local verification on the prepared main-synchronized worktree (c76c8c7): dotnet restore windows/HyperCord.Tests/HyperCord.Tests.csproj --locked-mode and dotnet test ... --configuration Release --no-restore passed 44/44 on Linux. Windows-only test bodies return early on Linux, so this is compile/general regression evidence, not native DPAPI or process-lock evidence. The test lockfiles remained unchanged.
- The prepared synchronization commit c76c8c7 includes current main be3a9f3; the three-dot PR diff remains limited to CHANGELOG.md, the DPAPI changelog/task ledger, windows/DpapiVault.cs, its tests and windows/MainForm.cs. One changelog conflict was resolved by preserving both main's security entries and the DPAPI entry. The commit has not yet been pushed in this ledger revision.
- Tracked-tree Gitleaks scan from the repository root passed with zero findings. An absolute-path local scan produced one finding for an allowlisted configuration path; rerunning against the tracked snapshot with repository-relative paths matched the CI path semantics and passed. No secret value was emitted.
- Historical note at the time this earlier entry was written: hosted CI and Security for the synchronized PR head were pending. Superseded by the exact-head verification below; local Linux tests still do not substitute for fresh hosted acceptance.

## Latest exact-head verification — 2026-12-13

- PR #182 head 2adebab2160ca3c6335a79259801ea324d150c2e: CI run 49103555652 failed only in Web / Next.js, step Run Firefox client-flow regression tests. The browser runner passed the geckodriver readiness check, then its POST /session request hit Node DOMException [TimeoutError] at the configured 75-second driverTimeout. The failure is at Firefox session creation, before the client-flow assertions; it is not evidence of an application assertion failure.
- Security run 49103555660 on the same head completed successfully.
- On the same head, Windows Desktop job 151046917903 passed Release tests 44/44 (0 failed, 0 skipped), locked restore, and self-contained Windows x64 publish. Container, Server/Go, conventional-title, Android, version-consistency, and Linux Desktop jobs passed. The separate Server + built Web integration job was skipped by workflow conditions.
- Latest HeyDeer review on this head reported no security/correctness findings and one low maintainability nitpick: duplicate Stage 0 changelog entry and missing same-origin lock coordination. The local CHANGELOG.md correction removes the duplicate and documents the per-origin lock.
- Local Linux verification after the timeout correction: Web security suite 57/57 PASS; Firefox client-flow E2E with HC_CRYPTO_WIRE_EXCHANGE=1 PASS in 37 seconds on Firefox 161.0.1 / geckodriver 0.37.1. The security regression asserts the 120-second POST /session budget. The 10-minute workflow timeout remains unchanged.
- Current worktree contains only intentional changes to CHANGELOG.md, the DPAPI changelog, this plan, webdriver-request.mjs and its security test; web/.e2e-client-flows remains generated and untracked, backed up separately.
- The earlier formal CHANGES_REQUESTED review remains recorded. Do not treat resolved inline threads or a COMMENTED bot review as a fresh formal approval.

## Next action

Preserve the untracked generated web/.e2e-client-flows fixtures; their pre-test snapshot is in the private migration backup. Push the changelog correction and the evidence-based 120-second Firefox session-start budget (only POST /session changed; the 10-minute job timeout remains intact). Resolve the new live PR head, verify exact-head CI and Security, and obtain a fresh independent review. Keep PR #182 open until every mandatory gate and branch-protection requirement is satisfied.
