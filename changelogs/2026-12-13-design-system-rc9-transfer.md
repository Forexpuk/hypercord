# RC9 P2P transfer dialog

- Match transfer chrome, recipient and file rows, one scroll viewport and fixed actions. Use the shared Studio lifecycle while preserving the previous mounted transfer content.
- Preserve the existing single-operation P2P protocol and callbacks. Accessible direction/progress, exact localized file sizes and native focus return.
- Verification: TypeScript, 689 Vitest tests, 57 Node security tests, production build, Firefox 226 client-flow checks, five Chromium comparisons and recipient/file/action tests, picker and Studio regressions. Old CSS fails new nested-scroll assertion. Predecessor hosted history failure and live/native acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
