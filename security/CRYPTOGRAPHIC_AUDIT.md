# HyperCord Cryptographic Audit

**Assessment date:** 2026-12-10
**Scope:** Go cryptographic primitives and persistence, room-key distribution/rotation, PQC enrollment, and the web client registration and synchronization paths.

## Executive summary

The X25519 + ML-KEM-1024 hybrid envelope implementation has cross-language wire-compatibility tests. This change set hardens the server-side room-key lifecycle: new epoch transitions are atomic, recipient snapshots are checked (non-E2EE bots are excluded from key recipients), committed grants are immutable, PQC downgrade attempts are rejected, and PQC public-key registration is coupled atomically to the encrypted bundle that carries the private seed.

The system is **not yet server-blind E2EE for normal web accounts**. The current web registration path still creates bundle v1 and stores a server-held `sync_key`. The server can therefore decrypt those bundles, including X25519 and ML-KEM private seeds. Hybrid room-key envelopes do not remove that trust in the server.

The new `hc-seal-v3` format closes envelope context substitution for new grants. Epoch transitions now require an administrator Ed25519 signature, and clients verify the published proof and their own envelope hash before unsealing. The remaining trust-boundary gaps are the unauthenticated account-key directory and standalone historical grants, which are not yet covered by signed grant proofs.

## Findings

### H-01 — Web bundle v1 leaves private identity and ML-KEM seeds decryptable by the server

**Severity:** High
**Status:** Open; accurately documented, not fixed in this change set.

The web registration path creates a random bundle key and submits it as `sync_key` with `bundle_version=1`. The server stores that key and returns it during legacy login; the client uses it in `decryptLegacyLoginBundle`. `deriveKekFromPassword` exists in the web crypto module but is not wired into the registration/login flow.

**Impact:** A compromise of the HyperCord server or its database can expose the X25519 identity private seed and ML-KEM private seed for bundle-v1 accounts. An attacker with those seeds and stored envelopes can recover the corresponding room keys. The current implementation must not be described as server-blind or zero-knowledge for ordinary web accounts.

**Required remediation:** Complete the bundle-v2 client flow: client-held KEK derivation, registration and login UX, recovery mechanism, migration of existing accounts, and real browser E2E tests. Do not silently upgrade existing users without a recoverable client-held key.

### C-01 — Decrypted session and private keys were persisted in localStorage

**Severity:** Critical
**Status:** Fixed in this change set.

`persistSession` serialized the full `SessionData` object to `hc_web_session`, including the bearer token, decrypted `bundle`, `identity_seed`, `auth_seed`, `mlkem_seed`, room keys, and `kekB64`.

**Impact:** Any script executing in the origin, browser-profile data extraction, or a local profile backup could obtain long-lived private key material directly without first invoking the crypto code.

**Remediation implemented:** Web sessions are now memory-only. `persistSession` no longer writes session objects to browser storage. Startup removes and revokes a legacy persisted session from older builds. Only the non-secret per-tab device ID remains in `sessionStorage`. A full page reload requires a fresh TOTP login.

**Residual risk:** Active same-origin XSS can still access keys and tokens while the session is live. The change removes persistent at-rest exposure; it does not replace CSP/Trusted Types, dependency integrity, or a client-held bundle-v2 KEK.

### M-04 — Plaintext drafts, sent history, and queued message text were persisted in localStorage

**Severity:** Medium
**Status:** Fixed in this change set.

The composer stored channel drafts and sent-message history in localStorage. The pending outbox also serialized the plaintext message `text` and `reply_to` alongside its encrypted ciphertext.

**Impact:** Browser-profile extraction or same-origin script execution could read unsent drafts and queued message contents without decrypting the room-key ciphertext.

**Remediation implemented:** Drafts and sent history are now tab-memory only. The persisted outbox contains only ciphertext, nonce, and delivery metadata; restored messages are decrypted in memory using the active room key. Startup removes legacy plaintext drafts/history and sanitizes old outbox records, preserving only valid encrypted payloads.

