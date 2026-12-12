# RC9 independent incoming notification placement

- Add a draggable, keyboard-accessible caller-information area and independent account-scoped incoming position. Reuse the RC9 magnet, preserve committed coordinates on cancellation, and reset via Home.
- Avoid the current active call island and open PiP when free space permits; temporary collision avoidance does not overwrite the saved position. The existing Single Active Call/Voice Rule and all accept/decline/E2EE consent callbacks remain unchanged.
- Verification: TypeScript, 651 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 212 client-flow checks with real Go/browser exchange. Chromium trusted gestures, cancellation, offer replacement, reload, account isolation, active/PiP avoidance and decline at three resolutions; existing browser regression suites passed. Controlled UI offers are not a live signaling or native call test. Very constrained viewports retain the existing fallback.
- Full visual and native acceptance and presentation geometry remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
