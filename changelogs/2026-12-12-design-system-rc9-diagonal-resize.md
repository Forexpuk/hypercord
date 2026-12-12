# RC9 diagonal window resizing and backdrop gestures

- Add a 24px diagonal resize handle to Studio windows using the shared size transaction. Both dimensions update and persist together; cancellation restores both. Existing individual edge controls and keyboard adjustment remain.
- PiP exposes its inward corner near a snapped viewport edge; preserve opposite edges and keep header actions reachable. The corner is keyboard accessible and localized.
- Fix modal dismissal when a cancelled resize ends outside the dialog. Only a paired outside press/click dismisses via backdrop, while native close/cancel and focus restoration remain intact.
- Verification: TypeScript, 644 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 211 client-flow checks with Go/browser crypto exchange; Chromium default/saved Studio geometry at four viewport sizes, trusted diagonal resize/cancel/reopen/reset and backdrop gesture, all four PiP corner positions and existing browser regressions. Hosted Web passed on the preceding head; fresh CI required. Native and full visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
