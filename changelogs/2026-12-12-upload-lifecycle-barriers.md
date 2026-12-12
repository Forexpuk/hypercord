# Upload lifecycle barriers — 2026-12-12

## Changes

- Serialize chunk commits against upload completion using a reference-counted per-upload read/write lock and re-check upload state after staging the request body.
- Serialize individual deletion against chunk commits and completion using the same per-upload write barrier.
- Add a server-wide lifecycle read/write barrier so delete-all waits for active create/chunk/complete/delete operations and prevents new ones until metadata and filesystem cleanup finish.
- Keep chunk bytes in a staging file outside the upload directory until the per-upload commit barrier is held; stale writers are rejected after completion/deletion.

## Security and data-integrity impact

- Prevent stale chunk writers from recreating upload directories or leaving chunks after completion or deletion.
- Delete-all now executes as a barrier across the upload lifecycle; ordinary independent upload operations remain concurrent under shared lifecycle reads and per-upload locks.
- No API or persisted data format changes.

## Verification

- Added deterministic concurrency regressions for stale chunk-after-completion, concurrent completion single-winner, single-file deletion waiting for an in-flight chunk commit, and delete-all waiting for an in-flight upload lifecycle operation.
- Follow-up review moves network body reads outside the global lifecycle barrier for both create and chunk routes. Chunk commits revalidate the upload under the global and per-upload barriers. Startup removes only recognized abandoned regular chunk staging files before accepting requests; no live request cleanup is performed.
- The new actual HTTP stalled-chunk/delete-all regression failed before the fix and passed afterward. The stale-writer test now waits for the server-side body read and uses bounded request completion. `go test -count=1 -race -timeout=90s ./internal/api -run 'TestStaleChunkWriter|TestConcurrentCompleteUpload|TestDeleteFileWaits|TestDeleteAll|Test.*File|Test.*Blob|Test.*Upload'` passed (64.993s); `go test -count=1 -race ./cmd/server` (1.023s), `go vet ./internal/api ./cmd/server`, server build and diff check passed after integrating main `2270ce0b4494bd5d11d3f430d3a1178095cec31a`.
- An isolated real server startup removed a recognized abandoned staging file, preserved an unrelated file, returned HTTP 200 on `/healthz`, and shut down normally. The test simulates interrupted staging with an on-disk fixture; a live process crash was not induced.
- Full hosted gates and full API suite are still required. Single-server storage ownership is assumed; durable blob deletion/reconciliation remains separate (PR #172). No deployment is claimed. Operators must retain exclusive server ownership of the data directory during startup; no manual migration is required.

Follow-up review after integrating main `c63c18b907a3b1b2b79c63d5aea5971cfea2c600`: generated cleanup fixtures use actual `CreateTemp` staging files, malformed sibling names and a matching directory, and verify preservation and idempotence (30,425 fuzz executions). The lock-reference model checks one lock per live upload, reference counts, idempotent release and eventual reclamation (22,914 fuzz executions); a concurrent overlap test exercises 32 holders across eight rounds. Both 15-second fuzz runs passed, followed by targeted upload/cleanup race tests and `go vet`. No new product behavior was introduced by these tests. The single-server assumption and actual-crash acceptance limitation remain.
