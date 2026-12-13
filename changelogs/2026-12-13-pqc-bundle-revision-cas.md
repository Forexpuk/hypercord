# PQC enrollment uses encrypted-bundle revision CAS — 2026-12-13

## Reason

A client can load and unlock an encrypted bundle, then another session can save a newer bundle before the first client completes ML-KEM enrollment. Without checking the source revision inside the registration transaction, the older client could replace the newer ciphertext while adding the PQC seed.

## Server changes

- `RegisterUserPQCKeyAndBundle` requires `expectedBundleRevision` and checks it against `bundle_revision` inside the same SQLite transaction that verifies the generation-1 record, verifies the generation-2 record and writes the PQC public key + encrypted bundle.
- Ordinary bundle updates and PQC enrollment create a one-shot authorization row containing the exact expected revision. A SQLite BEFORE trigger rejects bundle/key mutations unless this row exists and the revision advances exactly once; an AFTER trigger consumes the permit.
- The persistent guard blocks legacy application images that ignore `expected_bundle_revision`, including images that increment the revision without checking the client's expected value. Revision rollback and non-unit jumps are rejected.
- Startup compares exact trigger definitions. If a trigger is absent or altered, the migration increments all user revisions and reinstalls the guards before serving traffic, invalidating snapshots that may have been used by a legacy image.
- A stale first enrollment returns `ErrConflict` and the current revision; the HTTP API returns 409 with `bundle_revision`.
- New user/MCP message writes are also checked against the maximum committed room-key epoch inside the message-storage transaction. A newly submitted stale/future epoch is rejected with WebSocket `msg.rejected` / `stale_key_epoch`; an exact retry of a message already committed before rotation remains idempotent. This prevents a just-joined member who received historical keys from decrypting a newly sent message encrypted with an old epoch.
- `GET /api/users/me/pqc-key` now reports the current `bundle_revision`; successful PUT reports the committed revision.
- An exact retry is read-only idempotent success when the public key, encrypted bundle, version, current restore generation and signature match. The store checks the generation inside the transaction before considering the idempotent path, so a pre-restore exact retry is rejected even when the restored public key and ciphertext match. A current-generation retry may use the source revision from the original request but cannot overwrite a newer bundle or increment the revision twice.

## Web changes

- Login unlock returns the server's bundle revision and restore generation and stores both in the in-memory session.
- Legacy v1→v2 migration sends its source revision and reconciles a lost response only when the exact ciphertext was committed.
- Ordinary room-key bundle updates use revision CAS with bounded reconciliation. On conflict or an ambiguous transport/5xx failure, the client reloads the authenticated latest snapshot, verifies unchanged account identity, merges only newly granted room keys and retries against the latest revision. If the original write committed but its response was lost, the client recognizes the already-committed delta and does not issue a duplicate write. Concurrent ML-KEM enrollment is preserved when a room-key update rebases.
- PQC enrollment sends the source revision and restore generation. Before the first write, the client verifies that the authenticated snapshot still contains every room key accepted by the active session. If another session advanced the bundle, the client verifies that account identity keys and accepted room keys are unchanged, rebases only the ML-KEM seed onto the latest decrypted bundle, and retries once. A changed identity key, missing room key or conflicting ML-KEM seed fails closed.
- If the server rejects an outbox message for `stale_key_epoch`, Web syncs the latest signed room-key grants, decrypts the pending ciphertext with its original epoch key, and re-encrypts the original message body under the newest locally verified epoch before retrying. The outbox remains ciphertext-only; unavailable keys leave the message failed rather than falling back to an old epoch.
- Lost/failed PQC PUT responses are reconciled by verifying the immutable public key, bundle version, key generation, exact key-record signature and an advanced server revision in the same restore generation, then fetching the authenticated latest bundle and decrypting it to confirm the matching private seed and preservation of all room keys from the registration snapshot. This allows a concurrent room-key update without accepting an unrelated PQC enrollment. Both room-key saves and PQC enrollment install a result only when its revision is strictly newer than the active in-memory session; session refs are updated synchronously with React state to prevent delayed completions from rolling local state backwards.

## Verification

