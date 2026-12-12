# RC9 fixed Studio dialog chrome

- Standard Studio dialogs keep headers and actions fixed while the content scrolls, including ordinary opens without stored height. Bound form content, preserve the settings grid and existing sized-dialog behavior, and provide footer spacing and wrapping.
- No changes to callbacks, permissions, storage, dependencies or backend.
- Verification: TypeScript, 644 Vitest tests, 57 Node security tests, production build, npm audit (0 findings); Firefox 210 client-flow checks with real Go/browser crypto exchange; Chromium actual profile/files dialogs in four viewport sizes and both default/saved heights, action hit testing and focus restoration. Previous stylesheet fails the new default-height regression. Composer, call/PiP, scroll/history and peer/DM/audio regression suites pass.
- The previous hosted WebAudio failure is resolved on 5d29631: Web and Security passed, log confirms the null sink and actual meter test. Fresh CI for this change still required. Remaining specialized resize/placement, other dialogs, connection recovery and full native/visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
