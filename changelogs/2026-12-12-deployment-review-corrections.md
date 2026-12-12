# Deployment review corrections — 2026-12-12

- Use the already-pulled immutable candidate during legacy startup; avoid a second registry request during downtime.
- Clear a pre-start recovery marker only after successful recovery of the verified previous image; retain the fence if the restart, health, identity or marker verification fails. Do not restart the old binary after possible candidate execution.
- Require trusted regular files for both backup dependencies of the production entry point and keep the documented installation list and isolated SSH test fixture aligned.
- Verified failing-before/passing-after shell and Python regressions, 106 nonproduction tests, ShellCheck and disposable SSH E2E. No live deployment was performed.
