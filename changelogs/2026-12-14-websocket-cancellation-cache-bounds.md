# Bound WebSocket call-cancellation state

## Cause and affected components

`server/internal/ws/hub.go` retained cancellation records for call claims and user-addressed hangups even when no offline signal was queued. Expiry cleanup was coupled to later offline-signal queue activity, so normal online call traffic could accumulate expired records indefinitely.

## Behaviour before and after

- Before: the cancellation map had no entry cap and could grow with distinct call identifiers; expired entries were not reclaimed unless an unrelated offline signal was queued.
- After: the map is capped at 4,096 records. Existing records can be refreshed at capacity; active records are never evicted to admit a different cancellation. When the cap is saturated, the Hub fails closed for call-notification delivery until the latest unrecorded cancellation would have expired (the existing 60-second TTL). This deliberately trades temporary notification availability for preserving cancellation semantics.
- Expired records and pending-signal accounting are reclaimed by a lifecycle-managed maintenance worker started by the server regardless of whether FCM is configured; it has its own cancellation/join lifecycle and is stopped during shutdown.
- A tracked earliest-expiry watermark bypasses the 30-second opportunistic sweep throttle only when an entry may actually have expired. At capacity, expired slots are reclaimed before overflow suppression is declared, while repeated cancellations against a genuinely full live cache avoid a full-map scan on every event.

## Security and compatibility impact

No wire format, API, database schema, client contract, or persistence format changes. The overflow path is intentionally fail-closed and may temporarily suppress call notifications server-wide under sustained cancellation-cache saturation. Live signaling transport and unrelated message notifications are unchanged.

## Verification

- `go test -p 1 -parallel=1 ./internal/ws ./cmd/server -count=1 -timeout=900s` — PASS (`hypercord/server/internal/ws`, 241.296s; `cmd/server`, 0.164s).
- Focused race suite covering bounded overflow, reclaim-before-overflow, maintenance expiry without FCM, queue reclamation, sender-device cancellation isolation, and deferred handoff authority — PASS (2.042s).
- `go vet ./internal/ws ./cmd/server`, `gofmt`, and `git diff --check` — PASS.
- The full package race suite was not run on this final candidate; only the focused race suite above is claimed.

## Operational actions

None. No deployment, data migration, or configuration change is required.
