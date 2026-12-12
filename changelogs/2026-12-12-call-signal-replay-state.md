# Authenticate incoming call signals before committing replay state — 2026-12-12

Incoming call signals previously updated the remote sequence tracker before AEAD verification. The tracker now advances only after successful authenticated decryption and a valid object result. Positive safe-integer sequences and self-device echo checks are applied before decryption; retained room-key epochs and the existing bounded replay tracker are preserved. Failed verification does not advance or evict replay entries. No wire format or key derivation change.

Affected components: `web/src/hooks/useCallManager.ts`, `web/src/lib/p2p-signal-guard.ts`, and `web/src/lib/cve-security-regressions.test.ts`.

Local verification after integrating main `15831a1261000fcfaf9431e3c18fcbc0b14e3d3b`: `npm run typecheck`, `npm test` (83 files, 612 Vitest tests and 57 Node security tests), architecture import guard (48 existing exceptions, zero new/stale), and `git diff --check` passed. `npm run test:e2e:p2p` passed three real Firefox RTCPeerConnection transfer scenarios. The browser transfer harness is a compatibility regression, not direct full call-signaling acceptance. Hosted gates on the final head remain required; no deployment claimed.
