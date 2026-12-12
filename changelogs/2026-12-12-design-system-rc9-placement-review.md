# RC9 placement, scroll and legacy composer review follow-ups

- Preserve untouched-axis intent during active and incoming island keyboard moves; remove the obsolete duplicate magnet policy and test the actual placement implementation.
- Respect native overscroll containment for short scroll containers. Retain a valid legacy composer cap without field-sizing or dynamic viewport units.
- Strengthen real PiP pointer-capture cancellation evidence by asserting movement and ownership before rollback.
- Verification: TypeScript, 665 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 216 client flows with real Go/browser exchange. Chromium trusted wheel/drag, placement, incoming/PiP, and composer in nine viewport/feature combinations. Legacy feature rejection is simulated in Chromium; native/live-call and complete visual acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
