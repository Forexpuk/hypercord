# Cryptographic hardening continuation plan

**Updated:** 2026-12-11
**Working tree:** dedicated cryptographic-hardening worktree
**Branch:** `test/crypto-epoch-atomicity`
**Status:** implementation and local verification complete; ready for remote CI/review.

## Objective

Continue the existing HyperCord cryptographic hardening work without changing the agreed protocol or introducing unrelated architecture work. Preserve `hc-seal-v3`, the current account-key-record generations, memory-only sessions, and the existing server-side room-key transition model.

## Completed in this continuation

- Serialize browser TOFU pin read/check/write operations across tabs with the Web Locks API. Fail closed if cross-tab locking is unavailable.
- Make initial signed account-key-record validation a store boundary invariant, not only an API-handler check.
- Re-verify both the existing generation-1 record and proposed generation-2 record inside the SQLite transaction that registers ML-KEM-1024 and updates the encrypted bundle.
- Require the source `bundle_revision` for CAS-aware Web bundle writes and all PQC enrollment; return the current revision on conflict and allow only exact-payload idempotent PQC retries without a second revision increment. Preserve legacy revisionless bundle PUT compatibility by serializing the server-side write against the current DB revision and incrementing it, while explicitly providing no stale-client protection for those legacy callers.
- Install a SQLite write-guard trigger over encrypted bundle, format, legacy sync-key/KDF salt and PQC public-key fields. Old application images must fail closed on writes after rollback because the guard lives in the persistent database volume.
- On startup, if the guard is absent or incomplete, advance every user's revision and reinstall it before serving requests. This invalidates snapshots if a pre-guard writer changed the volume.
- Expose the current bundle snapshot/revision only through authenticated `GET /api/users/me/bundle`, with explicit `bundle_cas_version=2`, `bundle_revision` and `bundle_revision_generation`; CAS-aware Web clients must preflight the capability and snapshot before any bundle/PQC mutation, bind writes to both revision and generation, and fail closed against older application images or a changed restore generation. Legacy clients remain compatible with revisionless bundle PUTs on the current server, but those writes do not provide stale-client protection. Never include the revision or capability marker in public prelogin responses.
- After any database backup restore, stop the service and run `DATA_DIR=/path/to/restored-data hypercord-server --invalidate-bundle-revisions-after-restore` using the current CAS-aware image before starting the service. The one-shot command repairs/verifies CAS guards, clears transaction-scoped authorizations, advances revisions and rotates the 128-bit restore generation, invalidating every pre-restore snapshot even when the backup already contained valid CAS triggers. The private Operations workflow must invoke it.
- Verify the previous generation-1 signature before the legacy `SetUserKeyRecord` generation-2 migration path can replace it; only backfill an empty legacy signer after verification.
- Require the stored signer ID to match the account owner during the generation transition and include it in the conditional update predicate.
- Make bot owner attestation and bot identity mutation mutually exclusive under the store transaction; add a concurrent API/store regression test.
- Add shared Go/TypeScript signature vectors for account generation 1, account generation 2 with ML-KEM-1024 binding, and owner-attested E2EE bots.
- Update the live Firefox harness to respect memory-only browser sessions. Bearer tokens are captured only by a loopback, in-memory test proxy and are not written to browser storage or disk.
- Run the opt-in Go/Firefox wire exchange using fresh Go-generated hybrid room-key and v1/v3 message fixtures; Firefox decrypted the Go outputs and Go verified the browser-generated responses.
- Close M-05 for newly issued standalone historical grants: add a domain-separated Ed25519 batch transcript, atomic append-only persistence, idempotent retries, client-verifiable proof distribution for REST and MCP, and browser-side verification against TOFU-pinned administrator account keys. Scope each batch to exactly one user/bot/MCP recipient (multiple epochs allowed) so the full proof cannot disclose other recipients' identifiers.
- Remove the old unsigned historical-grant write methods so API/MCP callers cannot bypass the signed store boundary; allow exact legacy envelope rows to be re-attested without changing their ciphertext.
- Update API, MCP, store, cross-runtime fixture, and live server E2E coverage for signed user, bot, and dedicated-MCP grants; reject cross-recipient proofs at Go hash, store, and browser parsing boundaries.
- Re-attestation of a pre-existing unbatched row revalidates the recipient's current signed account-key record, active status, and exact hc-seal-v3 recipient/epoch context before attaching a signature. Legacy v1/v2 envelopes remain decrypt-only and are not retroactively represented as v3 grants.

