# RC9 search and attachment dialog chrome

- Match the rendered search/file surfaces, header, dimensions and search fields; use compact highlighted search references and independently scrolling results. Preserve current-conversation search, filters and explicit navigation actions.
- Move the existing native file sort into the compact search toolbar while retaining channel filtering, selection, decrypted preview and file actions.
- Verification: TypeScript, 680 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 221 client-flow checks with real Go/browser exchange, Chromium reference comparison at five sizes, Studio and settings regressions. Previous CSS fails the material assertion. Gallery thumbnails, remaining dialogs, live server and native acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
