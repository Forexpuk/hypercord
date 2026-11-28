# HyperCord P2P file transfer protocol v2

This document is the compatibility contract for Web and Flutter peers. A peer must reject malformed, unbounded, unauthenticated, replayed or out-of-order data. It must not silently downgrade to plaintext or protocol v1.

## Negotiation and consent

All control messages are UTF-8 JSON sent over the ordered `files` RTCDataChannel. The control-message limit is 4,096 UTF-8 bytes; both clients measure the encoded wire representation before JSON parsing.

- `file.meta`: `{ type, version: 2, key_epoch, id, name, size, mime }`
- `file.accept`: `{ type, version: 2, id }`
- `file.reject`: `{ type, id }`
- `file.done`: `{ type, id }`
- `file.complete`: `{ type, id, ok: true, size }`
- `file.cancel`: `{ type, id }`

`key_epoch` is a positive safe integer and must equal the receiver's current room-key epoch. A peer rejects an offer for an unknown or stale epoch. The sender and receiver derive the file key from the room key for exactly that epoch. Any active or pending transfer is cancelled when the local room-key epoch changes. `id` is a random UUID or another 1–64 character ASCII identifier matching `[A-Za-z0-9_-]`. `name` is untrusted display metadata and must be reduced to a safe filename component on receipt, including removal of path components, control/bidi controls, and Windows reserved device names. `size` must be an integer from 0 through 268,435,456 bytes (256 MiB). `mime` is advisory only; receivers must not use it to decide whether file content is safe or executable.

The receiver must present the offer to the user and wait for an explicit decision before accepting chunks. The sender waits at most 30 seconds for accept/reject. Only one outgoing or incoming transfer may be active per client service/page, across its peer data channels. A receiver remembers up to 4,096 unique transfer IDs for the lifetime of its client service/page and never evicts an ID. The replay cache is intentionally retained across logout and room-key rotation so a previously seen ID cannot be replayed after a session transition. Once the bounded cache is full, new incoming transfers fail closed until the client service/page is restarted. Re-used IDs are always rejected. Incoming `file.meta` attempts are rate-limited to 8 per rolling 60-second window per client session before metadata parsing/consent UI; excess offers are rejected without opening a prompt. A sender must not report delivery until it receives `file.complete` with the matching transfer ID and exact byte count. The receiver sends that acknowledgement only after the complete file has passed validation and has been made available locally (persisted to disk on Flutter; materialized as a Blob download on Web).

## Key derivation and chunk framing

- Key: per-transfer HKDF-SHA-256(room key, salt = UTF-8 transfer ID, info `hc_p2p01:4`, 32 bytes). Different transfer IDs derive different file keys.
- AEAD: XChaCha20-Poly1305, 24-byte random nonce, 16-byte authentication tag.
- Associated data: UTF-8 `p2p|<transfer-id>|<offset>`.
- Binary frame: 8-byte unsigned big-endian plaintext offset, followed by the 24-byte nonce, ciphertext, and 16-byte tag.
- Maximum plaintext chunk: 49,152 bytes (48 KiB). Maximum complete frame: 49,200 bytes, below the 65,536-byte default SCTP message limit.
- Every non-final chunk is exactly 49,152 plaintext bytes; the final chunk is exactly the declared remaining byte count. Offsets must be aligned to 49,152 bytes. Empty files carry no binary chunk and complete with a zero-byte acknowledgement. Duplicate, replayed, reordered, short non-final, oversized, truncated, cross-transfer and tampered chunks are rejected.

The transfer ID and byte offset in AEAD associated data prevent a valid encrypted chunk from one transfer or position being transplanted into another transfer under the same room key. The metadata key epoch selects the room key used for the file-key derivation; mismatched epochs are rejected before consent and any epoch change aborts an active transfer. The AEAD tag authenticates each chunk; exact contiguous offsets and exact final byte count authenticate the assembled transfer. A separate BLAKE2b file hash is not required for network integrity in v2 and is not part of the wire format.

## Resource and failure handling

- Maximum accepted file: 256 MiB. Both current receivers buffer in memory; this is an explicit cap, not a claim of streaming-to-disk. The UI must not imply that larger files are supported.
- Senders apply DataChannel backpressure and abort after 120 seconds without buffer-drain progress or when the channel closes.
- Receivers abort after 120 seconds without authenticated chunk progress, on malformed control messages, queue overflow, metadata/offset/authentication/size errors or storage failure; they send `file.cancel` where possible.
- Control-message processing is serialized and bounded to 256 queued messages. Oversized/unknown/malformed messages and unexpected binary payloads close the file DataChannel, not the voice/video peer connection.
- Receivers never save a partial file. Flutter filesystem writes reserve a collision-safe destination without overwriting an existing file. Web creates a download Blob with `application/octet-stream`; sender-provided MIME is not trusted.
- Transient plaintext chunk buffers and derived per-transfer keys are zeroed after use where the runtime permits mutable-buffer zeroization. This is best-effort and does not claim guaranteed erasure from the JavaScript/Dart VM or OS caches.
- Consent timeout: 30 seconds. Completion acknowledgement timeout: 120 seconds. Idle receive timeout: 120 seconds.
- No chunk or file body is accepted before user consent.
- Version 2 is mandatory. Missing or unknown versions are rejected; v1 and plaintext legacy transfers are not accepted. Both Web and Flutter must be updated together.
- Resume/retry from a partial offset is not supported in v2. A failed transfer restarts from byte zero with a fresh transfer ID. Resumable transfer requires a separately versioned protocol and persistent partial-file design.

## Interoperability vectors

For room key bytes `01..20` (hex), HKDF salt `transfer-1` and info `hc_p2p01:4` yield:

`9f0b9751f8139593f76452ec999bd9bb9c3b0a7a02eb0c572ab375db4a6c0594`

The fixed XChaCha20-Poly1305 test vector (key `01..20`, nonce `21..38`, plaintext `HyperCord cross-client P2P chunk test`, AAD `p2p|transfer-1|0`) is covered by both Web and Flutter regression suites. A complete frame vector (including the 8-byte offset header) is also shared by both clients: transfer ID `native-transfer-interop`, plaintext `HyperCord P2P chunk interop`, offset `0`, packet hex `00000000000000002122232425262728292a2b2c2d2e2f3031323334353637388ef96eed590edaaf3a7bb5af3d60d83372e688801ea8390b1b764394bd6918e813f1825771500906f6f88b`.

## Test coverage

- Web unit/integration tests: metadata bounds and key-epoch matching, version downgrade rejection, path traversal/reserved-name/bidi handling, chunk boundaries, offsets, replay, tampering, transfer completion and fail-closed replay-cache exhaustion without eviction, UTF-8 byte limits and incoming-offer rate limiting.
- Flutter tests: metadata and key-epoch bounds, exact fixed-size chunk boundaries, filename safety/collision behavior, fail-closed replay-cache exhaustion without eviction, UTF-8 byte limits and the same HKDF/XChaCha interoperability vectors.
- Native Flutter Linux E2E: two real native `RTCPeerConnection` instances negotiate an ordered DataChannel and transfer a 32 MiB authenticated file in 683 SCTP frames, verifying the complete plaintext and completion acknowledgement. This complements, but does not replace, Android/Windows device E2E.
- Browser E2E (`npm run test:e2e:p2p`): a real local Firefox `RTCPeerConnection` pair exercises a multi-chunk transfer, DataChannel backpressure, zero-byte transfer, legacy-version rejection, tampered-chunk cancellation and completion acknowledgement. It requires Firefox and geckodriver and is intentionally separate from the default Node test suite.
