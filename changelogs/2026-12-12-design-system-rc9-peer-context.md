# RC9 participant context and cached DM previews

Reason: adapt the existing React workspace to the supplied RC9 participant and direct-message presentation without simulating calls or chat history.

- Before: call volume was available in per-stream settings but not on participant context surfaces; DM navigation listed names without message previews and used a substring fallback for peer association.
- After: roster, voice directory/dialog and call tiles expose participant context interactions. Identified live remote audio streams share a local volume adjustment and independent mute/unmute; global deafen retains priority. DM navigation displays the latest available cached nondeleted message and a localized bold own-message prefix. Known-incomplete or unavailable cache entries are labeled explicitly; association requires an exact DM pair.
- Components: TemplateWorkspace, TemplateCallSurface, TemplateDialogs, existing page-to-workspace message-cache projection, workspace-peer-controls, Core localization catalogs and template stylesheet. No new API, server change, dependency, plaintext storage, signaling or authorization change. No manual migration required.
- Verification: `cd web && npm run typecheck && npm test && npm run build` (85 files, 621 Vitest and 57 Node security tests; build PASS), `npm audit --audit-level=high` (0 findings), `npm run test:e2e:client-flows` (186 Firefox checks); `python web/e2e/design-system/peer-context.py` after building the fixture (four scenarios each at 1366×900 and 1024×768 in Chromium). The browser fixture checks actual HTMLAudioElement state using synthetic live MediaStreams; it does not establish network-call or audible-output acceptance.
- Limitations: no new history fetch for unopened DMs or durable user-level preferences across replacement stream IDs. The controls only operate on current identified live streams. Native Windows/Linux/Android runtime, physical touch input and full RC9 visual parity remain unverified. Fresh remote CI and review required.

See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