- Store stale-revision regression confirms an outdated PQC request cannot overwrite an intervening bundle update.
- HTTP E2E uses two distinct device sessions that read the same revision, races their writes, requires exactly one commit and one 409, then verifies the losing device can reload and rebase against the winning revision.
- Race-enabled store test passes concurrent exact-payload retries and increments `bundle_revision` exactly once: `go test -race ./internal/store -run '^TestRegisterUserPQCKeyAndBundleVerifiesSignaturesAndSerializesRetries$' -count=1`.
- Race-enabled API E2E covers stale PQC 409, current-revision response, unchanged stored state, successful rebased retry, exact idempotent retry and immutable-key rejection: `go test -race ./internal/api -run '^TestPQCRegistrationIsImmutableAndReadable$' -count=1`. It also simulates a restore with the same stored PQC public key and ciphertext and verifies that the old generation's exact retry returns 409 while a current-generation retry remains idempotent.
- Final local run after the restore-generation retry guard: full `TMPDIR=/dev/shm go test -parallel=1 ./... -count=1 -timeout=360s`, `go vet ./...`, and `gofmt -l .` passed; targeted race-enabled Store and API regressions passed.
- Existing bundle-update HTTP revision-CAS E2E and the new two-device concurrent HTTP CAS/rebase E2E pass; `go vet ./internal/store ./internal/api` passes.
- Offline restore maintenance command runs the normal schema migration/guard repair and then invalidates all revisions, including on backups that already contain valid triggers.
- Web TypeScript typecheck passes.
- `src/lib/bundle-cas.test.ts`: 12/12 pass, including concurrent two-device writes, stale completion suppression, authenticated conflict rebase, ML-KEM seed preservation, invalid epoch rejection, and commit-with-lost-response recovery.
- All 57 web Node security checks pass.
- `src/lib/auth-bundle.test.ts`: 6/6 pass, including revision propagation and lost-response reconciliation.
- Store regression `TestInsertMessageRequiresCurrentRoomKeyEpoch` passes: stale new messages are rejected, current-epoch messages succeed, exact pre-rotation retries remain idempotent, and conflicting retries remain rejected. Web `useOutboxAndSync` regression covers decrypt/re-encrypt preservation of message body and outbox ownership.
- Production Next.js build passes.
- `npm run test:e2e:client-flows`: Firefox PASS, 178 browser checks.
- Live Go server + real Firefox with upstream HTTP response-loss injection: `fresh` PASS (237.9s), `offline-migrated-monitor` PASS (245.77s), and a separate uncached run against the current production Web build PASS (239.30s). Both bundle PUT and PQC enrollment commits deliberately lose their HTTP responses; the test verifies authenticated reconciliation, both independent accounts persisting/installing the new epoch, bidirectional message decryption, reload/re-authentication, key rotation and multi-device recovery.
- Full Go module `TMPDIR=/dev/shm go test -parallel=1 ./... -count=1 -timeout=360s` and `go vet ./...` pass.
- Race-enabled CAS/PQC regressions pass: store package targeted tests (4.606s) and API package targeted tests (3.975s). A full local API race-package attempt exceeded its explicit 6-minute test timeout in the existing `TestMCPWebSocketReactionTodoCommitAuthority` while modernc SQLite parsed the test schema; no assertion failure was reported. The hosted `Server / Go` race suite remains a mandatory pre-merge gate.
- Full Web suite passes: 85 test files / 627 tests; 57 Node security checks pass; Web TypeScript typecheck passes; focused CAS/auth/outbox tests pass (22/22).
- Current Next.js production build and static export pass; the packaged font OFL notice is present. `gitleaks dir --no-banner --redact .` reports no leaks.
- Browser verification used real Firefox. Edge-specific smoke coverage was unavailable on the Linux host because Microsoft Edge is not installed.

## Compatibility

PQC enrollment and CAS-aware encrypted-bundle updates require both `expected_bundle_revision` and `expected_bundle_revision_generation`; revisionless bundle PUTs remain accepted for older clients and are serialized against the current database revision, but they do not receive stale-client protection. Old application images are blocked by the persistent SQLite trigger because they cannot create the transaction-scoped authorization permit. Public prelogin keeps its encrypted-bundle fields but no longer reveals the write revision; authenticated clients use `GET /api/users/me/bundle`, which advertises `bundle_cas_version=2` and the current restore generation. After a database restore, Operations must stop the service and run `hypercord-server --invalidate-bundle-revisions-after-restore` from a CAS-aware image before resuming traffic.
