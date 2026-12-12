# RC9 durable participant audio preferences

Reason: retain participant volume and mute across media stream replacement and match the supplied RC9 context controls.

- Before: stream-ID-only preferences had no account binding and replacement streams could return to full volume; controls required an existing live stream.
- After: validated account-scoped durable peer settings, bounded to 200 entries; independent mute and volume; current call's owner-bound per-stream overrides; unattributed SFU audio muted until metadata arrives. Peer mute and global deafen retain priority. Settings can be edited without an active stream and restored when the same peer reconnects.
- Components: participant audio preference helper/hook, call manager, page, call surface and workspace; corrected context-menu reclamping and equal-timestamp pending DM ordering. The old unscoped storage key remains untouched because ownership cannot safely be inferred. No backend, signaling, E2EE or permission changes. No manual migration required.
- Verification: TypeScript, 87 Vitest files / 634 tests, 57 Node security tests, production build, npm audit (0 findings), Firefox client flows (197 checks), Chromium peer/context/audio fixtures at 1366×900 and 1024×768, Firefox media and P2P E2E. The new browser regression verifies real local RTC inbound audio RTP and actual receiver-stream playback element settings after replacement, as well as account isolation and remount. A real server-mediated SFU reconnect, physical audio output and native clients remain unverified.
- See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md). Fresh remote CI/review required.
