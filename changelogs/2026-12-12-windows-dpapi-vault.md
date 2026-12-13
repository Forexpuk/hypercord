# Windows DPAPI vault hardening — 2026-12-12

## Reason and scope

The Windows desktop vault previously used one fixed DPAPI optional-entropy value for every origin and overwrote the committed file directly. Its clear operation deleted only the primary file and could leave an abandoned encrypted temporary copy after a process interruption. This change is limited to the Windows desktop vault and its tests; it does not change the E2EE wire protocol or the Web key-derivation contract.

## Components

- windows/DpapiVault.cs
- windows/MainForm.cs
- windows/HyperCord.Tests/DesktopConfigAndVaultTests.cs

## Behavior before and after

- New saves use the HCDPAPI2 marker and SHA-256 DPAPI entropy derived from the normalized server origin. A copied v2 blob therefore cannot be unprotected under a different origin.
- Saves write to a unique sibling temporary file, flush the file contents to disk, and atomically replace the committed vault entry. Failed writes attempt to remove their temporary file.
- Legacy v1 records remain readable with their historical fixed entropy. Loading a v1 record does not rewrite it; the next successful explicit save writes v2.
- dpapi.clear reports its success status. It deletes the primary entry and all matching abandoned temporary files for that origin. It reports failure if any matching file cannot be deleted, including a locked temporary file, and does not delete another origin's temporary files.
- The WebView bridge still returns the cached KEK to the trusted WebView. A repository-wide search found no tracked Web caller of dpapi.save, dpapi.load, or dpapi.clear; this PR does not establish active Web session custody or protect against same-origin malicious JavaScript.

## Security impact and remaining limitations

The v2 format adds origin binding to DPAPI user-scope protection and makes committed writes atomic. Legacy v1 remains a compatibility exception: it uses fixed application entropy, so a copied v1 blob can still decrypt from another origin slot for the same Windows user. The v2 cross-origin regression does not prove isolation of legacy v1 data.

Older Windows desktop builds cannot read the new v2 file format. This is an intentional compatibility boundary rather than a silent migration guarantee. Before rolling back to an older desktop build, confirm that the user knows the account encryption password. After rollback, use normal sign-in and enter that password to derive the KEK again; do not rely on the DPAPI cache. The Web key model remains client-derived and memory-only, and the server has no recovery key. If the encryption password is unavailable, do not roll back on the assumption that the old desktop build can recover a v2 cache.

Full account/device/generation binding, separate process custody, retirement of raw KEK export to WebView, and actual frame/navigation-generation isolation remain outside this PR. No platform migration or release activation is claimed.

## Verification

- On the preceding candidate head dde77b0f239b8de142db9bd8a5b9e52d45765f5c, GitHub Windows Desktop CI restored both locked projects, ran the Release test project with 40/40 tests passing, and published the self-contained Windows x64 client. The overall CI run was later cancelled while unrelated jobs were running; this is not a full CI pass.
- Historical code-bearing test subject 7ce5f6dbdb36b8172dc074335f282c1d6772a23a passed the Windows Release test assembly 42/42 (0 failed, 0 skipped), self-contained Windows x64 publish, and Security workflow 48916069409.
- Historical docs-only successor 139794d5f146c6f68b118161f238730c1e153929 reran Windows 42/42 and publish; its overall CI/Security runs were superseded/cancelled before complete workflow acceptance. No full CI pass is claimed from those runs.
- Exact live PR head 2adebab2160ca3c6335a79259801ea324d150c2e: Windows Desktop CI job 151046917903 passed locked restore, Release tests 44/44 (0 failed, 0 skipped), self-contained Windows x64 publish, notice collection and artifact upload. Security run 49103555660 passed.
- CI run 49103555652 failed only in Web / Next.js: Firefox client-flow WebDriver POST /session exceeded the 75-second session-start timeout on the hosted runner, after geckodriver readiness and before client-flow assertions. This is a browser startup timeout, not an application assertion failure.
- After increasing only POST /session to 120 seconds, local Web security tests passed 57/57 and HC_CRYPTO_WIRE_EXCHANGE=1 npm run test:e2e:client-flows passed with Firefox 161.0.1 and geckodriver 0.37.1. The local run completed in 37 seconds. The WebDriver security test asserts the 120-second session budget. This does not substitute for fresh hosted CI on the updated PR head.
- The 10-minute GitHub Actions job timeout was not reached and remains unchanged. Other WebDriver request budgets remain unchanged.
- For final acceptance, resolve the live PR #182 head from GitHub and query CI/Security for that exact SHA. This dated record deliberately does not assert that a historical test subject is the current PR head.
- Real Windows WebView2 application E2E and rollback against an installed previous desktop build have not been run.

