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
| RC9 scrollbar geometry | Implemented in existing stylesheet: WebKit-compatible pseudo-elements enabled by resetting conflicting standard properties within the shell and studio/media dialogs in non-forced-colors mode; 5 CSS px (10/2) for the application regions; zero-sized hidden buttons. Existing idle/active thumb token bridged across non-inheriting registered property. |
| Scroll preferences | Open: current implementation is a boolean, while RC9 has `off`, `low`, `medium`, `high`. Implement migration from stored boolean, real wheel timing and settings localization, cancellation and reduced-motion behavior; test reload and all levels before claiming parity. |
| Connection recovery / delivery | Separate active branch `feature/connection-recovery-state-20261212` observed on the development host; coordinate with it and pending outbox work rather than duplicating transport changes. Compare accepted implementation with RC9 presentation once merged. |
| User context / DM previews | Open: compare current real audio volume/mute/DM callbacks and preview state with RC9. Preserve real message and permission boundaries. |
| Shell, composer, call, dialogs, startup | Open: inspect current effective CSS/DOM and compare populated states at responsive breakpoints; port only demonstrated differences. |

## Evidence for first slice (2026-12-12)

- Real Chromium regression `xvfb-run -a python web/e2e/design-system/scrollbars.py` (Python Playwright + installed Chromium, no app dependency change): baseline failed with `scrollbar-width: thin`, 7px pseudo width and visible button style. After change, navigation, feed and resizable dialog fixture each measured actual 5px gutter and 5px horizontal/vertical CSS sizes, hidden buttons, transparent idle thumb and visible active thumb; wheel scrolling passed; emulated forced-colors retained native thin fallback. Fixture exercises actual product CSS, not full production UI.
- `cd web && npm ci --offline --no-audit --fund=false`, `npm run typecheck`, `npm test` (83 files, 611 Vitest + 57 Node security tests), `npm audit --audit-level=high` (0 findings), `npm run build`: PASS.
- Firefox `npm run test:e2e:chat-virtualization` and `npm run test:e2e:client-flows` (178 checks): PASS. Client-flow suite is a browser fixture; not a full live deployment. Vite emitted existing client-directive bundling warnings.
- No native Windows/Android/Linux runtime or full side-by-side RC9 screenshot comparison yet. Chromium regression is a local executable test; no CI workflow/dependency change was introduced in this slice. Remote CI and review remain required.

Next: implement the scroll-preference slice, reconciling changes in the active connection-recovery branch before editing shared workspace files. Continue with the remaining parity rows; update this ledger with exact evidence and do not claim the entire template is integrated after this slice.
