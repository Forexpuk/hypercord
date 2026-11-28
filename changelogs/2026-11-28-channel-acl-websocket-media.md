# Channel ACL, WebSocket and media security hardening — 2026-11-28

## Scope

Integrate the current mainline with the P2P/file-transfer feature branch and close confirmed channel-isolation, WebSocket fanout, shared-media URL and offline-call queue resource-control defects. No production database, deployment or live server was modified.

## Changes

- Integrated `origin/main` through `520a86f` with merge commit `37b4ad5`; preserved the feature branch's existing history.
- Moved channel message authorization and mutations into the same SQLite transaction. History and sync reads use one ACL snapshot. Corrupt/null/duplicate/empty ACL entries and unknown members fail closed.
- Split channel-name-only updates from ACL updates to avoid stale ACL overwrites. Removed the unscoped message insert API.
- Scoped channel message, read receipt, typing, board, effect and media events to authorized channel members. `room.key_needed` is admin-only. Unaddressed signaling and file P2P requests are dropped rather than globally broadcast.
- Restricted media synchronization to known actions and bounded metadata. Only HTTPS YouTube URLs with valid video IDs or supported direct-audio extensions are accepted. Local hostnames, IP literals and legacy numeric IPv4 targets are rejected on both server and browser. DNS resolution and redirects for arbitrary direct-audio hosts are not pinned, so DNS-rebinding/redirect-to-private-address remains a residual browser-network exposure. YouTube `postMessage` uses an exact origin.
- Bounded offline signaling at 16 signals/user, 256 total, 16 MiB serialized payload, 68 KiB per event and 60-second TTL. Deduplication includes call ID, sender device and sequence. Expiry, cancel and delivery release capacity.

## Verification

- Go race suite: uncached, all 10 packages passed. `go vet`, `go mod verify` passed; `govulncheck` found no vulnerabilities.
- Web: `npm audit` 0 vulnerabilities; Vitest 77/77; media worker Node tests 14/14; TypeScript and Next.js production build passed.
- Firefox: P2P 2 MiB, zero-byte and tampered-chunk E2E passed; media E2EE passed with 32 encoded/31 decoded frames and 54 audio packets; server-mediated encrypted transfer passed for 8,388,645 plaintext bytes in three authenticated chunks, with wrong-key and incomplete-upload rejection.
- Flutter: 73/73 tests, analyzer with 9 info-only diagnostics, Flutter Web release build passed.
- Native Linux WebRTC: 32 MiB over two real RTCPeerConnection instances, 683 authenticated 48 KiB frames, exact plaintext verification and completion acknowledgement. Peak buffered amount 0; no backpressure wait was triggered.
- Docker: root production and standalone server images built. Pinned Trivy scans reported 0 CRITICAL/HIGH findings. Production image smoke passed `/healthz` and static `/` under UID 10001, read-only root, dropped capabilities and `no-new-privileges`.

## Limitations

- Direct audio URLs still allow arbitrary public HTTPS hosts; this preserves current functionality but means DNS rebinding and redirects to private addresses are not prevented by hostname checks alone. A future hardening decision must choose a provider allowlist, a controlled redirect-validating media proxy, or explicit per-recipient remote-media consent.
- GitHub Actions did not start runners because the organization Actions budget is `$0.00 / $0.00`; hosted CI/Security is missing for this head. No remote merge to `main` was performed.
- Android native build/device E2E was blocked by local Android SDK license acceptance; Flutter Windows native build/device E2E was not run because the Windows host tunnel was unavailable.
- Native DataChannel backpressure saturation remains unverified. Firefox media E2E is 1280x720@30 capture / 960x540 decode, not 4K120–240. Current standard WebRTC audio uses lossy Opus; lossless call audio is not implemented.


## Latest mainline reconciliation

- Merged `origin/main` through `0be5ec5` in `2d03708`; the remote feature branch is an ancestor and no history was rewritten. The page conflict was resolved in favor of the integrated feature implementation while preserving the latest mainline mobile context menu, Copy URL, mic toggle sounds and mobile download flow. Regenerated `web/out` from the resulting production source.
- Scoped pending-call cancellation to the authenticated sender device as well as call ID. Added a handler-level regression test for cross-device call-ID reuse; Go race tests pass.
- Full Git-history secret scan found two old Giphy fallback keys (the 13-character public beta key and a separate 32-character key) in commits `a8f3eaa` and `f4f8cdb`. Current source has no embedded fallback key and uses the environment variable only; current-source Gitleaks scan is clean. Verify/revoke the 32-character key if it is organization-owned. Shared history was not rewritten.
- Revalidated Go race/vet/module/vulnerability checks, Web audit/typecheck/77 unit tests/14 media-worker tests/production build, Firefox P2P/media/file-transfer E2E, Flutter 73 tests/analyze/Web build, native Linux WebRTC E2E and both Docker builds. Hardened production-container smoke passed with non-root UID 10001 and read-only root. Hosted CI remains unavailable/unverified; Android Gradle cannot run because no Android SDK is installed on the current host.
