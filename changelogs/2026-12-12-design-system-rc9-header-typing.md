# RC9 header actions and typing strip

- Group participants and pinned messages, place pins in a native disclosure at <=440px, keep search and command palette accessible, and preserve focus and existing callbacks.
- Move the localized typing indicator to a reserved 26px footer slot, with a polite live announcement and motion preferences. Real channel-specific typing state remains authoritative.
- Verification: TypeScript, 680 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 219 client-flow checks with real Go/browser exchange. Chromium paired reference/product screenshots, shared geometry, menu and typing interactions, actual TTL, scroll and call/composer regressions pass. Previous CSS fails the reserved slot assertion. Full pixel parity, live backend and native acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
