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
