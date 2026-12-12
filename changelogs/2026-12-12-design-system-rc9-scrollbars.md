# RC9 scrollbar geometry and scroll preferences

Reason: adapt the existing React workspace to the supplied Design System v1.4 RC9, not replace production behavior with prototype mocks.

- Before: CSS standard scrollbar properties could override 7px WebKit pseudo-elements; context menus were missed; motion was a boolean and the workspace lacked an explicit latest-message button.
- After: 5 CSS px arrowless bars in supported shell/studio/context-menu regions, preserve idle/active thumb and forced-colors fallback. Settings → Appearance offers Off, Low, Medium, High; saved booleans migrate without losing other preferences. RC9 wheel and explicit latest-message timing, interruption and reduced-motion behavior are implemented. The explicit latest action appears more than 32px from the bottom. Existing automatic live delivery and channel restoration are unchanged.
- Components: shared template stylesheet and layout, TemplateWorkspace, shared settings selector, scroll-preferences/smooth-wheel, Core localization catalogs and browser regressions. No transport, persistence schema, security, native bridge or dependency changes. No manual migration required.
- Verification: `cd web && npm run typecheck && npm test && npm run build` (84 files, 615 Vitest and 57 Node security tests; build PASS), `npm audit --audit-level=high` (0 findings), `npm run test:e2e:client-flows` (182 Firefox checks), `npm run test:e2e:chat-virtualization` (PASS). `xvfb-run -a python web/e2e/design-system/scrollbars.py` and `python web/e2e/design-system/scroll-preferences.py` (after client-flow build) passed in Chromium, including forced colors and reduced motion.
- Limitations: Chromium/Firefox browser fixtures only for this slice. WebKitGTK/Windows/Android native runtime, full production UI and reference visual parity are not verified; in-conversation unread-count label on the latest action remains open. No manual actions required. Remote review and CI on the revised head remain required.

See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