## Verification gates

- [x] `go test` for account-record persistence, PQC registration, and bot-attestation race cases.
- [x] Targeted Go race tests for `internal/e2ee`, relevant `internal/store` tests, and bot-key API tests.
- [x] Web TypeScript typecheck.
- [x] Full Web Vitest and Node security-test suites.
- [x] Web production build.
- [x] Firefox live-browser `fresh` and `offline-migrated-monitor` subtests with memory-only sessions, re-authentication, invite onboarding, multi-device room-key/history behavior, Settings-driven ML-KEM generation-2 registration, and browser TOFU pin persistence.
- [x] Final `go test ./...` and `go vet ./...` after the store changes and upstream-main merge.
- [x] Real Go/Firefox cross-runtime wire exchange (`HC_CRYPTO_WIRE_EXCHANGE=1 npm run test:e2e:client-flows`).
- [x] Final targeted race rerun for E2EE, account/PQC store paths, bot API concurrency, and the two previously timing-out WebSocket/SFU cases in isolation.
- [ ] Full serial `go test -race -p 1 ./...` run (not completed; stopped after 11 minutes in `internal/ws`; targeted race tests for the relevant WebSocket/SFU cases passed separately).
- [x] Targeted Go E2EE/store/API/MCP suites after signed historical-grant integration.
- [x] Web typecheck and focused crypto/account-key-record Vitest suites after signed historical-grant integration.
- [x] Server MCP E2E tests for bot grants and client-verifiable proof retrieval.
- [x] Full repository Go package coverage after recipient-scope hardening: all 19 packages passed uncached (`-count=1`) in separate groups with SQLite test databases on tmpfs; `go vet ./...` passed. The opt-in live-app browser test is tracked separately.
- [x] Full Web typecheck, 81 Vitest files / 597 tests, 55 Node security tests, and production build after recipient-scope hardening (2026-12-10).
- [x] Firefox client-flow E2E with `HC_CRYPTO_WIRE_EXCHANGE=1` after recipient-scope hardening (2026-12-11).
- [x] Full `go test -race ./internal/e2ee -count=1` after recipient-scope hardening (2026-12-11).
- [x] Full race-enabled backend coverage after recipient-scope hardening and SDK extraction: 18 packages passed directly; all 137 API and 80 WebSocket top-level tests passed in 16 disjoint groups (217 total, no top-level or nested skip markers in those groups). The aggregate 10-minute timeout remains a documented limitation.
- [x] Opt-in live-app Firefox E2E (`HC_RUN_BROWSER_E2E=1`) after recipient-scope hardening: both `fresh` and `offline-migrated-monitor` passed (234.272s). The run compiled before the validation-only SDK extraction; affected server regression suites passed again after that extraction.
- [x] Architecture import guard including the base-SHA ratchet, architecture scanner tests (6/6), all Go formatting, Go vet, changed CI workflow actionlint, four CGO-disabled operator binary builds, and Gitleaks scan of changed source/document files after the SDK validation extraction.
- [x] Full split race coverage, branch-level Gitleaks source/history scan, and source allowlist regression tests.
- [x] Integrate current upstream `main` (`b714ef2`), verify previously tested server/Web source unchanged by the merge, and confirm architecture ratchet, actionlint, Go vet, gofmt, policy tests and branch history scan pass. No generated artifacts are tracked.
- [ ] Remote PR CI/Security checks and independent review; do not merge on local split results alone.

### Race-suite limitation

