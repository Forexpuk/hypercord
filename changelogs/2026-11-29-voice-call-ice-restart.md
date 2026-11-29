# Voice call ICE restart recovery

## Root cause

When ICE entered `disconnected` or `failed`, the Web client scheduled a single ICE-restart attempt. Calls can concurrently renegotiate SDP when camera or screen-share state changes. If that negotiation was still in progress when the restart timer fired, the peer connection was not in the `stable` signaling state and `setLocalDescription()` could reject the restart offer. The restart handler silently swallowed that error and did not schedule another attempt. The same one-shot failure occurred if the signaling WebSocket was unavailable when the restart offer was sent. Since ICE may remain disconnected without another state transition, recovery could stall until a manual restart.

## Changes

- Extracted the restart attempt into `web/src/lib/ice-restart.ts`.
- Defer an attempt while SDP signaling is unstable, then recheck signaling and ICE state after asynchronous offer creation to avoid racing a competing negotiation or stale recovery.
- Retry after an unsent offer by rolling back its local description; retry surfaced restart errors as well. A recovered ICE connection does not send an unnecessary restart offer.
- Re-arm the existing ICE recovery timer after retryable outcomes. A connected/completed ICE event continues to cancel pending work.
- Added deterministic tests for an active SDP negotiation, the signaling state changing during offer creation, ICE recovering during offer creation, and unavailable signaling.

No WebSocket or signaling payload format changed. Existing media E2EE behavior and media tracks are unchanged; the fix only makes ICE recovery wait for a valid signaling state and retry when the signaling attempt cannot proceed.

## Verification

- `web`: `npm test` — 107 Vitest tests passed; 14 Node security tests passed.
- `web`: `npm run typecheck` — passed.
- `web`: `npm run build` — passed.
- `web`: `npm audit --audit-level=high` — 0 vulnerabilities.
- `git diff --check` — passed.
- GitHub CI workflow passed on PR #20.
- GitHub Security gate is blocked by Trivy findings in the unchanged `android/app/gradle.lockfile`: Guava 33.4.0-jre (CVE-2026-102554, HIGH) and Bouncy Castle 1.80.2 (CVE-2026-8763, CRITICAL; CVE-2026-13506, HIGH). No Android files changed in this PR.
- Server tests were not run because no server code changed.

## Security impact and caveats

No change to the E2EE protocol, key handling, or signaling authorization. Regression coverage uses a deterministic mocked `RTCPeerConnection`; an actual browser-to-browser call with induced network interruption was not exercised on this host. Remediating the separate Android dependency findings remains out of scope.
