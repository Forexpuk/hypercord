# RC9 history, preview and roster review follow-ups

Reason: correct six remaining history/preview review findings and a reproduced hosted CI roster race.

- Abort pending latest navigation on new input or context changes; clear unread-below at the active-channel/session boundary. Known unrelated-channel delivery no longer invalidates a valid latest fetch. Reject an un-installable newest page instead of clearing the newer marker when pending sends consume capacity.
- Use the authorized newest HTTP history for the DM preview, including empty history, with snapshot/revision checks and revalidation on competing events. Wheel frames respect external scroll-anchor restoration. Focus-layout drawers no longer close on the desktop breakpoint's passive mount effect.
- No dependency, protocol, API, cache-capacity or backend changes. The existing bounded cache, delivery behavior, authorization and stale-response guards remain.
- Verification: TypeScript, 642 Vitest tests / 88 files, 57 Node security tests, production build, npm audit (0 findings); Firefox 205 client-flow checks with real Go/browser crypto exchange; Chromium scroll/history, peer/DM/audio and incoming/active island regressions across documented viewport sizes; Firefox chat virtualization. The previous roster effect reproduces the enhanced browser fixture failure; corrected effect passes. The history and preview fixtures use controlled HTTP/arrival events; no full server-signaled or native runtime acceptance.
- Hosted CI on ce9afe8 failed at roster opening; Security passed. The earlier hosted WebAudio mismatch still needs verification on the revised head. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
