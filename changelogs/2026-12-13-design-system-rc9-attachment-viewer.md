# RC9 attachment viewer and bounded preview lifecycle

- Align image viewer chrome and backdrop, preserve the manager's state during viewing, restore focus and retain the actual download action.
- Abort retired selected-file requests, revoke owned preview URLs and close a viewer whose source is retired. Reject late and oversized results; preserve existing file limits and decryption path.
- Verification: TypeScript, 686 Vitest tests, 57 Node security tests, production build, Firefox 224 client-flow checks, Chromium five-size comparison, actual PNG/URL lifecycle and real stalled HTTP body cancellation. Previous preview implementation fails the new abort assertion. Grouped thumbnail parity, hosted CI and native/live-server acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
