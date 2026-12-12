# RC9 committed history follow and shared Firefox audio setup

- Restore newest/forward history after the committed message window and newer marker, preserving explicit navigation ownership and saved reading position. Resume live follow only when the latest page is reached.
- Share the previously validated hosted Firefox audio preparation between PR CI and nightly, with a guard against accidental developer-machine execution.
- Verification: TypeScript, 677 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 219 client-flow checks with real Go/browser exchange, Chromium history/scroll in both motion modes, peer/DM/RTC and separate Firefox virtualization regression. The previous hook fails the forced early-frame reconnect regression. Bash syntax, environment guard and actionlint pass. New hosted/nightly execution, live server reconnect and native/visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
