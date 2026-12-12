# RC9 DM preview expiry

- Preserve the server's nullable Unix-second expiry in decoded messages and the sidebar projection. Hide expired cache and HTTP previews, prevent expired live events from advancing the sidebar, and refresh a settled snapshot at its deadline.
- Recheck on tab focus/visibility, bound and clean up timers, and do not resurrect expired text when the server still returns an expired record. Existing history storage and authorization are unchanged; this is not physical deletion from all caches.
- Verification: TypeScript, 677 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 217 client-flow checks with real Go/browser exchange, and Chromium peer/DM/RTC and real stalled-body regression. Five new production regressions fail on the preceding implementation. Physical/native and live-server acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
