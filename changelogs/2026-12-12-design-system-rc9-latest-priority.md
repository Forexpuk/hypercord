# RC9 latest navigation priority

- Make cached and network jumps to latest supersede pending same-channel pagination and stale anchor restoration. Preserve background newest reconciliation for cached jumps, unrelated channel loads and pending local sends.
- Track request ownership and cancellation so late responses cannot overwrite the latest window or release a newer request. Explicit retries can proceed before an aborted transport settles.
- Verification: TypeScript, 677 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 218 client-flow checks with real Go/browser exchange, Chromium history/scroll in both motion modes, peer/DM/RTC and separate Firefox virtualization regression. The previous hook fails the new cached pagination conflict test. Live server reconnect and native/visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