A full parallel `go test -race ./...` attempt hit the Go test package's 10-minute timeout in WebSocket/SFU integration tests: `internal/api/TestWebSocketTicketRechecksAuthorityAfterAdmission/store_unavailable` and `internal/ws/TestSFUInboundAnswerPermissionTransport`. No race-detector warning was emitted. Both tests passed when run individually under the race detector, as did the directly relevant E2EE, store, and bot API race tests. A full serial `go test -race -p 1 ./...` attempt was stopped after 11 minutes while the `internal/ws` package remained CPU-bound. It produced no race-detector warning before it was stopped, but it did not complete and is not a pass. The relevant WebSocket and SFU tests passed individually under the race detector. Do not report the full repository race suite as passing.

## Remaining security limitations (not silently in scope for this patch)

- TOFU does not solve first-contact key substitution by a malicious server. Key transparency or out-of-band fingerprint verification is still required.
- Pre-existing unbatched historical room-key rows remain a compatibility exception: they have no retroactive administrator signature. Exact pre-existing hc-seal-v3 rows can be re-attested after recipient/key/context revalidation; legacy v1/v2 envelopes remain decrypt-only and are not re-attested by the v3 batch path. Do not claim malicious-server integrity for an unbatched legacy row.
- Human account identity/ML-KEM key rotation is unsupported beyond the explicit generation-1 to generation-2 enrollment transition.
- E2EE bot identity keys are immutable after owner attestation; bot PQC enrollment/rotation is not supported.
- MCP recipient `e2ee_pubkey` values are not covered by the account-key-record protocol.
- Legacy v1/v2 envelopes and unmigrated bundle-v1 accounts retain their previously documented limitations.

## Change-control constraints

- Do not change cipher suites, transcript formats, envelope formats, or generation semantics without an explicit protocol-version decision and cross-language fixtures.
- Do not weaken or skip tests to obtain a green result.
- Do not create a PR until the browser generation-2 test and final Go gates have been reviewed.

## Verification continuation — 2026-12-11

Remote Linux access recovered. The earlier SQLite-heavy timeout was investigated by moving only ephemeral test databases from `/data` to `/tmp` (tmpfs); production SQLite settings and test assertions were unchanged. All 19 Go packages then passed with `-count=1` in separate groups, and `go vet ./...` passed. `internal/store` took 4.382s, `internal/mcp` 12.241s, `internal/api` 49.163s, `internal/ws` 117.211s, `internal/sfu` 87.556s, and server E2E 9.010s. The default E2E run does not establish a pass for the opt-in live browser gate. Firefox client-flow E2E including the opt-in Go wire exchange passed. Full E2EE race tests passed in 1.195s. The full Store race invocation was interrupted by a 90-second remote command timeout; do not infer a race-suite pass or an assertion failure. Next: obtain durable exit codes and logs for the opt-in live-app and remaining race gates, then review the complete diff and CI contracts. No commit, push, or PR was made in this continuation.

## Architecture and live E2E verification — 2026-12-11

The architecture gate exposed three module-to-core imports introduced by the earlier epoch-transition commit. The same stateless public X25519-key validation now resides in `server/pkg/moduleapi/v2/keyvalidation`, an existing permitted SDK namespace; the E2EE wrapper preserves the original `ErrInvalidSealed` contract. The SDK helper depends only on Go's `crypto/ecdh`, receives public data only, and exposes no secret-key storage or encryption service. The CI race/coverage command includes `./pkg/...` so the new package is not omitted. No architecture-policy or legacy-baseline exception was added. The full import guard passed with 48 unchanged legacy edges, zero new/stale edges, and six passing scanner tests. Full gofmt, Go vet, actionlint, all four CGO-disabled Go binary builds, the SDK/E2EE race tests, and complete Store/MCP/API packages passed after this extraction. Gitleaks reported no leaks across the 85 changed source/document files scanned before this ledger update; generated browser test output was excluded.

The durable live-app log at the preserved local live-app test journal records both real Firefox scenarios passing, with exit code 0. The backend binary was compiled before the validation-only SDK extraction. The full split race run on the updated tree uses the preserved local split-race journal: `core.exit=0` (14 packages); the service/transport groups require their own terminal exit codes before claiming success. The Remote job API rejected creation because its job catalog exceeds 2 MiB; bounded local test subprocesses with explicit logs and exit files were used instead. No commit, push, or PR has been made.

