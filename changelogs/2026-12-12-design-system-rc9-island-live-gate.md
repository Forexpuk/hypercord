# RC9 island obstacle traversal and live account settings regression

- Allow keyboard movement across an occupied region to the nearest legal position, preserving the other axis's durable intent. Reproduce the original obstruction using real browser arrow keys.
- Update live Firefox account entry, profile and security navigation to the unified settings surface; retain all existing protocol and account assertions and add real server-confirmed profile persistence.
- Verification: both real server/Firefox subtests pass (38 checks each) on the isolated predecessor with the repaired test; combined branch passes 686 Vitest, 57 Node security, 222 Firefox client-flow checks, production build and targeted Chromium island/DM regressions. Combined hosted integration and remaining acceptance are open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
