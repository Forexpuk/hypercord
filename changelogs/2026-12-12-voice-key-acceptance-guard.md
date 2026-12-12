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
