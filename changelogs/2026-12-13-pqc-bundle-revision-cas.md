# PQC enrollment uses encrypted-bundle revision CAS — 2026-12-13

## Reason

A client can load and unlock an encrypted bundle, then another session can save a newer bundle before the first client completes ML-KEM enrollment. Without checking the source revision inside the registration transaction, the older client could replace the newer ciphertext while adding the PQC seed.

## Server changes

- `RegisterUserPQCKeyAndBundle` now requires `expectedBundleRevision` and checks it against `bundle_revision` inside the same SQLite transaction that verifies the generation-1 record, verifies the generation-2 record and writes the PQC public key + encrypted bundle.
- The update statement includes the expected revision in its `WHERE` clause and increments `bundle_revision` atomically.
- A stale first enrollment returns `ErrConflict` and the current revision; the HTTP API returns 409 with `bundle_revision`.
- `GET /api/users/me/pqc-key` now reports the current `bundle_revision`; successful PUT reports the committed revision.
- An exact retry is read-only idempotent success when the public key, encrypted bundle, version, generation and signature match. It may use the source revision from the original request but cannot overwrite a newer bundle or increment the revision twice.

## Web changes

- Login unlock returns the server's bundle revision and stores it in the in-memory session.
- Legacy v1→v2 migration sends its source revision and reconciles a lost response only when the exact ciphertext was committed.
- Ordinary room-key bundle updates use revision CAS. On conflict, the client reloads and decrypts the latest bundle, verifies unchanged account key material, merges only newly granted room keys, and retries once against the latest revision. It never writes stale bundle contents over a newer server snapshot.
- PQC enrollment sends the source revision. If another session advanced the bundle, the client verifies that account identity keys are unchanged, rebases only the ML-KEM seed onto the latest decrypted bundle, and retries once. A changed identity key or conflicting ML-KEM seed fails closed.
- Lost/failed PUT responses are reconciled against the exact server-reported ciphertext hash, signature, public key and revision before local session state is advanced.

## Verification

- Store stale-revision regression confirms an outdated PQC request cannot overwrite an intervening bundle update.
- Race-enabled store test passes concurrent exact-payload retries and increments `bundle_revision` exactly once: `go test -race ./internal/store -run '^TestRegisterUserPQCKeyAndBundleVerifiesSignaturesAndSerializesRetries$' -count=1`.
- Race-enabled API E2E covers stale PQC 409, current-revision response, unchanged stored state, successful rebased retry, exact idempotent retry and immutable-key rejection: `go test -race ./internal/api -run '^TestPQCRegistrationIsImmutableAndReadable$' -count=1`.
- Existing bundle-update HTTP revision-CAS E2E passes; `go vet ./internal/store ./internal/api` passes.
- Web TypeScript typecheck passes.
- All 57 web unit/security tests pass.
- `src/lib/auth-bundle.test.ts`: 5/5 pass, including revision propagation and lost-response reconciliation.
- Production Next.js build passes.

## Compatibility

PQC enrollment now requires `expected_bundle_revision`; clients that omit it receive HTTP 409 and must refresh their encrypted bundle. Existing `GET /api/users/me/pqc-key` consumers remain compatible with the additional response field. The general bundle update endpoint retains its existing optional expected-revision field for older non-PQC clients, while current Web writes always supply it.
