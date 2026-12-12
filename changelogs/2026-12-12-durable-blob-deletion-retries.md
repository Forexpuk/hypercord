# Durable blob deletion retries — 2026-12-12

## Changes

- Persist blob deletion intents in SQLite in the same transaction that removes blob metadata; reconcile pending filesystem removals on startup and during periodic cleanup.
- Keep deletion intents until both blob and upload artifacts are removed successfully; retry failed filesystem cleanup rather than silently losing the work.
- Make blob-ID reuse atomic with pending-queue cancellation. A reservation now fails and rolls back if the stale deletion intent cannot be cleared.
- Stop reconciliation immediately when queue completion fails, leaving the durable record for the next cleanup pass instead of looping indefinitely.

## Security and data-integrity impact

- Prevent orphaned encrypted blob/chunk files after process interruption and prevent stale deletion records from being treated as completed.
- Path cleanup validates canonical UUID identifiers before constructing filesystem paths.
- No HTTP API or blob wire-format changes.

## Verification

- Added SQLite failure-injection coverage for queue cancellation during ID reuse and reconciliation failure/retry behavior.
- Historical exact-head `7e185b8d201dcf83880bc6158259f313a44d0d48`: [CI 48915864182](https://github.com/Forexpuk/hypercord/actions/runs/48915864182) passed, including server race tests, go vet, and server protocol/live browser E2E. [Security 48915853858](https://github.com/Forexpuk/hypercord/actions/runs/48915853858) failed at locked Android dependency resolution for license detection; no Security pass is claimed for that head.
- Local integration with main `40eab78898960d8e0ba9bdc11739d0c30e8538a9`, pre-documentation tree `2bd7766d486d59c6e05a031d76f8c8cf70b191ec`: `go test -race -v -count=1 -timeout=90s ./cmd/server ./internal/store ./internal/api -run 'Test.*(Blob|Upload|Chunk|SharedMedia|ReconcilePending)'` passed 29 top-level tests with zero skips, including reopen, failed-unlink retry, queue completion failure, and interrupted staging cleanup. `go vet ./cmd/server ./internal/store ./internal/api ./internal/mcp` passed. Both conflicting regression functions were preserved unchanged. No full local cross-platform E2E or hosted gate pass on the new integration commit is claimed; fresh CI and Security remain required.

## Recovery and operational limitations

- Normal reconciliation is automatic on startup and subsequent cleanup passes; no manual migration or action is required for the normal retry path. A persistent storage or database error requires operator diagnosis and restoration of healthy storage access before automatic cleanup can finish. Retain the pending records; do not treat a failed removal as completed.
- This queue retries physical removal of already deleted objects; it is not a backup or a mechanism for restoring deleted ciphertext. Local regression fixtures do not establish production crash-recovery acceptance or off-host backup recovery.

## Shared SFU test reliability follow-up

- On integration head `a326338ff6189e4ff44e86424cd9ab870f8ef061`, [CI 49002670522, Server / Go job 150722888472](https://github.com/Forexpuk/hypercord/actions/runs/49002670522/job/150722888472) failed with a race detector report in `TestManagerDirectMuxConnectsAndReportsTelemetry`. The test read its captured candidate slice for logging without the mutex already used by the asynchronous writer. The SFU package was identical to the then-current main.
- A test-only Kilo-generated correction adds the existing mutex around that log read; all assertions and production files are unchanged. On local pre-documentation tree `5efc8697f327a4af63c326b1781c94fbd7db54d9`, `go test -race -v -count=30 -timeout=90s -coverprofile=<temporary file> ./internal/sfu -run '^TestManagerDirectMuxConnectsAndReportsTelemetry$'` passed all 30 repetitions; `go vet ./internal/sfu` passed. Five repetitions before the correction also passed locally, so the original race evidence is the hosted report, not a local reproduction.
- The full local SFU run was not green: two unrelated media-connectivity tests failed, and the 90-second package deadline expired. Both connectivity failures were reproduced against unchanged SFU sources and identical Go dependencies in the previously validated #174 worktree (`22c992829f762b5817a9b00219bcef9536fc4249`). This establishes that those failures predate the two-line correction, not their underlying cause. Local Go 1.26.8 differs from hosted Go 1.26.12. No full SFU or cross-platform E2E pass is claimed; fresh hosted gates remain mandatory. No manual action or migration is introduced.
