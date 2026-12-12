# Bounded RC9 DM preview requests and history authority

- Give each preview request a 15-second deadline including response body parsing; abort stalled requests, free queue slots, ignore late results and retain settled authority.
- Prevent pending full-history preview projections from overriding an intervening ID-only mutation; reconcile through the existing authorized preview loader.
- Verification: TypeScript, 667 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 216 client-flow checks with real Go/browser exchange. Chromium peer/DM/RTC audio at two viewport sizes and a real HTTP server with three stalled bodies; the next queued request completed after the deadline. Both new unit regressions fail on the preceding loader. Full live/native and visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