## Manual action

Keep the account encryption password available when testing a rollback to a desktop build predating v2. After rollback, perform the ordinary login and unlock flow. Do not copy a v2 file into a v1 client or expect it to decrypt it.

## Per-origin mutation coordination

Save and clear now acquire the same exclusive sibling file handle before mutating an origin vault. The empty coordination file is intentionally retained after handle release; temporary-file cleanup remains inside the protected save operation. Contention returns the existing failure result rather than waiting on the UI thread or claiming success. Different origins remain independent. The DPAPI format, entropy, read behavior and bridge contract do not change. This coordinates cooperating versions using the same vault path, not older builds that do not acquire the lock. It does not impose chronological ordering on retries or provide an account-generation compare-and-swap.

Verification on `4fae231b33aadeebc1489ae365c844a0ddae036f`, pre-documentation tree `98c73797bb1c0854f9ba51039f3b6a49ae34f25c`: the new ordinary lock-contention/release test failed before correction and passed afterward. Full local .NET Release tests passed 43/43 (baseline 42/42) on Linux with .NET 10.0.116; Windows-only bodies did not execute despite the reported pass count. Locked test dependency restore used the local environment without a new dependency audit. Cross-target Windows restore failed with NU1004 because the Linux SDK requested an additional linux-x64 RID; locked dependencies were not changed. The connected Windows host was unavailable. Native DPAPI execution, cross-process/cross-session Windows behavior, Windows publish, WebView2 E2E and fresh hosted gate results remain unverified. At the time of this earlier verification, four related review threads remained open pending native acceptance; subsequent implementation and the exact-head Windows process regression addressed those findings. This limited correction was implemented directly.

## Native process-level coordination regression

The preceding head f8d6fc85cfecfd122015833054d80efb0a92b751 passed Windows Desktop CI job 150831660769: 43/43 tests, locked restore, self-contained publish and artifact upload. Supplementary independent Linux processes passed 10/10 coordination checks. The two implementation review threads were resolved; the two threads requesting native Windows process-level evidence were subsequently resolved after the next exact-head Windows run.

Add a Windows-only regression using an independent Windows PowerShell process to hold the ordinary per-origin coordination handle in an isolated synthetic fixture. Verify both operations report contention, release the handle using an explicit readiness/release handshake, and verify ordinary save/load/clear after release. The child process has bounded completion and cleanup. Production code and dependency locks are unchanged. This tests the OS-level coordination contract; it is not a two-client or cross-session application E2E and does not establish chronological ordering of retries.

Verification on exact code-bearing head 0cc46b87863a54d5fc72a7037315deb3bffa8126: GitHub Actions run 49036852651 completed successfully. Windows Desktop job 150833755985 passed locked restore and reported 44 passed, 0 failed, 0 skipped; self-contained Windows x64 publish, notice collection and artifact upload also succeeded. The independent PowerShell child-process test executed on Windows. This validates the OS-level per-origin file-sharing lock contract; it is not two full desktop clients across separate Windows logon sessions, simultaneous DPAPI payload writes, chronological retry ordering, or WebView2 application E2E. The subsequent merge of main requires fresh exact-head CI and Security before merge.