**Residual risk:** Outbox metadata (channel ID, sender ID, timestamps, message ID and epoch) remains visible at rest. The ciphertext remains confidential while room keys are not exposed.

### H-02 — Room-key envelopes lack epoch and recipient context binding

**Severity:** High
**Status:** Resolved for all new grants by `hc-seal-v3`; legacy/bootstrap formats remain.

The v1 XChaCha20-Poly1305 envelope has no AEAD associated data. The v2 AES-256-GCM envelope authenticates a salt derived from the ephemeral X25519 public key and ML-KEM ciphertext hash, but does not bind the envelope to room scope, epoch, recipient type, or recipient ID.

**Remediation implemented:** `hc-seal-v3` uses a canonical, domain-separated transcript in both HKDF-SHA-384 info and AES-256-GCM AAD. The transcript binds algorithm, room scope, epoch, recipient type, and recipient ID. Go and Web reject context mismatches during unseal; the server validates the embedded context against the actual database recipient row. New rotations and historical grants accept v3 only. v1/v2 remain decrypt-only for existing rows; `/api/setup` retains a v1 bootstrap envelope because the server-generated user ID is not yet known to the client when it seals the initial key.

**Residual limitation:** Legacy v1/v2 and bootstrap envelopes are not cryptographically context-bound. They remain a migration/rekey concern and must not be described as replay-resistant.

### H-03 — Epoch transition proof still depends on an unauthenticated account-key directory

**Severity:** Medium–High
**Status:** Partially mitigated; cryptographic signing and client verification implemented, trust-anchor limitation remains.

Every new atomic epoch transition now requires an Ed25519 signature made with the administrator's `auth_seed`. The canonical transcript binds room scope, transition ID, actor user ID, previous/new epoch, and every user/MCP grant in the request, including historical grants. Each entry binds its grant epoch, recipient type/ID, and SHA-256 of the exact envelope bytes. The server verifies the signature against the actor's stored `auth_pubkey` before committing.

The server stores the signature, actor public key, transition hash, and per-recipient envelope hashes. `GET /api/room/keys` exposes the commit proofs. The web client verifies the transcript signature and checks the exact envelope hash for its own recipient before unsealing. The current client's own public key is derived locally from its bundle; other administrators' expected keys and roles are taken from the member directory. The proof's embedded key must match that expected key, and conflicting valid attestations for the same user/epoch/envelope slot are rejected. A signed commit published by the server requires a matching recipient proof; an omitted recipient proof is rejected. Legacy commit rows with empty signatures remain on the compatibility path.

This is not an independent trust anchor for other administrators: the member directory and commit proof are both delivered by the same server. A malicious server can replace another administrator's directory key and the proof key/signature together. It can also suppress an entire proof record, and a first-contact client has no prior commitment to detect that omission. The implementation prevents internally inconsistent proofs and downgrade within a published signed commit, but it does not establish malicious-server integrity.

**Residual impact:** The member directory is not yet authenticated. A malicious server able to replace another administrator's `auth_pubkey` can replace the proof key and signature together. This is the key-authentication problem tracked separately in H-04. A server can also suppress a complete proof record on first contact; without a pinned prior commit or transparency log, the client cannot prove that the record is missing. Standalone historical grants issued after an epoch commit are not covered by the transition signature; see M-05.

**Required remediation:** Sign account key records and establish TOFU/key transparency or another independently authenticated trust anchor. Add signed, verifiable grant batches for standalone late-joiner historical grants. Until then, do not claim complete malicious-server integrity.

### H-04 — Recipient identity/PQC public-key records are not self-authenticating

**Severity:** High
**Status:** Open.

The server distributes `identity_pubkey` and `pqc_kem_pubkey` from database records, but the client does not verify an Ed25519 signature binding those public keys to the account identity. `hc-seal-v3` authenticates the recipient ID in the envelope; it does not prove that the public key supplied for that ID belongs to that account.

**Impact:** A database writer or malicious server can substitute an attacker-controlled recipient public key before a room-key grant. The administrator's client can then create a perfectly context-bound envelope for the attacker key. This is a key-substitution/MITM risk and is not solved by AEAD context binding.

