# RC9 preview continuity and corner persistence review fixes

- Keep responsive dimensions automatic during single-axis corner movement and restore original size entries when returning to the origin.
- Preserve settled DM previews during superseded refresh requests without weakening authorization. Keep own pending sends eligible when the newest confirmed history is missing.
- Verification: three reproducible regressions fail before the fixes and pass afterward; 682 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 221 client-flow checks with Go/browser exchange, Chromium Studio/PiP and peer/DM regressions, real stalled HTTP body deadline. Remaining review and live/native acceptance are open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
