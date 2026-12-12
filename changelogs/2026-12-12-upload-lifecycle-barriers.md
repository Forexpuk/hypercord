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
- Full API package tests, race tests, `go vet`, and API E2E suite are required on the corrected commit.
