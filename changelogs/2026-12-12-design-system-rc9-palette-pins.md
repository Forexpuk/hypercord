# RC9 command palette and pinned messages

- Match the populated palette and pins window material, geometry and reference rows; keep real commands, exact message navigation and existing server pin action.
- Fix palette traversal to follow rendered groups, expose the active option and keep keyboard selection visible. Preserve command identity across locale changes; no accidental retargeting. Unpin waits for authoritative message state instead of hiding a row optimistically.
- Verification: TypeScript, 680 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 221 client-flow checks with real Go/browser exchange, Chromium approved-reference comparison at five sizes plus workspace/search/file regressions. Previous palette fails the visible-selection assertion. Actual server unpin, remaining review, gallery/dialogs and native acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
