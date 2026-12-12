# 2026-12-12 — Web outbox session restoration

## Reason

A pending encrypted message could be permanently removed from browser storage when the WebSocket lifecycle restored the outbox before the asynchronous room-key reconciliation completed. A missing in-memory epoch did not prove that the queued ciphertext was invalid.

## Changes

- Preserve valid pending ciphertext for the active user and device even when its historical room-key epoch is not loaded yet.
- Restore outbox state only when the requested user ID and device ID exactly match the current session.
- Keep the existing active-session user/device ownership check before WebSocket transmission.
- When the key is not available at restore time, retain the ciphertext and show the existing encrypted-pending placeholder rather than persisting or displaying plaintext.

## Security and compatibility

- Outbox records remain scoped to the exact sender user/device. Records for another user or device are excluded from restoration.
- No message wire format, E2EE envelope, server storage, or other client platform is changed.
- No product version bump or release is included.

## Verification

- Regression coverage verifies preservation of pending ciphertext and the encrypted-pending placeholder when the room-key epoch is absent at restoration, stale user/device restore requests, and cross-device send rejection. The later arrival of the missing key and its effect on the pending preview are not exercised by these targeted tests.
- Historical hosted verification on exact head `58552b6a0460bc8f48168021f1929a71b4b2cd9b`: [CI 48922678444](https://github.com/Forexpuk/hypercord/actions/runs/48922678444) and [Security 48922666548](https://github.com/Forexpuk/hypercord/actions/runs/48922666548) passed. The [Web / Next.js job 150465516387](https://github.com/Forexpuk/hypercord/actions/runs/48922678444/job/150465516387) passed TypeScript typecheck, unit tests, Firefox client-flow regression tests, and static web build. These are historical hosted results, not a local rerun or verification of a later integration head.
- Local verification on exact integration head `f8f0b41bfdd1c38ba3ffc949fc380dba77eca55a` ([PR evidence](https://github.com/Forexpuk/hypercord/pull/184#issuecomment-7655546005)): locked dependency installation, typecheck, 7 targeted tests, full Web test suite (615 Vitest and 57 Node tests), and production build passed.
- Remote CI and Security results are tracked against the live pull-request head; do not reuse results from an earlier SHA.
- No authenticated live-browser E2E is claimed for this change.