## Full split race coverage and branch review — 2026-12-11

The saved split run completed with 14 core/SDK packages, Store (103.654s), MCP (297.353s), SFU (110.639s), and server E2E (17.297s) passing under the race detector. API and WebSocket hit the default ten-minute aggregate package timeout while executing individual tests for only seconds; the API stack showed SQLite schema processing. No race warning was observed. The complete top-level test lists for both packages were then partitioned into eight disjoint groups each, without modifying test code, disabling race instrumentation, skipping test names, or increasing the per-package test timeout. All 16 group exit files are 0, and a separate manifest/log comparison proved that every one of the 137 API and 80 WebSocket top-level tests reported PASS exactly once, with no nested skip markers in these group logs. This establishes split race coverage for all 20 Go packages, not success of a single aggregate invocation. Evidence: the preserved local split-race journal and the preserved local sharded-race journal.

Branch-level review also corrected stale descriptions of signed standalone grants in README/SPEC/audit and the single-recipient interop fixture description. Gitleaks v8.30.1 configuration in the earlier epoch-transition commit used path-or-regex allowlists. A new real-scanner regression reproduced suppression of unrelated synthetic findings in all three affected paths before the fix; all three baseline/policy tests pass afterward. The allowances are now restricted to the generic-api-key rule, exact path AND exact public algorithm label or deterministic public test-vector value. Two newly detected interop auth seeds were independently verified as the public consecutive byte sequence 0..31, and the same exact-value allowance was scoped to those two fixture paths; a control outside the permitted paths remains detected. No historical baseline was expanded. Gitleaks found no leaks in the 108 changed source/document files relative to the prior main base, and no leaks in five branch commits using the reviewed historical baseline. The architecture ratchet still reports 48 legacy edges and zero new/stale edges.

GitHub's protected `main` advanced from `53bcdb5` to `b714ef2` (TURN rotation), fetched as `FETCH_HEAD`; its 11 changed paths overlap this branch only in a different section of the CI workflow. Next: preserve the working tree/index, create scoped local commits, integrate that base, and verify affected checks before publishing a PR. No production deployment or main modification is authorized by this verification.

## Integration checkpoint

The validated working tree and index were backed up with verified SHA-256 checksums before creating three scoped commits: secret-scan policy (`f8066a2`), cryptographic implementation and regressions (`415f5e7`), and documentation (`69641ae`). The current upstream commit `b714ef2` merged cleanly as `b566b96`. A direct tree comparison confirmed that tested server and Web source and the secret-scanning policy/tests did not change during the merge. Both CI workflow changes were preserved. Actionlint, architecture ratchet, gofmt, Go vet and all three Gitleaks policy tests passed again; the branch-history scan reported no leaks. Generated browser output remains untracked. Remote CI and independent review are still required before merge.

## PR #160 hosted integration deadline — 2026-12-11

The head `c81b59c` incorporates main `7112835` and preserves explicit history reload and re-authentication on both accounts and both devices. Hosted CI run 48778549942 completed 18 of 20 CI/Security jobs successfully. Server / Go passed the aggregate race and coverage invocation (API 585.377s, WebSocket 419.454s, total statement coverage 62.4%); Security passed 10/10. Integration job 149961678027 failed in the fresh (264.30s) and offline-migrated-monitor (241.19s) Firefox scenarios; both reported generic WebDriver TimeoutError at different late commands. Quality Gate failed as a consequence. The previous head's hosted integration job 149937512170 passed in 338.798s with the same Firefox and geckodriver versions. An independent local merge resolution with equivalent browser history checks passed both real Firefox scenarios and the race-enabled E2E package in 502.744s; its test runner was not byte-identical to the published head.

