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

- Regression coverage exercises delayed key availability, stale user/device restore requests, and cross-device send rejection.
- Remote CI and Security results are tracked against the live pull-request head; do not reuse results from an earlier SHA.
- No authenticated live-browser E2E is claimed for this change.
