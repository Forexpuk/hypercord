# Voice call reliability investigation

## Request

Investigate unpredictable voice call drops end-to-end, identify and reproduce a concrete race or timeout defect, implement a minimal fix, validate it, and open a pull request against `main` from an isolated worktree based on the latest `origin/main`.

## Acceptance criteria

- [x] Trace WebRTC signaling, ICE recovery, SDP state, tracks, cleanup, and server WebSocket signaling.
- [x] Identify a concrete race and add a deterministic regression test.
- [x] Implement the smallest reliable correction without changing the signaling protocol.
- [x] Run Web tests, typecheck, dependency audit, and production build; run server tests if server code changes.
- [x] Commit and push only scoped voice-call changes and open [PR #20](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/20) against `main`.

## Scope

Only the Web client's ICE-restart path and the directly related test, changelog, and task documentation. No Android or server changes.

## Findings and implementation

An ICE restart had only one scheduled attempt. If that timer fired while another SDP renegotiation had moved the peer connection out of `stable` (or did so while `createOffer()` was pending), `setLocalDescription()` could fail. The catch silently discarded the error and the timer was not rescheduled, so the peer could remain disconnected indefinitely. A failed signaling send had the same one-shot behavior.

The ICE restart helper now defers until signaling is stable, rechecks both ICE and SDP state after asynchronous offer creation, rolls back an offer when it cannot be sent, and reports retryable outcomes. The caller schedules another bounded-delay attempt after retryable results or errors; a connected ICE state still cancels pending recovery.

## Progress

- [x] Create a fresh `fix/voice-call-drop-race` worktree from `origin/main` at `f1be8bc`.
- [x] Add deterministic coverage for active SDP negotiation, negotiation state changing during offer creation, ICE recovering during offer creation, and unavailable signaling.
- [x] Implement the retryable ICE restart flow in `web/src/lib/ice-restart.ts` and wire it into `web/src/app/page.tsx`.
- [x] Pass Web tests (107 Vitest tests and 14 Node security tests), typecheck, production build, and `npm audit --audit-level=high` (0 vulnerabilities).
- [x] Commit, push, and open the requested PR.

## Remaining caveat

The regression uses a deterministic mocked `RTCPeerConnection`; this host did not exercise an actual network interruption and recovery in a browser-to-browser call.
