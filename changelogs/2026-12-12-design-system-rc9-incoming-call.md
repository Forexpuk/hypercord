# RC9 incoming call island and playback ordering

Reason: match the supplied RC9 incoming audio call UI while retaining explicit consent for consequential call choices.

- Before: fixed generic incoming dialog; SFU metadata recovery could release mute before applying the saved volume.
- After: compact incoming audio island with caller avatar, responsive 36/44px icon controls, viewport/primary-conversation placement and active-island avoidance. Video, E2EE enable and call replacement retain visible warnings and labeled consent actions in an expanded variant. Original call callbacks are unchanged. Apply volume before unmuting and hold mute while replacing the playback source.
- No new dependencies, permissions, storage, server, signaling or encryption changes. Independent incoming dragging/persistence is not implemented. Existing active-call and PiP behavior retained.
- Verification: TypeScript, 640 Vitest tests, 57 Node security tests, production build, npm audit (0 vulnerabilities); Firefox 204 client-flow checks, 205 with actual Go/browser crypto exchange; Chromium incoming/active island at 1366x900, 1024x768 and 390x844 and peer/DM/audio regressions. Real RTC receiver regression fails at volume 1.0 with previous playback code and passes with 0.37 applied before mute release. Incoming UI tests exercise real browser layout and controlled offer callbacks, not a live server-mediated call.
- Hosted CI on the preceding head failed the WebAudio mic assertion despite local success. New diagnostics added; cause not confirmed and full remote CI/review required. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
