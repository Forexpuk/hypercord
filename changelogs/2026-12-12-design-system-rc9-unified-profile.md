# RC9 unified profile and settings

- Open the unified settings dialog from the account avatar with Profile first; remove the redundant gear and reuse the real account form, security and logout actions. Preserve role-gated settings and autosave for local preferences.
- Keep explicit server-confirmed profile saving with error/retry feedback, draft retention and account-scoped completion handling. Match RC9 profile controls and preserve visible focus on close.
- Verification: TypeScript, 680 Vitest tests, 57 Node security tests, production build, Firefox 221 client-flow checks with real Go/browser exchange, Chromium approved-reference comparison at five settings/profile sizes and three workspace sizes, Studio and history regressions. Previous workspace fails the unified profile assertion. No live profile PUT/logout or native acceptance was exercised; fresh hosted CI remains open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
