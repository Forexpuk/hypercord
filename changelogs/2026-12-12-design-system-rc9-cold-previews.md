# RC9 cold-start direct-message previews

Reason: match RC9's sidebar preview behavior without requiring users to open each conversation or storing new plaintext data.

- Before: previews depended on the bounded decrypted history cache; unopened DMs showed an unavailable state even if the server had messages.
- After: one authorized latest-message request per exact DM pair, bounded concurrency (three per loader), shared message decoder, memory-only presentation projection and authoritative empty/denied states. Message events, reconnect and room-key updates revalidate the preview; session and request revisions prevent stale publications. Cache fallback and pending local sends remain available where appropriate.
- Components: separate preview loader/hook, existing chat and WS event wiring, TemplateWorkspace, page wiring and auth request-session guard. No new server endpoint, dependency, plaintext storage, cryptographic protocol, permission or read-receipt change. A late HTTP 401 from a previous token cannot clear the current session; current-token 401 retains logout cleanup. No migration needed.
- Verification: TypeScript, 86 Vitest files / 629 tests, 57 Node security tests, production build, npm audit (0 findings), Firefox client flows (193 checks), Chromium peer/context/cold-preview flows at 1366×900 and 1024×768. Existing Go server private history ACL test passed. Browser fixtures use real React auth/chat hooks and actual message decoding with controlled HTTP responses, and invoke the existing preview invalidation callback; no live end-to-end network/WebSocket preview run or native wrapper validation.
- Limits: separate connection-recovery branch still needs normal integration review. Per-user audio settings across stream replacements and full RC9 visual/native parity remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).

## Refresh continuity and live-event follow-up

Still-authorized ready, empty and denied snapshots survive same-session refresh and transient request failures. Confirmed newer messages on the current session's socket advance settled previews directly; pending authorization and explicit invalidations still require HTTP reconciliation. No new persistence, API or dependency. Combined verification: TypeScript, 637 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox 198 client-flow checks and targeted Chromium scroll/preview/audio scenarios. Controlled HTTP and callback fixtures do not establish full server-mediated WebSocket or native runtime acceptance.
