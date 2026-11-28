# P2P DataChannel backpressure regression — 2026-11-28

## Implementation

- Extracted `waitForP2PDataChannelDrain` from the Flutter WebRTC send loop and use it in the native E2E harness as well.
- The helper reads the native buffered amount, applies a 256 KiB high-water mark and 50 ms polling, tracks monotonic drain progress and enforces a 120-second no-progress timeout. Cancellation and channel closure abort immediately; negative native buffer values fail closed.
- Injected the clock and delay for deterministic tests. Added telemetry hooks so the native harness reports peak buffered amount and actual wait count.

## Verification

- P2P Flutter tests: **26/26 passed**, including 7 new backpressure cases.
- Full Flutter tests: **80/80 passed**; analyze reports 9 info-only deprecations; Flutter Web release build passed.
- Native Linux WebRTC E2E: three consecutive successful 32 MiB authenticated transfers, 683 SCTP frames each, byte-exact verification and completion acknowledgement. Durations: 9.757 s, 9.710 s, 9.605 s.
- `peakBufferedAmount=0` and `backpressureWaits=0` in all native loopback runs. The shared production helper is exercised, but actual congestion/waiting is not; isolated constrained-network E2E remains required.
