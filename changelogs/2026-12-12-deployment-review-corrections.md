# Deployment review corrections — 2026-12-12

- Use the already-pulled immutable candidate during legacy startup; avoid a second registry request during downtime.
- Clear a pre-start recovery marker only after successful recovery of the verified previous image; retain the fence if the restart, health, identity or marker verification fails. Do not restart the old binary after possible candidate execution.
- Require trusted regular files for both backup dependencies of the production entry point and keep the documented installation list and isolated SSH test fixture aligned.
- Verified failing-before/passing-after shell and Python regressions, 106 nonproduction tests, ShellCheck and disposable SSH E2E. No live deployment was performed.

## Follow-up

- Keep successful candidate execution distinct from pre-start recovery even on SIGTERM during completion bookkeeping.
- Refuse a missing cached backup utility during production downtime instead of attempting a registry pull. Strengthen production free-space policy coverage.
- Local shell and Python suites passed. The disposable Docker promotion and restore sections passed before the command timeout; complete exact-head CI remains required.
