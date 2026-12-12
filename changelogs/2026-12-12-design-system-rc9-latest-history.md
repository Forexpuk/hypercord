# RC9 newest history navigation and boundary scrolling

Reason: verified review findings in PR #186 and the remaining RC9 unread-below indicator.

- Before: the explicit latest action could stop at an older bounded window; instant navigation could be ignored by restore-scroll suppression; repeated wheel input at a queued boundary could fight native scrolling.
- After: newest history is loaded when needed through the existing authenticated/decrypted history pipeline, pending sends survive, stale requests are rejected, and the UI has a real unread count and retry state. Explicit completion synchronizes actual bottom state independently of restore suppression; repeated boundary input is consumed while the glide is pending.
- Components: TemplateWorkspace, useChatMessages, page wiring, bounded history-window helper, smooth-wheel, localization and browser fixtures. No new endpoint, dependency, signaling, cryptography, authorization or server change. The conservative request generation may require retry if any message-state mutation occurs during the fetch.
- Verification: TypeScript, 623 Vitest tests, 57 Node security tests, production build, npm audit (0 findings), Firefox chat virtualization and targeted history/localization tests; real Firefox client-flow fixture (189 checks); Chromium ordinary/reduced motion (three new latest-history and four scroll-profile checks per mode), and trusted repeated wheel events (2/2 intercepted and monotonic scroll). The new history fixture uses real application decryption and hook/UI with controlled API responses, not a live backend.
- Limitations: native runtime, full network-call and production UI acceptance remain open. No manual migration. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).

## Deferred dialog close follow-up

GitHub CI run [48983569798](https://github.com/Forexpuk/hypercord/actions/runs/48983569798) failed at the low-profile wheel destination assertion. A late dialog close could cancel a new, unrelated feed animation. The scroll helper now cancels only animations contained by the closed dialog and ignores a stale close when that dialog is open again. Existing input and reduced-motion cancellation remain intact. The browser fixture explicitly delivers an unrelated close during both wheel and latest navigation.

Strict standalone TypeScript compilation passed; six controlled event/RAF scenarios passed after the change (four failed on the exact previous blobs). Full Firefox/browser CI on the revised head remains pending. No dependency, backend, permission or encryption changes; no manual migration.