**Required remediation:** Sign a canonical account key record with the account's Ed25519 authentication key, binding user ID, X25519 identity key, ML-KEM key (or explicit absence), algorithm/capability version, and key generation. Clients must verify the signature before sealing. Add TOFU/key-transparency or another authenticated pinning mechanism so a server cannot silently replace the account's Ed25519 verification key itself.

### M-01 — MCP credentials do not have ML-KEM recipient keys

**Severity:** Medium
**Status:** Open; documented limitation.

`mcp_api_keys` currently stores a 32-byte X25519 `e2ee_pubkey` but no ML-KEM-1024 public key or corresponding private-seed provisioning contract. MCP credential room-key envelopes now use context-bound classical `hc-seal-v3`, not PQC hybrid mode.

**Required remediation:** Add an ML-KEM public-key field and a client-side private-seed provisioning/recovery flow for MCP credentials. Until then, describe MCP key wrapping as classical X25519 v3 without post-quantum protection.

### M-02 — Legacy epochs have no verifiable recipient snapshot

**Severity:** Medium
**Status:** Partially mitigated; legacy limitation remains.

Epochs created before `room_key_epoch_commits` and `room_key_epoch_recipients` were introduced have no authoritative recipient snapshot. Their original recipient sets cannot be reconstructed reliably. The monotonic `room_key_recipient_sequence` ledger makes new transitions and late-joiner classification deterministic, including users created in the same Unix second, but cannot retroactively prove legacy membership order.

**Required remediation:** Treat the first new atomic transition as the verified boundary. Preserve existing legacy keys for compatibility, but do not claim full snapshot integrity for pre-ledger epochs. A controlled rekey/migration can eventually retire legacy epochs.

### M-05 — Standalone historical grants are not covered by an administrator signature

**Severity:** Medium
**Status:** Open.

When a user joins after an epoch has already been committed, the administrator can issue historical room-key grants through `POST /api/room/keys` without a `transition` object. These grants are immutable and server-side admin authority is rechecked transactionally, but the batch itself has no Ed25519 signature or client-verifiable grant proof.

**Impact:** The server can alter or fabricate a late-joiner grant without invalidating a client-verifiable administrator signature. `hc-seal-v3` still prevents moving the envelope to another user or epoch, but does not prove that the administrator authorized this grant.

**Current client behavior:** For an epoch whose signed commit proof is published, the Web client now rejects a standalone historical grant unless the recipient/envelope pair is also covered by a valid signed transition proof. Legacy commit rows with empty signatures remain on the compatibility path. The existing standalone user, bot, and MCP grant endpoints still create unsigned batches, so grants for signed epochs are not usable through those paths until signed historical batches are implemented.

**Required remediation:** Add a signed historical-grant batch transcript binding grant-batch ID, actor, recipient type/IDs, epochs, and envelope hashes. Persist and return the proof, and require clients to verify it before accepting newly granted historical keys. Preserve unsigned legacy grants only as an explicitly identified compatibility path.

### M-03 — ML-KEM public-key rotation has no explicit protocol

**Severity:** Medium
**Status:** Partially mitigated.

PQC public-key registration is now immutable and idempotent. Replacing an existing ML-KEM public key is rejected because there is no dual-key transition, seed backup, recipient rewrapping, or revocation protocol.

**Required remediation:** Design an explicit key-rotation procedure with authenticated dual-key overlap, rewrapping of retained room-key epochs, recovery verification, and revocation of the old public key.

## Implemented hardening in this change set

