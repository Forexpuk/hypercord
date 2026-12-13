# Bound WebSocket call-cancellation state

## Cause and affected components

`server/internal/ws/hub.go` retained cancellation records for call claims and user-addressed hangups even when no offline signal was queued. Expiry cleanup was coupled to later offline-signal queue activity, so normal online call traffic could accumulate expired records indefinitely.

## Behaviour before and after

- Before: the cancellation map had no entry cap and could grow with distinct call identifiers; expired entries were not reclaimed unless an unrelated offline signal was queued.
- After: the map is capped at 4,096 records. Existing records can be refreshed at capacity; active records are never evicted to admit a different cancellation. When the cap is saturated, the Hub fails closed for call-notification delivery until the latest unrecorded cancellation would have expired (the existing 60-second TTL). This deliberately trades temporary notification availability for preserving cancellation semantics.
- Expired records and pending-signal accounting are reclaimed by a lifecycle-managed maintenance worker, with throttled opportunistic cleanup on cancellation/queue activity. The worker shares the existing push-worker context and is joined at shutdown.

## Security and compatibility impact

No wire format, API, database schema, client contract, or persistence format changes. The overflow path is intentionally fail-closed and may temporarily suppress call notifications server-wide under sustained cancellation-cache saturation. Live signaling transport and unrelated message notifications are unchanged.

## Verification

- `go test -p 1 -parallel=1 ./internal/ws -count=1 -timeout=600s` — PASS (`hypercord/server/internal/ws`, 248.214s).
- Focused race suite covering bounded overflow, maintenance expiry, queue reclamation, sender-device cancellation isolation, and deferred handoff authority — PASS (2.060s).
- `go vet ./internal/ws`, `gofmt`, and `git diff --check` — PASS.
- Full `go test -race ./internal/ws` did not complete within 900s: it timed out in the existing `TestQueuedVoiceAdministrativeEvictionKeepsReplacement/access_revoked/invalid-sfu` ICE/UDP transport scenario. The normal full package suite passed. This race-suite limitation is not represented as a pass and remains separate from the cancellation regressions.

## Operational actions

None. No deployment, data migration, or configuration change is required.
