# Dynamic voice media-key acceptance guard — 2026-12-12

## Changes

- Validate active channel, media-E2EE state, authenticated user/device session, positive safe-integer epoch, monotonicity, and exact 32-byte raw key length before installing a received dynamic voice key or advancing the local epoch.
- Advance an outgoing epoch only after the new key has been accepted for local installation.
- Prepare and dispatch a worker key before replacing the active local key. Derivation or dispatch failures now leave the previous active key and epoch intact, and temporary derived key buffers are zeroed on every path.

## Security and compatibility impact

- Stale, duplicate, malformed, wrong-session, wrong-channel, and inactive-E2EE key distributions fail closed.
- No wire-format or cryptographic algorithm changes; the existing signed distribution and hybrid room-key unsealing flow remain unchanged.

## Verification

- Full Web typecheck, 614 Vitest tests, 57 Node security tests, and production build passed on the pre-correction PR branch. Re-run after the worker-installation failure-path correction is required.

## Review follow-up

- Capture the local call generation before asynchronous incoming-key processing and compare it immediately before installation. A completion from an earlier call is rejected even when the channel and account/device match; discarded bytes are zeroed. No new wire field is introduced.
- The new generation regression failed before the fix and passed afterward (12/12 focused cases). After integration with main `2270ce0b4494bd5d11d3f430d3a1178095cec31a`, typecheck, 84 Vitest files / 623 tests, 57 Node security tests, production build, architecture import guard and diff check passed. Firefox media E2E passed real track replacement, RTP delivery and encrypted media transform tests. This is a media compatibility regression; a complete live-room leave/rejoin key-distribution scenario was not exercised.
- No operator configuration changes are required. Hosted gates and full live-room acceptance remain outstanding; do not infer native-client or production deployment verification from these results.

After integrating `d7d15e002c32e0505a6e67e745f681ab5048361f` (PR #165), the combined call-hook changes passed typecheck, 624 Vitest tests, 57 Node security tests, Firefox media E2E and the architecture import guard. Full live-room acceptance remains outstanding.

Handler-level review verification on the integrated candidate: `npm run typecheck` and `npm run test:e2e:media` passed with a mounted production React call hook, real browser crypto, local WebRTC and media worker. The isolated fixture controls server messages and delays one real unseal completion; it verifies leave/rejoin rejection, preserved key and epoch on synchronous dispatch failure through authenticated synthetic-recipient readback, and successful retry. Both negative controls (generation check bypass and ignored install failure) failed as expected; original source was restored and the unmodified candidate passed again. No production code changes in this review follow-up. The media E2E is part of the existing nightly workflow, not an additional required PR gate. A live SFU, production deployment and native client acceptance remain outside this fixture.

After integrating main `c63c18b907a3b1b2b79c63d5aea5971cfea2c600`, the handler fixture now records installations only after a real worker `keyReady` acknowledgment with the matching request ID. The synchronous dispatch-failure case remains separate. Typecheck and Firefox Media E2E passed; a temporary negative control that ignored dynamic worker messages failed with the expected acknowledgment timeout. The original worker was restored and the full media fixture passed again. No additional product behavior changed.