The shared Node 240s run signal can abort any in-flight command; the timings and distinct late command locations are consistent with that deadline, not evidence of an individual browser command failure. A new local regression reproduced the indistinguishable global TimeoutError before the fix. Main integration added four real reload logins, each potentially requiring a fresh 30s TOTP period; the Node budget now reserves those four periods (360s total). The Go subprocess allows 420s including the existing 60s cleanup margin; the two sequential subprocesses plus protocol tests have a 16-minute package budget within the unchanged 20-minute job limit. Individual command timeouts, assertions, coverage, TOTP anti-replay behavior, real browser cases, and required gates remain intact. Global timeout diagnostics no longer masquerade as individual request timeouts; credentials remain redacted.

Local checks on the scoped test-only change: new diagnostic regression failed before the patch; all four driver tests and all 57 Node security tests passed afterward. Syntax checks, gofmt, actionlint, git diff --check and uncached default Go race-enabled E2E passed (19.502s; opt-in Firefox not run in that invocation). Product source is unchanged. The exact updated head still requires both hosted live Firefox scenarios and Quality Gate to pass; do not infer their success from the previous local merge resolution or the diagnostic regression. PR remains Draft, and independent approval is still required. Next: verify current head CI/Security, inspect any further timeout with the new diagnostic, and obtain independent review before merge.


## Continuation record — 2026-12-13 (PR #171)

### Current state

- The encrypted-bundle revision CAS, SQLite write guard, rollback fail-closed behavior, restore invalidation, authenticated revision endpoint, and Web reconciliation changes are carried by PR #171.
- Follow-up review fixes prevent an older asynchronous bundle response from replacing a newer in-memory session revision. Web room-key synchronization now retries transient transport/HTTP failures with bounded exponential backoff and retries reconciliation when browser connectivity returns. Deterministic authorization and validation failures are not retried.
- The live Firefox test proxy now exercises the ambiguous-commit edge case: it drops the committed bundle PUT response and the first authenticated recovery GET response. The client must recover without relying on another server event.
- PR #191 was merged to `main` and its legal-directory consolidation was integrated into this branch with a normal merge commit. The `CHANGELOG.md` conflict was resolved by preserving both the legal documentation entry and the cryptographic security entries.

### Verification evidence

- `go test -parallel=1 ./... -count=1 -timeout=360s`: PASS (21 packages). `go vet ./...`: PASS. Targeted race-enabled CAS/PQC store and API tests: PASS.
- Web `npm test`: PASS (86 Vitest files, 643 tests; 57 Node security tests). TypeScript, Next.js production build, license tests, and dependency audit: PASS; npm audit reported zero vulnerabilities. License collection: 13 browser packages, zero missing notices/metadata.
- Python repository policy/license tests: PASS (11 licensing, 11 Android notice collection, 17 OCI platform checks). Android strict dependency verification, lint, unit tests, and debug APK build: PASS. Linux `cargo test --locked`: PASS (8 unit tests and 1 CLI integration test).
- Forced uncached `HC_RUN_BROWSER_E2E=1 go test -race -count=1 -v -timeout=16m ./e2e`: PASS. Both Firefox scenarios passed the double-response-loss recovery case; MCP, Kanban, Web protocol, typing-indicator, and built-chunk tests passed. Edge browser smoke was skipped because `msedge.exe` is unavailable on the Linux host.
- GitHub CI on the previous PR head `38dd06c` passed `CI / quality-gate`, including Go, Web, Android, Windows, Linux, container scan, and server/Web integration. The Security workflow on that previous head failed only at Android license dependency resolution because Maven Central returned HTTP 429. This is an external registry rate limit; the new merge-synced head still requires its own remote checks.

### Next action

Push the merge-synced PR branch as a fast-forward to `github/fix/bundle-revision-cas`, verify the PR head SHA, and wait for the required `CI / quality-gate` and `Security / security-gate` checks on that exact commit. If Maven Central again returns HTTP 429, rerun the failed security job; do not bypass the gate. Re-fetch all PR review threads and merge PR #171 only after all required checks pass and no unresolved review requests remain. Then proceed to the next open PR, starting with the Windows DPAPI review.