- Atomic room-key epoch transition across human and active E2EE MCP recipients.
- Exact recipient-set validation against active users and active MCP credentials.
- Monotonic recipient sequence snapshots, avoiding second-resolution timestamp ambiguity.
- Idempotent exact retries; conflicting material for an already committed epoch returns HTTP 409.
- Mandatory administrator Ed25519 signatures for new epoch transitions, covering the complete user/MCP recipient set and all historical envelopes bundled into the transition.
- Persisted transition proof entries and `GET /api/room/keys` proof distribution; the web client checks the signature against the expected actor key supplied by its local bundle/member directory, verifies the exact envelope hash before unsealing grants from published signed commits, rejects missing recipient proofs for those commits, and fails closed on conflicting valid attestations.
- Transaction rollback if any recipient grant fails.
- Verification of committed recipient rows before returning idempotent success.
- Append-only historical grants, with committed-snapshot protection and active-admin revalidation inside the transaction.
- Server-side envelope shape validation, including ML-KEM ciphertext, nonce, ciphertext and X25519 low-order-point checks; low-order recipient keys are rejected at human registration, bot create/update, and MCP-key creation, with defense-in-depth checks during transitions.
- Context-bound `hc-seal-v3` for every new room-key rotation and historical grant, with recipient capability enforcement (hybrid v3 for PQC users, classical v3 for non-PQC users and MCP credentials).
- Go/Web cross-language v3 wire fixtures: each implementation successfully decrypts envelopes produced by both implementations; canonical AAD byte vector is checked in both test suites.
- Fail-closed handling for explicit envelope versions `0` and `null` in addition to unknown future versions.
- PQC downgrade rejection for recipients with a registered ML-KEM public key.
- Atomic registration of the ML-KEM public key and encrypted bundle containing its private seed; public-key replacement is rejected. Lost/failed PUT responses are reconciled against both the registered public key and the SHA-256 digest/version of the exact stored encrypted bundle, not the public key alone.
- Client-side verification that the local ML-KEM seed derives the public key registered by the server.
- Memory-only web sessions; legacy plaintext session records are revoked and removed on startup.
- Memory-only drafts/sent history and ciphertext-only persisted outbox; legacy plaintext chat data is scrubbed on startup.
- Explicit handling of late joiners and same-second user/MCP credential creation.

## Verification performed

- Full Go suite: `go test ./...` — passed.
- Full Go `go vet ./...` — passed.
- Race-enabled targeted tests for room-key transitions, recipient-sequence migrations, envelope context binding, and poisoning regressions — passed.
- Web TypeScript typecheck — passed.
- Full web Vitest and Node security test suites — passed, including session-storage and encrypted-outbox regressions.
- Cross-language canonical epoch-transition signature vector, missing/untrusted actor-key rejection, conflicting-valid-proof rejection, and signed-commit missing-recipient-proof rejection — passed.
- Web production build — passed.
- Go `GODEBUG=fips140=on` targeted E2EE tests — passed; `GODEBUG=fips140=only` incompatibility with current X25519/GCM/legacy ChaCha usage was reproduced and documented.
- Existing v1/v2 and new hc-seal-v3 cross-language wire-interop tests — passed; both Go and Web decrypt the Go-produced and Web-produced v3 fixtures.

## FIPS 140-3 runtime mode assessment

The server now reports both `fips140_enabled` and `fips140_enforced`. `GODEBUG=fips140=on` was exercised against the targeted Go E2EE tests and passed. `GODEBUG=fips140=only` is not a supported HyperCord runtime profile: strict mode rejects X25519, the current arbitrary-IV AES-GCM API, and legacy ChaCha20-Poly1305 operations. The strict-only test run failed at those explicit algorithm/API boundaries; the test harness no longer panics when the GCM constructor returns an error.

These flags report the Go Cryptographic Module runtime state only. They do not certify HyperCord as a FIPS 140-3 validated product, and they do not cover the browser's Noble/WebCrypto cryptography. Do not market the product as FIPS 140-3 validated based on these status fields.

## Release constraints

1. Do not claim server-blind E2EE for bundle-v1 web accounts.
2. Do not claim PQC protection for MCP credentials until ML-KEM provisioning exists.
3. Do not claim replay resistance for legacy v1/v2 or `/api/setup` bootstrap envelopes; all new grants use context-bound v3.
4. Do not claim complete malicious-server integrity for epoch transitions until administrator key records have an authenticated trust anchor and standalone historical grants have signed proofs.
5. Do not claim recipient-key authenticity against a malicious server until clients verify signed key records and an authenticated key-transparency/pinning mechanism exists.
