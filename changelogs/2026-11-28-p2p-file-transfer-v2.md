# P2P file transfer v2 — 2026-11-28

**Status:** working branch only; not merged or released.

## Why

The previous implementation did not consistently require user consent on Flutter, did not enforce bounded transfer metadata/chunks across both clients, lacked an end-to-end persistence acknowledgement, and could overwrite an existing destination file.

## Changes

- Replaced the legacy P2P file-message contract with mandatory version 2 in Web and Flutter; no plaintext downgrade or silent v1 fallback.
- Added explicit accept/reject, one active transfer, a bounded 4,096-entry replay cache that never evicts IDs during the lifetime of the client service/page, including across logout and room-key rotation, 8 incoming offers per rolling 60-second window, a 4 KiB UTF-8 wire-byte control-message cap and bounded receive queue, 256 MiB file cap, 48 KiB encrypted chunks, contiguous offsets, per-chunk XChaCha20-Poly1305 and per-transfer HKDF subkeys (transfer ID as HKDF salt) and transfer-ID-bound AAD. When the replay cache is full, new incoming offers fail closed until the client service/page is restarted.
- Added backpressure, consent/idle/completion timeouts, cancellation and channel close on malformed/oversized protocol input.
- Added safe cross-platform filename handling and collision-safe exclusive Flutter file creation. Web downloads are materialized as `application/octet-stream` rather than trusting sender MIME metadata.
- Added best-effort zeroization of transient plaintext and derived transfer keys.
- Reduced the extra media-E2EE encoded-frame cap to 16 MiB and reject oversized frames before allocating transform buffers; the cap remains above a 4K 8-bit 4:2:0 raw frame.
- Made picked-file byte-count validation exact for zero-byte files on both Web and native Flutter paths.
- Switched Flutter P2P backpressure-stall timeout measurement from wall-clock time to monotonic elapsed time.
- Added per-transfer HKDF/XChaCha interoperability vectors and a real Firefox RTCPeerConnection browser E2E harness.

## Compatibility

Web and Flutter clients must be updated together. Old peers without `version: 2` are rejected. Resumable transfer is not part of v2 and is deferred to a separately versioned protocol.

## Verification

The current local verification passed Web typecheck, 52 Web unit/integration tests, 14 Web security-worker tests, Next.js production build, 42 Flutter tests, Flutter analyze with 18 non-fatal info diagnostics and Flutter Web release build. Go 1.26.11 race tests/vet and .NET Windows-client tests (5) plus win-x64 publish also passed. `actionlint` and ShellCheck passed, npm audit reported 0 vulnerabilities, and Gitleaks reported 0 findings. Firefox E2E passed a 2 MiB multi-chunk transfer over a real local `RTCPeerConnection`, DataChannel backpressure, zero-byte transfer, v1 rejection, tamper rejection/cancellation and completion acknowledgement. The media E2E passed real encoded audio/video encryption/decryption, VP8+repair codec negotiation and wrong-key fail-closed. Android Gradle build is blocked by unaccepted local SDK licenses; Flutter Windows build awaits the unavailable Windows host. The full local compatibility matrix is green for the tested Linux/Web paths. Final independent diff review, live remote PR status and the GitHub Actions billing/branch-protection blockers remain outstanding before merge.

## Limitations

P2P transfers buffer accepted files in memory, capped at 256 MiB. Separately, server-mediated uploads still buffer the complete source and encrypted file in client memory despite 4 MiB HTTP chunks; multi-gigabyte client transfers need a separately versioned streaming-encryption format before they can be called memory-safe. The browser E2E tests the WebRTC DataChannel protocol and shared cryptographic contract; it is not a native Flutter WebRTC runtime test. Plaintext zeroization is best-effort in managed runtimes.
