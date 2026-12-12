# Design System v1.4 RC9 integration

Owner request (2026-12-12): integrate the supplied current HTML template into Forexpuk/hypercord. Use the template for visual and interaction fidelity and the production application for real behavior and security. Do not copy the prototype's simulated data, local mock transport or standalone script into production. Keep the approved reference HTML outside Git (local custody, consistent with the internal design specification).

Reference: `hypercord-design-system-v1.4-rc9 (1).html`, SHA-256 `723590c597870115e4d8abb2ab3c5462d3ff9f7d70dc416bd0aa42fd3b7effb5`. Reference CSS contains RC9 sections `hc-arrowless-scrollbars`, `hc-scroll-preferences`, `hc-network-recovery-v14` and `hc-user-context-and-dm-preview`; review the effective cascade, not just early prototype rules.

## Acceptance and scope

- Adapt existing Next.js/React `TemplateWorkspace`, related `Template*` components and `hypercord-template.css` incrementally; preserve existing Core/module boundary, localization and real callbacks. No backend, API, E2EE, WebRTC, permission, deployment, or native bridge changes simply for visual parity.
- Verify full populated desktop, intermediate and mobile layouts against reference: geometry, visual states, keyboard/touch, reduced motion, overflow and actual interactions. Verify Web, Windows WebView2, Linux WebKitGTK and Android WebView; do not infer native acceptance from Web tests.
- Each slice needs a targeted regression, applicable real browser tests, typecheck/build and normal CI review. No bypass of branch protection. Full production parity remains NOT_VERIFIED until all slices pass.

## Current status

Baseline inspected: `fb264830e13e8617bda2981784abc8ebc7bb790f`. Existing application already contains a prior v14 React implementation and real localization/module/transport integration. Do not rebuild it as a static HTML clone. The internal design spec describes an earlier HTML reference, not this exact RC9 revision.

| Area | State / next action |
| --- | --- |
| RC9 scrollbar geometry | Implemented in existing stylesheet: WebKit-compatible pseudo-elements enabled by resetting conflicting standard properties within the shell and studio dialogs and context menus outside forced-colors mode; 5 CSS px (10/2) for the application regions; zero-sized hidden buttons. Existing idle/active thumb token bridged across non-inheriting registered property. |
| Scroll preferences | Implemented: RC9 `off`, `low`, `medium`, `high`; legacy boolean migration (false → off, otherwise medium unless valid explicit level), localized shared selector and autosave, delegated discrete-wheel glide and explicit latest-message navigation. Real Firefox and Chromium fixture tests passed, including reduced motion in Chromium and component remount persistence. Full production/native runtime parity remains open. |
| Connection recovery / delivery | Separate active branch `feature/connection-recovery-state-20261212` observed on the development host; coordinate with it and pending outbox work rather than duplicating transport changes. Compare accepted implementation with RC9 presentation once merged. |
| User context / DM previews | Open: compare current real audio volume/mute/DM callbacks and preview state with RC9. Preserve real message and permission boundaries. |
| Shell, composer, call, dialogs, startup | Open: inspect current effective CSS/DOM and compare populated states at responsive breakpoints; port only demonstrated differences. |

## Evidence for first slice (2026-12-12)

- Real Chromium regression `xvfb-run -a python web/e2e/design-system/scrollbars.py` (Python Playwright + installed Chromium, no app dependency change): baseline failed with `scrollbar-width: thin`, 7px pseudo width and visible button style. After change, navigation, feed and resizable dialog fixture each measured actual 5px gutter and 5px horizontal/vertical CSS sizes, hidden buttons, transparent idle thumb and visible active thumb; wheel scrolling passed; emulated forced-colors retained native thin fallback. Fixture exercises actual product CSS, not full production UI.
- `cd web && npm ci --offline --no-audit --fund=false`, `npm run typecheck`, `npm test` (83 files, 611 Vitest + 57 Node security tests), `npm audit --audit-level=high` (0 findings), `npm run build`: PASS.
- Firefox `npm run test:e2e:chat-virtualization` and `npm run test:e2e:client-flows` (178 checks): PASS. Client-flow suite is a browser fixture; not a full live deployment. Vite emitted existing client-directive bundling warnings.
- No native Windows/Android/Linux runtime or full side-by-side RC9 screenshot comparison yet. Chromium regression is a local executable test; no CI workflow/dependency change was introduced in this slice. Remote CI and review remain required.

## Second slice: review follow-ups and scroll profiles (2026-12-12)

- Verified the original reference SHA-256 against the actual supplied HTML. RC9 wheel time constants: 28/54/105 ms, latest-message duration multipliers 0.7/1/1.5. Off disables custom motion. A valid explicit level takes precedence over the old boolean; retain the derived boolean for existing consumers.
- Addressed review findings on PR #186: media query now excludes active forced colors instead of requiring support for `forced-colors:none`; redundant media-viewer class selectors removed (the actual viewer is a studio dialog); out-of-shell context menus covered. Browser assertions verify the native forced-colors fallback does not retain RC9 pseudo-element overrides. Actual WebKitGTK/native runtime not verified.
- Existing Core/legacy English and Russian compatibility catalogs updated together; other language packs fall back to English. No backend, storage schema, WebSocket, E2EE, media, native bridge, or deployment changes. Existing channel restoration and live-send/receive automatic-scroll behavior unchanged. The explicit latest action uses actual feed geometry and focuses the feed; the reference's separate in-conversation unread-count label is not yet ported.
- Real Firefox client-flow fixture: 182 checks, including four RC9 checks (migration, autosave of all levels, distinct wheel progress, nested navigation, native precision/zoom non-interception, keyboard/pointer cancellation, explicit latest navigation and component remount). Chromium runs of that fixture passed both ordinary motion and emulated reduced motion. The existing arrowless scrollbar geometry fixture passed including wheel input, context-menu and forced-colors assertions. Firefox chat virtualization passed. Browser fixture callback/event tests are not evidence of full production-server or native client runtime.
- Final local Web gates: 84 Vitest files / 615 tests, 57 Node security tests, TypeScript, Next.js production build, npm audit (0 vulnerabilities); no new dependencies. See dated changelog for commands. Previous-head remote CI/security gates passed; revised head requires fresh CI and review.
- Parallel connection-recovery work was inspected without modification; adjacent workspace imports, CSS, localization and client-flow files may need normal integration conflict resolution. No forced update or direct merge to main.

Next: compare actual production roster/call audio controls and DM preview implementation with RC9. Implement only proven missing interactions, using existing stream/audio and decrypted message sources without changing authorization or delivery boundaries. Then coordinate with connection-recovery, compare populated desktop/intermediate/mobile states and run native/runtime checks. Do not equate scroll slice completion with full RC9 parity.
