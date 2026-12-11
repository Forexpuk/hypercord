# Cryptographic hardening — 2026-12-10

This continuation hardens the existing signed account-key-record and bot-attestation protocol.

## Changes

- Browser TOFU pin updates now use a same-origin Web Lock around the complete localStorage read/check/write sequence. Stale tabs cannot overwrite a generation-2 pin with generation 1. Browsers without `navigator.locks` fail closed rather than silently reverting to an unsafe read-modify-write path.
- Initial account creation validates the self-signed Ed25519 account key record before inserting the user.
- ML-KEM-1024 registration re-verifies the stored generation-1 signature, the proposed generation-2 signature, and signer identity inside the SQLite transaction that updates the public key and encrypted bundle. Exact concurrent retries remain idempotent.
- Bot key attestation and identity-key mutation are covered by a concurrency regression test. Exactly one conflicting operation may win; the persisted bot record must match the persisted identity key.
- Shared cross-runtime vectors pin the exact Go/TypeScript Ed25519 signatures for generation 1, generation 2 including the ML-KEM-1024 public key, and owner-attested E2EE bot keys.
- The Firefox live-browser runner now uses an ephemeral loopback proxy to expose login tokens only to the Node test harness. Tokens are held in memory and never persisted in browser storage or test files. The runner explicitly re-authenticates after reloads because production sessions are memory-only.

## Verification

The full Web typecheck, 596 Vitest tests, 55 Node security tests, and production build passed. Targeted Go E2EE/store/API tests and targeted race tests passed. The default parallel full Go race suite timed out after ten minutes in WebSocket/SFU integration tests; both timing-out tests passed individually under the race detector. The serial all-packages run passed every package through `internal/whiteboard`; the remote shell process lifetime interrupted it during `internal/ws`, which then passed as a separate full package race run in 759.763 seconds. The `internal/localization` package also passed separately in 1.028 seconds. All Go packages therefore have race-detector coverage in split runs, with no race warning observed; only a single aggregate invocation remains unverified.

The live Firefox generation-2 ML-KEM enrollment assertion is being added to the existing multi-device browser flow and must pass before the next PR is created.
- The legacy `SetUserKeyRecord` generation-2 migration path now verifies the existing generation-1 self-signature before replacing it. A missing legacy signer is inferred/backfilled only after cryptographic verification, and the conditional SQL update includes the previous signer value. A forged-previous-record regression test rejects the upgrade.

## Subsequent verification — 2026-12-11

- Signed standalone historical room-key grants are atomic, recipient-scoped, and client-verifiable; pre-existing unbatched rows remain an explicit legacy exception.
- Public X25519 input validation is shared through the permitted SDK namespace without weakening the original E2EE checks. CI includes the SDK package in race-enabled coverage; the architecture baseline was not expanded.
- After recipient-scope hardening: all 19 original Go packages passed in split uncached runs, Go vet passed, Web typecheck and 597 Vitest/55 Node security tests passed, the production build passed, and real Firefox client-flow wire interoperability and both live-app scenarios passed. The SDK extraction was followed by passing SDK/E2EE race tests, Store/MCP/API package tests, Go vet, formatting, architecture checks, actionlint and four binary builds. Gitleaks found no leaks in changed source/document files. The live-app binary was compiled before that extraction. Full race coverage on the latest tree remains incomplete until all split group exit results are available; earlier historical race results are not a pass for this tree.

### Full split verification and secret-scan policy review

- Split race coverage completed for all 20 Go packages; all 137 API and 80 WebSocket top-level tests passed in 16 disjoint groups. The single aggregate ten-minute invocation remains unverified.
- Narrowed branch-introduced Gitleaks allowlists to the exact public fixture/algorithm values, intended paths, and rule. New real-scanner regression failed before the fix and passed afterward; 3/3 policy/baseline tests pass. No baseline expansion. Gitleaks scan of 108 changed files and five branch commits found no leaks.
- Aligned README, SPEC and audit with the implemented signed historical-grant batch contract and its legacy limitations.
