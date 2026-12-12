# RC9 PiP axis-local placement and cancellation

- Preserve the unmodified PiP axis's saved coordinate and affinity during pointer/keyboard resize, reset and keyboard movement. Restore saved placement against the current viewport on cancellation without persisting transient coordinates.
- Verification: both original defects reproduced with actual Chromium gestures; corrected tests pass. TypeScript, 686 Vitest, 57 Node security, 222 Firefox client-flow checks with Go/browser exchange, production build and Chromium PiP/incoming, Studio and presentation regressions pass. Hosted CI and native/live SFU acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
