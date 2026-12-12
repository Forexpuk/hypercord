# RC9 rendered settings material and bounded preferences

- Match the actual settings dialog's RC9 graphite material, dimensions, flat preference rows, typography, close control and switches. Preserve autosave, actual role-gated categories, separate profile and existing size settings.
- Bound compact navigation to one scrollable tab strip, including in a saved short window. Preserve keyboard navigation and reveal selected categories.
- Verification: TypeScript, 680 Vitest tests, 57 Node security tests, production build, Firefox 219 client-flow checks with Go/browser exchange, Chromium reference comparison at five viewport sizes, actual settings controls/autosave and saved-window/split resizing, Studio and history regressions. Previous CSS fails the material assertion. Full profile integration, other dialog visual states, live/native acceptance and fresh hosted checks remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
