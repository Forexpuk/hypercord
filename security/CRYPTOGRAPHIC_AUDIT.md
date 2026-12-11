# HyperCord Cryptographic Audit

**Assessment date:** 2026-12-10
**Scope:** Go cryptographic primitives and persistence, room-key distribution/rotation, PQC enrollment, and the web client registration and synchronization paths.

## Executive summary

The X25519 + ML-KEM-1024 hybrid envelope implementation has cross-language wire-compatibility tests. This change set hardens the server-side room-key lifecycle: new epoch transitions are atomic, recipient snapshots are checked (non-E2EE bots are excluded; E2EE bots require owner-signed records backed by the owner's verified human account record), committed grants are immutable, PQC downgrade attempts are rejected, and PQC public-key registration is coupled atomically to the encrypted bundle that carries the private seed.

New web registrations and initial setup now use bundle v2: the client derives the bundle KEK with Argon2id and sends only the salt and encrypted bundle. Existing v1 web accounts migrate on their first successful TOTP or Passkey login: the client decrypts the legacy bundle, derives a new KEK locally, re-encrypts it, and the server atomically clears `sync_key`. The server remains able to decrypt legacy v1 accounts that have not logged in and migrated. This protects bundle contents at rest from a database-only compromise; it does not protect against a malicious web origin that can serve modified JavaScript and capture the passphrase.

The new `hc-seal-v3` format closes envelope context substitution for new grants. Epoch transitions require an administrator Ed25519 signature, and clients verify the published proof and their own envelope hash before unsealing. Human account identity/PQC keys now have client-signed key records and per-browser TOFU pins. Voice media-key distribution now uses per-recipient signed v3 envelopes, binds the channel/epoch/user/device tuple, enforces the elected E2EE leader, and requires hybrid wrapping for PQC-enrolled recipients. The remaining trust-boundary gaps are first-contact trust/key transparency, server-controlled role metadata, MCP recipient-key authentication, and pre-existing unbatched historical grants that have no retroactive signature.

## Findings

### H-01 — Legacy bundle v1 leaves private identity and ML-KEM seeds decryptable by the server

**Severity:** High
**Status:** Mitigated for new and migrated Web accounts; legacy rollout remains.

New Web registration and initial setup derive a 32-byte KEK locally with Argon2id (64 MiB, 3 iterations, parallelism 1, random 16-byte salt) and submit `bundle_version=2`, `kdf_salt`, and the encrypted bundle. They do not submit `sync_key`. TOTP and Passkey login both derive the KEK in the browser and decrypt v2 locally. A v1 account is migrated during its first successful login: the client decrypts the v1 bundle using the legacy server-held key, derives a new KEK from the user-entered encryption password, encrypts the bundle, and sends a one-way v1-to-v2 update. The server stores the new salt and ciphertext and clears `sync_key` in the same SQL update. Subsequent v2 bundle updates retain the original salt; downgrades are rejected. If a migration response is lost, the client reconciles against the exact ciphertext, salt, and version before treating it as successful.

**Residual impact:** Accounts that have not logged in since this change remain v1 and server-decryptable. A database-only compromise can still expose their private seeds and room keys. A malicious server capable of serving modified same-origin JavaScript can capture the encryption password during login; this design is not an independently verifiable malicious-server-resistant Web client. Password loss is unrecoverable because the server does not retain a KEK or recovery copy. Weak user passwords remain subject to offline guessing against the encrypted bundle.

**Required remediation:** Track remaining v1 accounts and require/complete migration before claiming server-blind bundle storage for the entire deployment. Provide an independently authenticated client distribution path before making claims against an actively malicious server. Design a user-controlled recovery mechanism only if it does not reintroduce a server-held decryption secret.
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
**Status:** Resolved for all new Web grants and bundle-v2 setup bootstrap by `hc-seal-v3`; previously stored legacy envelopes remain decrypt-only.

The v1 XChaCha20-Poly1305 envelope has no AEAD associated data. The v2 AES-256-GCM envelope authenticates a salt derived from the ephemeral X25519 public key and ML-KEM ciphertext hash, but does not bind the envelope to room scope, epoch, recipient type, or recipient ID.

**Remediation implemented:** `hc-seal-v3` uses a canonical, domain-separated transcript in both HKDF-SHA-384 info and AES-256-GCM AAD. The transcript binds algorithm, room scope, epoch, recipient type, and recipient ID. Go and Web reject context mismatches during unseal; the server validates the embedded context against the actual database recipient row. New rotations and historical grants accept v3 only. The Web client now chooses the account UUID before setup, so the initial room-key envelope is also sealed as v3 with the correct global-room/epoch-1/user-ID context. The server validates that context before creating the account. v1/v2 remain decrypt-only for previously stored rows; bundle-v1 compatibility is retained for old clients but is not used by the current Web setup flow.

**Residual limitation:** Previously stored v1/v2 envelopes are not cryptographically context-bound. They remain a migration/rekey concern and must not be described as replay-resistant.

### H-03 — Epoch transition proof still depends on first-contact account-key trust and server-controlled roles

**Severity:** Medium–High
**Status:** Partially mitigated; cryptographic signing and client verification implemented, trust-anchor limitation remains.

Every new atomic epoch transition now requires an Ed25519 signature made with the administrator's `auth_seed`. The canonical transcript binds room scope, transition ID, actor user ID, previous/new epoch, and every user/MCP grant in the request, including historical grants. Each entry binds its grant epoch, recipient type/ID, and SHA-256 of the exact envelope bytes. The server verifies the signature against the actor's stored `auth_pubkey` before committing.

The server stores the signature, actor public key, transition hash, and per-recipient envelope hashes. `GET /api/room/keys` exposes the commit proofs. The web client verifies the transcript signature and checks the exact envelope hash for its own recipient before unsealing. The current client's own public key is derived locally from its bundle. Other human administrators' expected keys are verified against self-signed account key records and pinned on first observation in browser storage before they are used to verify epoch proofs. The proof's embedded key must match that expected key, and conflicting valid attestations for the same user/epoch/envelope slot are rejected. Role metadata is still taken from the server member directory and is not independently attested. A signed commit published by the server requires a matching recipient proof; an omitted recipient proof is rejected. Legacy commit rows with empty signatures remain on the compatibility path.

The signed record plus TOFU pin is not an independent trust anchor on first contact: the member directory and commit proof are both delivered by the same server. A malicious server can replace another administrator's auth key and its self-signature together before the browser pins it, or if the local pin store is cleared/modified. It can also suppress an entire proof record, and a first-contact client has no prior commitment to detect that omission. The implementation prevents internally inconsistent proofs and later key substitution on a pinned browser, but it does not establish full malicious-server integrity.

**Residual impact:** Human administrator auth keys now have self-signed records and browser-local TOFU pins, but first-contact replacement and pin-store tampering/clearing remain possible. Role metadata is not covered by a separately authorized role-change record. A server can also suppress a complete proof record on first contact; without a pinned prior commit or transparency log, the client cannot prove that the record is missing. Standalone historical grants issued after an epoch commit are covered by a separate signed grant-batch proof for all new writes. Pre-existing unbatched rows remain a compatibility limitation; see M-05.

**Required remediation:** Add an independently verifiable key-transparency log or out-of-band fingerprint verification and authenticated role-change attestations. Signed, verifiable standalone historical-grant batches are implemented for new writes (M-05); legacy unbatched rows remain an explicit compatibility limitation. Until independent trust anchors and authenticated role changes exist, do not claim complete malicious-server integrity.

### H-04 — Recipient identity/PQC public-key records require an independent trust anchor

**Severity:** High
**Status:** Partially mitigated for human accounts and owner-attested E2EE bots; first-contact trust, role authorization, and MCP recipients remain open.

Human accounts now publish a canonical, domain-separated account key record signed by their Ed25519 authentication key. The transcript binds the account user ID, generation, `hc-seal-v3` suite, X25519 identity key, and ML-KEM-1024 public key or its explicit absence. New Web setup/registration creates generation 1. On the first successful login, legacy accounts locally unlock their bundle, compare the stored auth/identity keys with locally derived public keys, and self-attest generation 1 (or generation 2 when an already-registered ML-KEM key and matching private seed exist). PQC enrollment advances generation 1 to generation 2 atomically with the ML-KEM public key and encrypted bundle update. The Web client verifies account records before using human recipient keys, compares its own directory entry with its locally unlocked bundle, and stores first-seen authentication/identity/PQC key pins in browser local storage. Authentication-key substitution, identity-key substitution, generation rollback, and unsupported generation changes are rejected. Only the explicit generation-1-to-generation-2 PQC enrollment is supported; key rotation is not.

**Residual impact:** This is self-signature plus TOFU, not an independent identity proof. A malicious server can replace the auth public key and its self-signature together on first contact. A same-origin script or a user clearing browser storage can also remove/alter local pins. There is no key-transparency log, out-of-band fingerprint workflow, or signed role-change record. E2EE bot keys now require a generation-1 owner-signed record bound to both bot and owner IDs; the server verifies the owner's own signed human account record before accepting the attestation, and clients verify/pin the owner before trusting the bot identity key. Bot PQC keys and bot identity-key rotation are not supported; an attested bot identity key is immutable and must be replaced by deleting/recreating the bot. MCP credential `e2ee_pubkey` values remain outside this account-key-record protocol. `hc-seal-v3` still binds envelopes to recipient IDs, but that does not independently authenticate those recipient keys.

**Required remediation:** Add independently verifiable key transparency or out-of-band fingerprint verification and authenticated role-change attestations. Add authenticated MCP recipient key provisioning. Define a dual-key rotation/revocation protocol before allowing human identity/ML-KEM key replacement or bot identity-key rotation; add a signed bot PQC enrollment generation before supporting hybrid bot envelopes.

### H-05 — Voice media-key distribution was not sender-authenticated or context-bound

**Severity:** High
**Status:** Fixed for updated Web clients; legacy unsigned voice-key packets are rejected.

Before this change, `voice.key_dist` relayed a legacy X25519-wrapped media key without authenticated channel/epoch/recipient context and without a signature from the participant that selected the media key. The relay path also did not require the deterministic E2EE key leader. A malicious relay/server could inject a media key of its choice, wrap it to the public recipient keys, and cause clients to install a key known to the server. Because the SFU forwards encrypted RTP packets, this could defeat voice-media confidentiality even though the media frames themselves were encrypted.

**Remediation implemented:** Voice media keys now use `hc-seal-v3` with `room_scope = "voice:<channel_id>`, the dynamic voice epoch, `recipient_type = "user"`, and the recipient user ID. PQC-enrolled recipients must receive the hybrid X25519 + ML-KEM-1024 envelope; classical v3 is accepted only for generation-1 recipients without an ML-KEM key. The sending account signs a canonical, domain-separated transcript that binds the channel, sender user/device, recipient user/device, epoch, SHA-256 of the exact sealed envelope, and `revoke_old_keys`. The server verifies both endpoint account key records, the sender signature, v3 context, recipient hybrid capability, live membership, and deterministic elected-leader authority before queueing the packet. Queue admission rechecks the exact participant incarnations and target user ID. The receiving client verifies and TOFU-pins the sender's human account key record, verifies the distribution signature and elected leader, checks its own user/device binding, and only then unseals the v3 envelope. Stale epochs are rejected.

**Residual impact:** Sender-key trust is still TOFU on first contact; this does not replace independent key transparency or out-of-band fingerprint verification. Updated clients are required: the server intentionally rejects old unsigned/legacy `voice.key_dist` packets rather than retaining a downgrade path. Existing deployments must roll out the server and compatible Web clients together before relying on Media E2EE v4 voice rooms.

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
**Status:** Fixed for newly issued standalone grants; pre-existing unbatched rows remain a documented compatibility limitation.

When a user or E2EE bot joins after an epoch has already been committed, or an administrator grants history to a dedicated MCP credential, the grant is now submitted with a separate Ed25519-signed batch. Each batch is scoped to exactly one recipient identity and may cover multiple epochs. This keeps the complete proof verifiable without exposing another user's or MCP credential's identifier. The domain-separated transcript binds global room scope, batch UUID, actor user ID, recipient type and ID, every epoch, and the SHA-256 hash of each exact envelope. The server verifies the signature against the active administrator's self-signed account key record, rechecks administrator authority inside the SQLite transaction, and atomically persists the batch, proof entries, and immutable recipient rows. Exact retries are idempotent; changed payloads, duplicate recipient/epoch grants, cross-recipient batches, invalid signatures, inactive recipients, and partial same-recipient multi-epoch batches are rejected.

The signed path is mandatory for `POST /api/room/keys`, the REST MCP-key grant endpoint, and the MCP tools `mcp_keys_grant_room_keys` and `bots_grant_room_keys`. The old unsigned store write methods were removed. A pre-existing unbatched hc-seal-v3 row with the exact same envelope can be re-attested by an administrator after the store revalidates the active recipient's signed account-key record and the exact recipient/epoch envelope context; the ciphertext is not rewritten. Legacy v1/v2 envelopes remain decrypt-only and are not retroactively treated as v3 grants.

**Client verification:** `GET /api/room/keys` and MCP `room_keys_list` return the grant-batch proof with the recipient's room keys. The Web client verifies the actor key against the locally unlocked account key or a TOFU-pinned administrator account-key record, requires the actor to be an administrator in the member directory, reconstructs the canonical digest, verifies Ed25519, and matches the batch ID, epoch, recipient type/ID, and exact envelope hash before unsealing. Missing proof metadata is rejected. A non-empty `grant_batch_id` without its matching valid proof is rejected. The MCP tool contract documents the same verification requirements for consuming clients.

**Residual limitation:** Rows created before signed batches have an empty `grant_batch_id` and cannot be retroactively authenticated by the new protocol. They remain readable as explicitly unbatched compatibility records under the legacy path; a database/server attacker could fabricate such a legacy row for an epoch without a signed commit. Re-attest these rows before relying on them for a new device. Do not claim complete malicious-server integrity for pre-existing unbatched grants or legacy commit epochs.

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
- Mandatory administrator Ed25519 signatures for recipient-scoped standalone historical-grant batches across human users, owner-attested bots, and dedicated MCP credentials; each batch binds all epochs and envelope hashes for exactly one recipient, avoiding cross-recipient identifier disclosure, and is verified by the store before atomic persistence.
- Persisted grant-batch proofs and recipient references, distributed through REST `GET /api/room/keys` and MCP `room_keys_list`; the Web client verifies the administrator key against its TOFU trust set and checks the signed batch, recipient identity, epoch, batch ID, and exact envelope hash before unsealing.
- Exact signed-batch retries are idempotent, conflicting/duplicate recipient-epoch grants and cross-recipient batches are rejected, partial same-recipient multi-epoch writes roll back, and old unsigned write APIs are removed. Exact pre-existing hc-seal-v3 envelopes can be re-attested only after recipient/key/context revalidation and without changing ciphertext.
- Persisted transition proof entries and `GET /api/room/keys` proof distribution; the web client requires explicit well-formed `epoch_commits` metadata, checks the signature against the expected actor key supplied by its local bundle/member directory, verifies the exact envelope hash before unsealing grants from published signed commits, rejects missing recipient proofs for those commits, and fails closed on conflicting valid attestations.
- Transaction rollback if any recipient grant fails.
- Verification of committed recipient rows before returning idempotent success.
- Append-only historical grants, with committed-snapshot protection and active-admin revalidation inside the transaction.
- Server-side envelope shape validation, including ML-KEM ciphertext, nonce, ciphertext and X25519 low-order-point checks; low-order recipient keys are rejected at human registration, bot create/update, and MCP-key creation, with defense-in-depth checks during transitions.
- Context-bound `hc-seal-v3` for every new room-key rotation and historical grant, with recipient capability enforcement (hybrid v3 for PQC users, classical v3 for non-PQC users and MCP credentials).
- Canonical Ed25519-signed human account key records (generation 1 X25519; generation 2 X25519 + ML-KEM-1024), legacy-account bootstrap after local bundle unlock, atomic PQC generation advancement, and client-side signature verification before recipient-key use.
- Canonical owner-signed E2EE bot key records (generation 1 X25519 only), server-side owner/admin validation, client-side owner TOFU verification, and immutable bot identity keys after attestation.
- Authenticated Media E2EE v4 voice-key distribution: per-recipient `hc-seal-v3` envelopes, hybrid enforcement for ML-KEM recipients, sender Ed25519 signatures over the exact envelope hash and device/channel/epoch tuple, elected-leader checks on both server and client, and stale-epoch rejection.
- Per-browser TOFU pins for human account auth/identity/PQC keys and owner-attested bot identity keys, including signer substitution and rollback rejection; bot owner keys are verified/pinned through their human account records before bot keys are trusted. Server-side owner attestation, immutable post-attestation bot identity keys, and denial of un-attested bot grants are covered by API/store tests.
- Go/Web cross-language v3 wire fixtures: each implementation successfully decrypts envelopes produced by both implementations; canonical AAD byte vector is checked in both test suites.
- Fail-closed handling for explicit envelope versions `0` and `null` in addition to unknown future versions.
- PQC downgrade rejection for recipients with a registered ML-KEM public key.
- Atomic registration of the ML-KEM public key and encrypted bundle containing its private seed; public-key replacement is rejected. Lost/failed PUT responses are reconciled against both the registered public key and the SHA-256 digest/version of the exact stored encrypted bundle, not the public key alone.
- Client-side verification that the local ML-KEM seed derives the public key registered by the server.
- New Web registrations/setup use Argon2id-derived client-held bundle v2 KEKs; TOTP and Passkey login unlock v2 locally, and legacy v1 accounts migrate on first successful login with exact-state reconciliation and server-side `sync_key` removal.
- Memory-only web sessions; legacy plaintext session records are revoked and removed on startup.
- Memory-only drafts/sent history and ciphertext-only persisted outbox; legacy plaintext chat data is scrubbed on startup.
- Explicit handling of late joiners and same-second user/MCP credential creation.

## Verification performed

- Full Go suite: `go test ./...` — passed after voice-key hardening and merge of current `main`.
- Full Go `go vet ./...` — passed after voice-key hardening and merge of current `main`.
- An earlier full Go rerun timed out while opening/migrating SQLite test databases on `/data`. On 2026-12-11, all 19 Go packages passed uncached in separate groups with temporary test databases on `/tmp` (tmpfs), and `go vet ./...` passed. This does not include the opt-in live-app browser gate or the full race suite.
- After recipient-scope hardening: Web typecheck, 597 Vitest tests (81 files), 55 Node security tests, production build, and the real Firefox client-flow Go/Web wire exchange passed. The full E2EE race package passed; the remaining race coverage and a fresh opt-in live-app Firefox result are outstanding. A remote command timeout or missing result is not a test pass.
- Targeted race-enabled Go tests for `server/internal/e2ee`, account/PQC store paths, bot-key and WebSocket API concurrency, and the SFU voice-key path — passed. The full repository race suite was not completed; see the follow-up verification status below.
- Web TypeScript typecheck — passed after voice-key hardening and merge of current `main`.
- Full web Vitest (596 tests) and Node security test suite (55 tests) — passed after voice-key hardening and merge of current `main`.
- Cross-language canonical epoch-transition signature vector, missing/untrusted actor-key rejection, conflicting-valid-proof rejection, signed-commit missing-recipient-proof rejection, malformed/missing commit-metadata rejection, and partial signed-metadata stripping regression — passed.
- Web production build — passed after voice-key hardening and merge of current `main`.
- Opt-in Go/Firefox cross-runtime wire exchange (`HC_CRYPTO_WIRE_EXCHANGE=1 npm run test:e2e:client-flows`) — passed. Firefox decrypted fresh Go-generated hybrid room-key and v1/v3 message fixtures; Go verified browser-generated responses. The complete Firefox client-flow suite passed, including SecurityV2 localization and fallback regressions.
- Go `GODEBUG=fips140=on` targeted E2EE tests — passed; `GODEBUG=fips140=only` incompatibility with current X25519/GCM/legacy ChaCha usage was reproduced and documented.
- Existing v1/v2 and new hc-seal-v3 cross-language wire-interop tests — passed; both Go and Web decrypt the Go-produced and Web-produced v3 fixtures.

## FIPS 140-3 runtime mode assessment

The server now reports both `fips140_enabled` and `fips140_enforced`. `GODEBUG=fips140=on` was exercised against the targeted Go E2EE tests and passed. `GODEBUG=fips140=only` is not a supported HyperCord runtime profile: strict mode rejects X25519, the current arbitrary-IV AES-GCM API, and legacy ChaCha20-Poly1305 operations. The strict-only test run failed at those explicit algorithm/API boundaries; the test harness no longer panics when the GCM constructor returns an error.

These flags report the Go Cryptographic Module runtime state only. They do not certify HyperCord as a FIPS 140-3 validated product, and they do not cover the browser's Noble/WebCrypto cryptography. Do not market the product as FIPS 140-3 validated based on these status fields.

## Release constraints

1. Do not claim server-blind bundle storage for accounts that have not migrated from v1. Do not claim protection against a malicious same-origin web deployment; the encryption passphrase is entered into the served client. Password loss has no server-side recovery path.
2. Do not claim PQC protection for MCP credentials until ML-KEM provisioning exists.
3. Do not claim replay resistance for previously stored legacy v1/v2 envelopes. New Web setup, registration grants, rotations, and historical grants use context-bound v3.
4. Do not claim complete malicious-server integrity: first-contact trust/key transparency and server-controlled role metadata remain open; pre-existing unbatched historical grants and legacy commit epochs are not retroactively signed.
5. Do not claim independently authenticated recipient-key identity against a malicious server. Human signed key records and TOFU detect later substitutions on a pinned browser; first-contact substitution, pin-store tampering/clearing, unsupported bot key rotation/PQC, and MCP recipient keys remain limitations.

## Follow-up hardening — 2026-12-10

### M-06 — Browser TOFU pin updates were not atomic across tabs

**Severity:** Medium
**Status:** Fixed in this continuation.

The browser pin store used a localStorage read/check/write sequence without cross-tab serialization. Two tabs could read the same old generation and race their writes, allowing a stale tab to overwrite a newer generation-2 pin. Pin updates now execute under the same-origin Web Locks API. If the lock API is unavailable, the client refuses to mutate the trust store. The complete validation and write happen while the lock is held, and the regression suite covers both ordering directions of a generation-1/generation-2 race.

### M-07 — Signed account-record checks were not enforced at every persistence boundary

**Severity:** Medium
**Status:** Fixed in this continuation.

The API handlers verified signatures, but direct store callers could insert an initial signed record without the same validation. The store now verifies initial self-signed records before insertion. The ML-KEM enrollment transaction re-verifies the existing generation-1 signature, the proposed generation-2 signature, the owner signer ID, and the immutable identity key before atomically updating the public key and encrypted bundle. The signer ID is included in the conditional SQL update predicate. Exact retries are idempotent; conflicting signatures, substituted signer metadata, and stale generations are rejected.

### M-08 — Bot attestation and bot identity mutation needed a concurrency invariant

**Severity:** Medium
**Status:** Fixed in this continuation.

An owner-signed bot record is only valid for the exact identity key the owner attested. A concurrent identity mutation must not race with record acceptance. A concurrent API/store regression test now verifies that the two operations serialize and that the final persisted state is either the attested identity with its valid signature or the new unattested identity with no record. A stale attestation cannot survive an identity change.

### Cross-runtime protocol fixtures

A shared fixture now checks byte-for-byte Go/TypeScript Ed25519 signatures for human account-key-record generation 1, generation 2 including ML-KEM-1024 public-key binding, and owner-attested bot records. Both test suites derive/verify against the same fixed public test vectors. These are synthetic test seeds only and are not deployment credentials.

### Browser trust-store behavior

The browser TOFU store now requires Web Locks support. This is intentional fail-closed behavior: without a cross-tab mutex, the client cannot guarantee monotonic generation pins across concurrent tabs. Production deployment must use a secure context with Web Locks support. The Firefox live-browser harness has been adapted to the memory-only session model and now keeps test bearer tokens only in a loopback in-memory proxy; it does not reintroduce persistent session storage.

### Verification status

- Web typecheck: passed.
- Web Vitest: 596 tests passed.
- Web Node security tests: 55 passed.
- Web production build: passed.
- Go account-key-record interoperability fixture: passed.
- Go store/API account-record, PQC registration, and bot-attestation tests: passed.
- Targeted Go race tests for E2EE, relevant store paths, and bot API concurrency: passed.
- Firefox live-browser flow with memory-only sessions, re-authentication, invite onboarding, multi-device key/history behavior, Settings-driven ML-KEM generation-2 registration, and TOFU pin persistence: both `fresh` and `offline-migrated-monitor` variants passed before and after the upstream-main merge.
- Full parallel `go test -race ./...`: did not complete; the 10-minute package timeout fired in `internal/api/TestWebSocketTicketRechecksAuthorityAfterAdmission/store_unavailable` and `internal/ws/TestSFUInboundAnswerPermissionTransport`. No race-detector warning was reported. Both tests passed individually under the race detector. A full serial race run was stopped after 11 minutes while `internal/ws` remained CPU-bound; it produced no race-detector warning before termination but did not complete. The targeted WebSocket/SFU tests passed individually. The full race suite is not marked as passing.

The first-contact TOFU limitation, key-transparency requirement, unsupported identity-key rotation, MCP recipient-key authentication gap, and pre-existing unbatched historical grants remain limitations as described above. New standalone historical grants are now signed and client-verifiable. Recipient-scoped batch proofs disclose only the target recipient and that recipient's epoch set.

### M-09 — Generation-2 migration did not verify the previous generation-1 record

**Severity:** Medium
**Status:** Fixed in this continuation.

The legacy account-key-record migration path verified the proposed generation-2 signature but did not independently verify the already-stored generation-1 signature before replacing it. This weakened the monotonic migration invariant for corrupted or directly modified store state. The store now verifies the previous generation-1 signature against the immutable account authentication and X25519 identity keys before allowing generation 2. A legacy empty signer field is backfilled only after that self-signature verifies. The conditional update includes the previous signer field so a concurrent signer substitution cannot be overwritten.

Regression coverage rejects a forged previous signature and accepts a valid legacy generation-1 record with an empty signer field, then verifies that the owner signer is persisted for generation 2.

## Verification follow-up — 2026-12-11

The architecture import guard identified module-to-core public-key validation dependencies from the earlier epoch-transition commit. The shared public X25519 validation is now in the permitted SDK namespace `server/pkg/moduleapi/v2/keyvalidation`; the internal E2EE wrapper retains its error contract. No cipher or wire format changed and no legacy-import exception was added. The architecture guard, formatting, vet, actionlint, SDK/E2EE race tests, Store/MCP/API package tests, and four operator binary builds passed. Gitleaks found no leaks in the 85 changed source/document files scanned. The real Firefox live-app gate passed both fresh and offline-migrated-monitor scenarios (234.272s), including generation-2 enrollment and multi-device history/rotation; its backend was compiled before the validation-only SDK extraction. The full split race run on the latest tree remains pending until every group has an observed successful exit.

### Full split race and source-scanning follow-up

All 20 Go packages now have passing split race coverage on the crypto implementation after the SDK validation extraction. The direct race run passed 18 packages; API and WebSocket timed out at the aggregate ten-minute package boundary. All 217 top-level tests in those two packages subsequently reported PASS across 16 disjoint race-enabled groups, with no skipped top-level tests, nested skip markers, or race warnings in those logs. A single aggregate invocation is not claimed to pass. The branch's Gitleaks source allowlists were also narrowed to exact public values AND their intended paths AND the generic-api-key rule, after a regression demonstrated whole-file suppression. The real scanner regression now passes and confirms unrelated synthetic findings are still reported. Two deterministic fixture auth seeds were verified as consecutive public bytes 0..31; only that exact value in the two fixture paths is allowed. No baseline entry was added. Gitleaks source scan (108 changed files) and branch history scan (five commits) passed.
