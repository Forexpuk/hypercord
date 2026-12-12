# Precise RC9 DM preview invalidation

- Retain the message ID for known-channel edit, deletion and checklist mutations. Keep a different settled latest preview, supersede conflicting reads, and invalidate matching projections. Existing unknown-channel safeguards remain.
- Verify account isolation using the same authorized DM channel ID for both participants, including the pending new response and late old-session responses.
- Verification: TypeScript, 670 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 216 client-flow checks with real Go/browser exchange, and Chromium peer/DM/RTC checks at two resolutions. Three new unit regressions fail on the preceding loader. Controlled browser fixtures do not establish live WebSocket or native acceptance. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
