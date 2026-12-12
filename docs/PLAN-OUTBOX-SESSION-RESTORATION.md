# Outbox session restoration — task ledger

## Owner requirement

Preserve pending encrypted messages across reconnects and delayed room-key synchronization, while preventing an outbox entry from being restored or transmitted under another user or device.

## Scope

- Web outbox persistence and restoration.
- Active user/device ownership checks.
- Regression tests for device isolation and delayed key availability.

Out of scope: changing the E2EE message format, key-rotation protocol, server message storage, or other client platforms.

## Verified root cause

The WebSocket effect restores the persisted outbox synchronously before starting its asynchronous initial `syncRoomKeys` reconciliation. The merged PR #180 added a filter that removed entries whose `key_epoch` was not present in the current in-memory bundle. A valid pending ciphertext could therefore be deleted before the subsequent room-key read had an opportunity to restore that historical epoch. The outbox stores ciphertext and delivery metadata, so key absence is not proof that the ciphertext is invalid.

## Acceptance criteria

- Restore only when the current session matches both the requested user ID and device ID.
- Never send an outbox entry unless its sender user/device match the active session.
- Do not delete pending ciphertext solely because its room-key epoch is not currently loaded.
- If the key is available, decrypt the local pending preview; otherwise retain ciphertext and use the existing encrypted-pending placeholder.
- Add regression tests for unavailable epochs, stale session requests, and cross-device sends.
- Pass Web typecheck, unit/security tests, and production build; review the final diff and CI results.

## Progress

- [x] Reviewed PR #180 and confirmed its device ownership check.
- [x] Confirmed the ordering: outbox restoration runs before the initial asynchronous room-key reconciliation.
- [x] Confirmed the destructive filter can discard ciphertext before reconciliation.
- [x] Remove key-availability filtering and require an exact active user/device match before reading or mutating persisted outbox state.
- [x] Add helper-level and hook-level regression coverage for unavailable epochs, stale session requests, and cross-device sends.
- [x] Clarify verification scope: missing-epoch restoration is covered; the subsequent key-arrival transition is not exercised by the targeted tests. Full Web tests and production build passed on `f8f0b41` ([evidence](https://github.com/Forexpuk/hypercord/pull/184#issuecomment-7655546005)). Fresh hosted gates on the final head remain required.
- [x] Run `npm run typecheck`, `npm test` (83 Vitest files / 606 tests and 57 Node security tests), and `npm run build`.
- [x] Open follow-up PR #184 against protected `main`.
- [ ] Confirm required remote CI and Security gates pass on the final PR head.
- [ ] Merge with the repository's required squash method; verify the merged commit and close the task ledger.
