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
- Store and server package tests, race tests, `go vet`, and startup-recovery tests are required on the corrected commit.
