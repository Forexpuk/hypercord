# PLAN: Measurement-first WebSocket and FCM follow-up

## Owner request
Proceed after PRs #15 and #16 using a fresh worktree from latest `origin/main`, add repeatable Go measurements for WebSocket fan-out and the bounded FCM queue, verify slow/cancelled behavior deterministically, and report results without implementing sharding or retries.

## Acceptance criteria
- Separate isolated feature worktree based on `origin/main`.
- Go benchmarks cover representative 10/100/1000 client and room sizes.
- Slow WebSocket consumer and cancellation behavior are represented where supported.
- FCM queue benchmark proves the 128-slot bound and one rejected overflow slot.
- Worker cancellation is checked deterministically.
- No performance pass threshold is hardcoded.
- Results distinguish local benchmark measurements from production-scale load.

## Completed
- Created `feature/measurement-first-followup` worktree at `origin/main`.
- Added `server/internal/ws/hub_benchmark_test.go`.
- Covered global broadcast fan-out for 10/100/1000 fast and slow clients.
- Covered fast `SendToUser` room delivery for 10/100/1000 devices.
- Covered FCM queue capacity, generic queue capacity, and in-flight worker cancellation.
- Existing deterministic tests cover queue saturation, worker concurrency, and worker shutdown cancellation.
- Ran targeted WebSocket/FCM tests and race tests.

## Environment
- Linux amd64.
- Go 1.26.8.
- Intel Xeon E5-2696 v3.
- 72 logical CPUs.
- 265 GB host memory reported by `free`.

## Not implemented
- No sharding.
- No FCM delivery retries.
- No hardcoded performance pass thresholds.

## Remaining
- Final diff review and review handoff.
