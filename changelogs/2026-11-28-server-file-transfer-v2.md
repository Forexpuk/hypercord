# Server-mediated file transfer v2 and reliable message commit — 2026-11-28

## Why

The previous server-mediated attachment path buffered the complete source file and a second complete ciphertext buffer in both Web and Flutter. It also lacked a correlated server commit acknowledgement for the `msg.send` event: a lost/rejected message could leave an uploaded blob orphaned, while deleting after a timeout could create a persisted message pointing to a deleted blob.

## Changed

- Added a versioned server-mediated attachment format using independently authenticated XChaCha20-Poly1305 chunks. The AEAD packet overhead is included in the fixed 4 MiB HTTP chunk limit; AAD binds file ID, chunk index, plaintext size, chunk count and chunk size.
- Web and Flutter encrypt and upload one bounded chunk at a time; downloads authenticate and decrypt one chunk at a time. Legacy single-packet v1 remains read-only and is bounded to 256 MiB.
- Native Flutter writes plaintext to a private same-filesystem staging file and publishes it only after exact byte-count and final stream-boundary validation. Web uses File System Access streaming when available and a 256 MiB Blob fallback otherwise. Both clients validate untrusted metadata/key lengths before allocating in-memory preview buffers; a malformed metadata value cannot force a large allocation before rejection.
- Flutter file API JSON responses are capped at 64 KiB. Uploads use one client per transaction and close it on all paths, including response cancellation. Download requests are lazy and their HTTP clients close on completion, error or consumer cancellation; tests verify oversized-response rejection and that an abandoned, never-listened stream opens no socket.
- Web P2P sender zeroes temporary ciphertext frames immediately after queueing them in the RTCDataChannel. Flutter and Web replay caches now recover only on a room-key/epoch rotation; logout and same-key updates preserve replay history.
- Flutter file attachment encryption uses a private room-key snapshot and rechecks the key epoch and device identity after asynchronous encryption, before committing the WebSocket message.
- Added canonical UUID validation for blob IDs, strict file metadata and chunk-size checks, filename sanitization, key/plaintext/ciphertext buffer zeroization where supported, and cancellation of unused/invalid response streams.
- Added correlated WebSocket `msg.accepted`, `msg.rejected` and `msg.uncertain` responses for `msg.send`. Exact retries with the same sender/device/content return the original sequence without duplicate broadcasts; conflicting message-ID reuse is rejected. New Web/Flutter file senders wait for a durable commit acknowledgement; a post-commit `msg.new` broadcast is also accepted as proof of persistence only when message ID, authenticated sender device and channel all match. Validation rejection is definitive, while unresolved storage errors, timeouts and disconnects are uncertain and retain the blob to avoid dangling attachment references. Old clients without envelope IDs remain compatible.
- Tightened P2P v2 frame sizes and offsets; added shared Dart/TypeScript full-frame vectors and native Linux WebRTC DataChannel E2E.

## Verification

- Web: 72/72 Vitest tests across 8 files, 14/14 media security worker tests, typecheck and Next.js production build passed.
- Firefox E2E: streamed 8 MiB server-file fixture in 3 AEAD packets; real 2 MiB P2P transfer, empty-file completion, tamper cancellation, and encoded audio/video E2EE with wrong-key fail-closed passed (53 audio packets sent and received, 32 encoded / 31 decoded video frames).
- Flutter: 73/73 tests, analyze with 9 info-only diagnostics, and Flutter Web release build passed. The new tests cover bounded file API responses, lazy download start, client closure on cancellation, pre-allocation metadata rejection, and replay-cache recovery after key rotation.
- Go: focused store/Hub/server E2E tests cover exact retries, ID conflicts and ambiguous storage failures; the full `go test -race -count=1 ./...` and `go vet ./...` matrix passed. The Edge browser smoke test is skipped because `msedge.exe` is unavailable on Linux.
- Native Linux WebRTC DataChannel: 32 MiB, 683 authenticated SCTP frames, byte-for-byte plaintext verification and completion acknowledgement passed; latest peak buffered amount was 7,440 bytes and the 256 KiB congestion wait was not exercised.
- `actionlint`, ShellCheck, `bash -n`, `npm audit --audit-level=high` (0 vulnerabilities) and Gitleaks (~93 MB scanned, 0 findings) passed.
- Root Docker build compiled the Next.js and Go builder stages, but the final Alpine runtime stage was blocked by a timeout fetching the Alpine `main` repository index for `ca-certificates` / `tzdata`. The build was cancelled after 12 minutes; rerun the Docker image gate in GitHub Actions or on a network with that mirror reachable.

## Compatibility and limitations

- Deploy the server-side commit-ack changes first, then roll out compatible Web and Flutter clients. All recipients must support `file_encryption_version: 2` before v2 sending is enabled in a channel; there is no silent downgrade. New clients can still read legacy v1 files up to 256 MiB.
- Browser fallback downloads above 256 MiB require File System Access support or the native client.
- A lost acknowledgement after send is intentionally not treated as a definitive rejection. The blob is retained until TTL because the message may already be committed; this avoids breaking an attachment at the cost of a bounded orphan in the uncertain case.
- Android/Windows native WebRTC device E2E, constrained-network backpressure saturation, lossless audio transport and 4K120–240 end-to-end performance remain unverified. Linux test build also lacks `libpulse` development headers, so desktop system-audio loopback was not exercised.
