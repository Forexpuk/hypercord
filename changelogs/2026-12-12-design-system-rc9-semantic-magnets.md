# RC9 semantic active-island magnets

- Match the 24px soft attraction curve, six-pixel drag threshold and release snap. Add composer-side and side-panel semantic targets where real space permits; exclude occupied control rectangles from valid positions.
- Preserve committed semantic placement across viewport changes, cancelled gestures, temporary target loss and reload. Existing per-account preferences, keyboard reset and PiP remain compatible.
- Verification: TypeScript, 649 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 211 client-flow checks with real Go/browser exchange. Chromium trusted pointer preview, panel-left and composer-right snapping in actual wide DM layout, safe resize/reload; existing call/PiP, Studio, composer, history/scroll, peer/DM/RTC regressions pass. Composer-left is covered by geometry unit tests. Exceptional viewports with insufficient free space retain the prior fallback.
- Previous hosted Web and Security gates passed. New combined CI, incoming independent placement, screen-share presentation geometry and native/full visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
