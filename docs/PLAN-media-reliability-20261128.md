# HyperCord media and transfer reliability — 2026-11-28

## Owner request

Continue improving HyperCord security, stability and reliability; merge completed branch work promptly; pursue high-fidelity audio, high-resolution/high-frame-rate video and screen sharing; add E2E and regression coverage.

## Active scope

- Original feature branch: `fix/security-media-file-transfer-20261128`
- Integration branch: `fix/media-api-acl-and-quota-20261128` (published to GitHub)
- Published integration HEAD: `cd82738e6e9dca3a46fdf783fb92c5e1a98e722f`; remote branch verified equal with `git ls-remote`
- Latest included mainline: `origin/main` `5aea636ddb68ce9ed4736dc1e8cdb2910d90fbf0`
- Active integration worktree: `/data/Dev/HyperCord-security-integrated` (clean after push)
- Original audit backup: `/data/Dev/backups/HyperCord/p2p-media-transfer-20261128-pre-audit`
- Pre-integration snapshot: `/data/Dev/backups/HyperCord/security-reliability-pre-main-sync-20261128` (Git bundle, index, staged/unstaged patches, untracked-source archive and verified SHA-256 checksums)
- Current focus: review and integrate remaining local worktrees without discarding uncommitted changes; create the PR for the published integration branch; obtain Android SDK-capable validation and then continue media/transport performance work.
- Historical ledger entries below record earlier branch snapshots. The final `Current publication status — 2026-11-28` section supersedes older branch/PR status entries.

## Acceptance criteria — P2P v2

1. Both Web and Flutter require protocol version 2; no plaintext or v1 downgrade.
2. Explicit receiver consent before data; one active transfer per peer/data channel.
3. HKDF-SHA-256 key derivation and XChaCha20-Poly1305 per chunk; AAD binds transfer ID and byte offset.
4. Strict metadata, filename, control-message, binary-frame, size, order, replay and completion validation.
5. Bounded memory and work: 256 MiB file cap, exactly 48 KiB non-final plaintext chunks and an exact-size final chunk, 4 KiB control messages, 256 queued inbound messages, 4,096-entry replay cache, 8 incoming offers per 60 seconds, and bounded idle/backpressure/completion timeouts.
6. Backpressure, cancellation, cleanup, no-overwrite filesystem behavior and accurate completion acknowledgement.
7. Web/Flutter cryptographic interoperability vectors and real browser RTCPeerConnection E2E.
8. Regression tests, typecheck/analyze, full local test suites and production builds.

## Completed in current working tree

- Introduced P2P wire protocol v2 in Web and Flutter; version is mandatory and v1/plaintext fallback is rejected.
- Added explicit incoming-file consent in Flutter; Web consent retained and made one-shot.
- Added per-transfer HKDF subkeys (transfer ID as HKDF salt) plus transfer-ID/offset-bound XChaCha20-Poly1305 chunk framing with strict contiguous offsets and exact-size completion.
- Added 256 MiB file cap, 48 KiB chunks, bounded control messages and bounded serial receive queues.
- Added bounded 4,096-entry replay caches, one-active-transfer locks, 8 incoming offers per 60 seconds, 30-second consent timeout, 120-second receive-idle/backpressure/completion limits, cancellation and close-on-protocol-violation. Entries are never evicted within a room-key domain; the cache fails closed at capacity and resets only when a new room key/epoch is installed. Logout alone does not clear the cache.
- Tightened the P2P control-message cap to 4,096 actual UTF-8 bytes rather than UTF-16 code units; both clients reject oversized wire messages before JSON parsing.
- Added filename traversal, Windows reserved-name, bidi-control and UTF-16 length protections.
- Added collision-safe exclusive Flutter file creation; no existing download is overwritten.
- Changed Flutter P2P send-stall detection to a monotonic `Stopwatch` clock so system wall-clock adjustments cannot suppress or prematurely trigger the 120-second timeout.
- Added best-effort zeroization of per-transfer keys and transient plaintext buffers.
- Reduced the media-E2EE encoded-frame cap to 16 MiB and reject oversized frames before allocating transform buffers; the cap remains above a 4K 8-bit 4:2:0 raw frame.
- Made picked-file byte-count validation exact for zero-byte files on both Web and native Flutter paths.
- Added cross-client HKDF and XChaCha20-Poly1305 test vectors.
- Added a local Firefox RTCPeerConnection E2E harness for P2P transfer and real encoded audio/video E2EE.
- Restricted media E2EE video negotiation to VP8 plus available RTX/FEC repair codecs on both sending and receiving transceivers, including receive-only video transceivers; unsupported video codecs fail closed rather than being silently negotiated.
- Corrected Flutter native capture constraints after inspecting the pinned `flutter_webrtc` platform source: the previous `maxWidth`/`maxHeight`-only camera map was ignored by native capturers, which fell back to 640×480@24. Native camera capture now supplies the requested numeric width/height/frameRate values and matching mandatory targets; Web and screen-share constraints also enforce the selected maximums. Unit tests cover default 1080p60 and explicit 4K240 targets. macOS desktop capture still applies FPS but its plugin implementation does not honor width/height; the actual resolution remains source-native there.
- Hardened Flutter media-E2EE negotiation symmetrically: reject true or malformed E2EE flags on offers and answers, and reject an unsupported renegotiation without tearing down an unrelated active call.
- Added P2P v2 compatibility contract and updated `SPEC.md`.
- Added server-mediated encrypted file transfer v2: Web and Flutter read/encrypt one chunk at a time, use one authenticated XChaCha20-Poly1305 packet per bounded 4 MiB HTTP upload chunk, and stream decryption to a staged local download. Legacy v1 remains read-only with a 256 MiB in-memory cap. The server already streams upload assembly and download from disk; the prior full-file memory amplification was in the clients.
- Added strict canonical UUID validation for server blob IDs before authenticated API requests, and sanitized Web download filenames with the same cross-platform reserved-name/path/bidi protections used by P2P.
- Kept native Flutter plaintext and partial downloads out of the final path: the destination is reserved as an empty zero-byte file, plaintext is written into a same-filesystem staging directory, and the staging file atomically replaces the reservation only after every chunk and the final stream boundary are authenticated. Failed or truncated downloads remove staging data and the reservation.
- Tightened P2P v2 chunk framing across Web and Flutter: all non-final frames must be exactly 48 KiB, offsets must be aligned, and the final frame must exactly match the remaining declared bytes. This prevents attackers from fragmenting a large transfer into excessive tiny frames.
- Added a shared full-frame P2P XChaCha20-Poly1305 vector verified by both Dart and TypeScript.
- Added correlated WebSocket `msg.accepted`, `msg.rejected` and `msg.uncertain` responses for `msg.send`. The envelope ID must match the payload message ID. Acceptance is emitted only after a durable insert or an exact idempotent retry; exact retries return the original sequence without a duplicate broadcast/push. Reusing a message ID with different content or ownership is rejected. Validation/conflict failures are definitive rejections, while unresolved storage errors remain uncertain because a commit error can be ambiguous. Flutter and Web file uploads also accept a post-commit `msg.new` broadcast as proof of persistence only when the message ID, authenticated sender device and channel all match the pending send. A timeout, disconnect or malformed acceptance preserves the uploaded blob rather than deleting a file that may already be referenced by a persisted message. Existing clients that omit envelope IDs retain fire-and-forget compatibility.
- Added Go server E2E coverage for acceptance correlation, exact retry idempotency, conflicting message-ID reuse and explicit rejection; Go Hub/store regression tests also verify uncertain storage failures. Dart WebSocket service integration tests cover accepted/rejected/uncertain/timeout outcomes and ignore same-ID broadcasts from another device. Web helper tests also reject same-ID broadcasts from the wrong sender or channel, alongside malformed acknowledgements and uncertain delivery.
- Hardened stream cancellation on invalid metadata, oversized previews and invalid declared sizes so unused HTTP response bodies are canceled and their underlying clients can close. Both Dart and Web now validate attacker-controlled metadata and key lengths before allocating large preview buffers; regression tests verify cancellation and reject malformed metadata before allocation.
- Bounded Flutter file-API JSON responses to 64 KiB so a compromised/misbehaving server cannot turn a 4 MiB chunk upload into an unbounded response-body allocation. Downloads are now lazy: no socket opens until the returned stream is consumed, and consumer cancellation closes the HTTP client; regression tests cover oversized responses and cancellation. Uploads reuse one HTTP client for the reservation/chunk/complete/cleanup transaction and close it even when an oversized response is cancelled.
- Web P2P sender now zeroes each temporary ciphertext frame immediately after `RTCDataChannel.send` copies it into the transport queue; the existing Firefox P2P E2E verifies the transfer remains byte-exact.
- Fixed replay-cache lifecycle on both Flutter and Web: the bounded 4,096-ID cache previously failed closed permanently after filling, despite telling users to rotate the room key. Both caches now clear on an actual room-key/epoch rotation; same-key updates and logout preserve replay history. Web also retains the last key epoch across logout so a new epoch can reset the cache. Regressions verify capacity recovery after key rotation.
- Flutter file attachment sends now encrypt from a private room-key snapshot and re-check both epoch and device identity after asynchronous encryption but before WebSocket commit, preventing a concurrent account/key transition from committing metadata under a stale context. Web also compares the full room-key snapshot, not only the epoch, before commit.
- Added a native Linux Flutter WebRTC E2E runner using the production P2P cryptographic helpers. It negotiates two native peer connections and transfers 32 MiB over a real ordered DataChannel in 683 authenticated SCTP frames.
- Corrected native P2P backpressure polling to use `RTCDataChannel.getBufferedAmount()` rather than the cached property, because the pinned desktop plugin observer does not emit buffered-amount-change callbacks. The latest native E2E observed a 7,440-byte peak queue on loopback and did not saturate the 256 KiB production high-water mark.
- Integrated all six commits currently on `origin/main` into the feature branch with a merge commit; no force-push, history rewrite or direct `main` update. This brings in the team's TOTP reset, DB migration, session persistence, offline call queue, device-conflict, FCM token and context-menu changes.
- Hardened channel ACL handling end-to-end: message insert/edit/delete/pin/reaction/todo/read-receipt/history/sync paths use user-scoped store methods; ACL checks and message mutations share one SQLite transaction; malformed ACL JSON, null/duplicate/empty entries and missing users fail closed; a name-only channel PATCH updates only the name and cannot overwrite a concurrent ACL change; the unscoped message insert API was removed.
- Restricted channel-scoped WebSocket fanout to authorized channel members (admins retain explicit administrative access); `msg.read`, typing, board, effects, media sync and message events no longer use global fanout. `room.key_needed` is admin-only. Unaddressed signal and P2P file requests have no global broadcast fallback. Channel IDs and effect metadata are length-bounded.
- Added strict shared-media URL validation on server and browser: HTTPS only, exact supported YouTube hosts/video IDs or supported audio-file extensions; reject userinfo, unsupported schemes, local hostnames, IP literals and legacy numeric IPv4 forms. YouTube `postMessage` now uses an exact origin instead of `*`; invalid media URLs never reach an audio/iframe source. DNS resolution and redirect destinations for arbitrary direct-audio hosts are not pinned; DNS-rebinding/redirect-to-private-address remains a residual browser-network exposure.
- Bounded offline call signaling: 16 queued signals per recipient, 256 globally, 16 MiB total serialized payload, 68 KiB per queued signal and 60-second TTL. Duplicate call/sequence packets from the same sender device are rejected; distinct devices are not conflated. Expiry, cancellation and delivery reclaim count/byte accounting. Added regression coverage for per-user/global/byte caps, duplicate handling, expiry and queue reclamation.

## Verification already observed

- Web typecheck: passed.
- Web Vitest: 77/77 passed across 9 files; media security worker Node tests: 14/14 passed, including oversized-frame rejection before transform-buffer allocation, key-rotation and fail-closed cases.
- Web production Next.js build: passed.
- Firefox client file-transfer E2E against a local streaming HTTP fixture: passed 8,388,645 plaintext bytes in 3 independently authenticated packets (8,388,765 encrypted bytes); largest HTTP chunk 4 MiB. Wrong-key rejection, truncated/tampered ciphertext rejection and incomplete-upload cleanup passed. Go handler/race tests separately cover the actual server implementation.
- Firefox P2P E2E: passed a 2 MiB multi-chunk transfer over a real local RTCPeerConnection, zero-byte transfer and completion acknowledgement, v1 rejection, and tampered-chunk cancellation.
- Firefox media browser E2E: passed real encoded audio/video with RTCRtpScriptTransform, VP8+repair codec negotiation on sender and receive-only answerer, 32 encoded/31 decoded frames, 53 audio packets sent and 53 received, and wrong-key fail-closed (0 plaintext frames decoded). Test environment captured 1280x720@30 and decoded 960x540; this is not evidence of 4K120–240 capability.
- Flutter full test suite: 73/73 passed after adding the HTTP response-bound, lazy-download cancellation and room-key replay-cache lifecycle regressions. Coverage includes streamed server file transfer, bounded file readers, staged file persistence, WebSocket acknowledgement, cross-client file/P2P vectors, P2P framing, crypto interoperability and media capability/capture tests.
- Flutter analyze with `--no-fatal-infos`: passed; 9 info-level diagnostics remain (7 Flutter `material.dart` migration notices and 2 deprecated dropdown `value` parameters). No warning/error-level diagnostics were reported.
- Flutter Web release build: passed.
- Native Flutter Linux WebRTC E2E: passed a 32 MiB file over two real native `RTCPeerConnection` instances and an ordered DataChannel, 683 authenticated SCTP frames, byte-for-byte plaintext verification and completion acknowledgement; latest elapsed time 10.7 seconds. `getBufferedAmount()` observed a 7,440-byte peak and zero backpressure waits, so this loopback test does not validate the 256 KiB congestion-wait path. Linux plugin build warned that `libpulse` development headers are absent, so system-audio loopback capture is disabled in this test environment.
- Go server: `go test -race ./...` and `go vet ./...` passed across all packages. The Edge browser smoke test is skipped because `msedge.exe` is unavailable on this Linux host.
- Workflow/security checks: `actionlint` passed; the native E2E shell runner passes `bash -n`; `npm audit --audit-level=high` reported 0 vulnerabilities. The current-source Gitleaks scan (`--no-git`) reported 0 findings; a full Git-history scan identified two historical Giphy API-key fallback values in commits `a8f3eaa` and `f4f8cdb` (one known public beta key and one 32-character key). Current source has no embedded key and uses `GIPHY_API_KEY` only from the environment. Verify ownership and rotate/restrict the 32-character key if it belongs to this deployment; no history rewrite was performed. ShellCheck and Trivy were not installed on this host for this run.
- Android native Gradle build was attempted but blocked before task execution because `ANDROID_HOME`/`ANDROID_SDK_ROOT` are unset and no Android SDK platform/build-tools installation is present on this host. The attempt did not reach license acceptance; no SDK license was accepted automatically.
- Flutter Windows desktop build was not run: Linux cannot produce the Windows Flutter target, and the connected Windows host tunnel is currently unavailable. The .NET Windows client was cross-published in the prior gate, but it is not a substitute for Flutter Windows E2E.

## Outstanding work / blockers

- Reviewed P2P state-machine paths for transfer slot ownership, offer consent, key rotation, cancellation, ordered queueing, exact-size completion, storage acknowledgement and close handling. Added regression tests proving replay-cache exhaustion does not evict old IDs and Unicode control messages are capped by actual UTF-8 bytes.
- Native Flutter WebRTC DataChannel E2E is now verified on Linux with the actual `flutter_webrtc` native plugin and production P2P chunk helpers. Android and Windows device-level DataChannel E2E remain unverified because their native runtimes were not available in this session. The 32 MiB local loopback test did not saturate the production 256 KiB high-water mark; constrained-network backpressure still needs a dedicated test environment.
- Server-mediated client memory amplification is resolved for new v2 attachments: source files are streamed into per-chunk AEAD encryption, upload packets are sent sequentially with bounded memory, and downloads are decrypted one authenticated packet at a time into staged storage. Legacy v1 remains inherently single-packet and is explicitly capped at 256 MiB; it must not be advertised as streamable or multi-gigabyte safe.
- File-message delivery is now correlated with a server commit acknowledgement. A post-commit `msg.new` broadcast is a secondary commit proof only when message ID, authenticated sender device and channel match the pending send. Validation rejection is definitive; storage failure, timeout or disconnect is uncertain. If both commit events are lost after a send attempt, the blob is deliberately retained until TTL because the message may already be durable. Automatic cleanup of uncertain uploads is intentionally avoided to prevent dangling attachment references; a future reconciliation endpoint could safely collect confirmed orphans.
- Add the new local Firefox E2E command to an appropriate CI/nightly runner only if a supported browser/geckodriver environment is available; do not make default CI depend on a developer-local browser.
- Inspect Web and Flutter audio/video constraints and actual WebRTC stats. Opus is lossy; true lossless PCM is not provided by the current browser/Flutter WebRTC audio codec path. 4K@120–240 fps is capability/network/hardware dependent and must not be advertised as guaranteed.
- Remote feature branches `feature/auth-abuse-protection`, `feature/ci-cd-hardening` and `feature/ci-cd-first-run-fixes` are already ancestors of `main` (0 unique commits each); no pending feature work was found there. Review Dependabot PRs individually; the current GitHub Actions runs are failing before runner assignment, so none is merge-ready on remote evidence.
- GitHub governance blocker: the private organization repository's branch-protection and ruleset API returns HTTP 403 with “Upgrade to GitHub Pro or make this repository public to enable this feature.” Do not purchase an upgrade or claim `main` is protected. GitHub CLI was authenticated through the existing PAT for REST reads; GraphQL `statusCheckRollup` is not permitted to this token. Current REST data shows 27 open Dependabot PRs and no PR for this feature branch. All 26 PRs with recorded Actions runs show CI/Security failures; PR #1 has no run. PR #31 jobs completed in roughly 4–14 seconds with empty runner names and no steps, and its server integration job was skipped, so the failure occurred before any job step ran. Recent `main` CI/Security runs are also marked failed. No dependency PR is considered merge-ready until its checks execute successfully; do not bypass failed checks.
- The full-diff review and local regression matrix are complete. Commit `db1f67a` is pushed to `origin/fix/security-media-file-transfer-20261128`; the working tree is clean. PR creation is blocked because the current GitHub PAT lacks the `pull_requests:write` capability (`createPullRequest` returns 403). The branch is visible to the team, but a PR must be created in GitHub UI or after the token permission is updated. Do not bypass failed Actions or merge unverified dependency PRs.

## Next action

The latest integrated head is `2d03708d0ebf5cb102498abb27ca85289e9f127b`; it contains `origin/main` through `0be5ec5` and the previously pushed feature branch. Push it as a fast-forward update to `fix/security-media-file-transfer-20261128`, then create/refresh a PR when a token with `pull_requests:write` is available or the owner uses the GitHub compare page. Do not bypass absent hosted checks: GitHub Actions previously could not start runners because the organization Actions budget was exhausted. Android/Windows native device E2E and constrained-network backpressure saturation remain unverified.


## Final local gate snapshot (2026-11-28)

| Area | Result |
|---|---|
| Web typecheck / Vitest / media security worker | PASS — 77 / 77 / 14 |
| Web production build | PASS |
| Firefox server-file / P2P / media E2E | PASS — 8 MiB streamed file; 2 MiB P2P; encoded media E2EE |
| Flutter tests / analyze / Web build | PASS — 73 tests; 9 info-only diagnostics |
| Native Flutter WebRTC DataChannel | PASS — 32 MiB, 683 authenticated frames; 7,440-byte peak queue |
| Go race tests / vet | PASS |
| actionlint / ShellCheck / npm audit / Gitleaks | PASS at the earlier scan point — 0 high npm vulnerabilities; see latest full-history Gitleaks finding below |
| Android Gradle build | BLOCKED — Android SDK path/platform not installed on current host |
| Flutter Windows native build | NOT RUN — Windows host tunnel unavailable |

The E2E browser environment exercised 1280×720@30, not 4K120–240. Opus remains lossy; no lossless audio transport has been implemented or claimed. P2P v2 control messages are capped at 4,096 UTF-8 bytes; replay-cache exhaustion fails closed rather than evicting previously seen IDs. The cache persists across logout and same-key updates, and resets only on a new room-key/epoch rotation. The media E2EE worker rejects encoded frames above 16 MiB before allocating transform buffers.


## 2026-11-28 integration and security follow-up

- Local integration merge commit: `37b4ad5` (parents: feature branch `4931489` and current `origin/main` `520a86f`). It includes all six main commits fetched before integration. No remote branch has been force-updated and `main` has not been modified locally or remotely.
- Additional server security changes are committed as `84245be217517a0ceffc797402516512746607ae`: transaction-scoped ACL checks for message mutations/history, fail-closed ACL decoding, name-only channel update isolation, authorized WebSocket fanout, admin-only key-needed events, strict media URL validation, and bounded offline signaling.
- Current local verification on the integrated source: Go race tests uncached across all 10 packages; `go vet`; `go mod verify`; `govulncheck` (0 findings); Web `npm audit` (0 vulnerabilities), Vitest 77/77, worker Node tests 14/14, TypeScript and Next.js build; Firefox P2P/media/server-file E2E; Flutter 73/73, analyzer with 9 info-only notices and Web release build; native Linux WebRTC 32 MiB / 683 authenticated frames; both Docker images build; pinned Trivy scans report 0 CRITICAL/HIGH vulnerabilities; read-only non-root production-container smoke passes `/healthz` and static `/`.
- Native WebRTC E2E did not exercise congestion: peak buffered amount was 0 and backpressure waits were 0. A constrained-network/saturated-buffer test remains outstanding. Firefox media E2E captured 1280x720@30 and decoded 960x540; it does not demonstrate 4K120–240. The current standard WebRTC audio path uses lossy Opus; lossless call audio is not implemented.
- Android native build/device E2E remains blocked by unaccepted local Android SDK licenses; Flutter Windows native build/device E2E was not run because the Windows host tunnel is unavailable. No claim is made that these platform checks passed on this head.
- GitHub Actions still cannot start runners because the organization Actions budget is `$0.00 / $0.00` and usage is blocked. This exact head has no hosted CI/Security result. The current GitHub Free plan also cannot enforce private-repository branch protection. Remote push/PR creation is still pending; do not merge to remote `main` while required hosted checks are absent unless the owner explicitly approves a documented local-only exception.
- Next: commit the documentation/changelog update, re-fetch GitHub, verify the existing `fix/security-media-file-transfer-20261128` remote branch is still an ancestor, then fast-forward-push the integrated branch to that remote name. Do not force-push. Create/refresh its PR; if PR creation is still blocked by token permissions, provide the compare URL and exact head SHA for manual PR creation.


## 2026-11-28 latest-main reconciliation and verification

- Integrated the two commits fetched after the first integration: `0b4c714` (local mic mute/unmute sound) and `0be5ec5` (mobile file download, long-press context-menu dismissal and Copy URL). Merge commit: `2d03708d0ebf5cb102498abb27ca85289e9f127b`, parents `073cbfd3c49e6c34285effcba64894b385a868c9` and `0be5ec5ad63f65254b8e8bbe3deb7c1ebfb6affa`. Latest `origin/main` is an ancestor of this head; the previously pushed feature branch is also an ancestor. No force-push or `main` update was performed.
- The `web/src/app/page.tsx` merge conflict was resolved by retaining the feature branch's P2P v2, streamed encrypted transfer and Media E2EE integration while carrying over the latest mainline mobile context-menu, copy-link, microphone-sound and mobile download behavior. The static `web/out` directory was regenerated by the production build from this resolved source rather than hand-edited.
- Tightened pending WebRTC signal cancellation: a cancel now removes queued packets only when both call ID and authenticated sender device match. Added a handler-level regression test proving one device cannot cancel another device's pending call even if the call ID is reused. Per-user/global/byte/TTL queue bounds and accounting tests remain green.
- Gitleaks full-history scan reported two historical `generic-api-key` findings in `server/internal/api/handlers.go`: commit `a8f3eaa` contains the known 13-character public Giphy beta key; commit `f4f8cdb` contains a separate 32-character Giphy key. The current handler uses only `GIPHY_API_KEY` from the environment and returns curated fallback GIFs when unset; `gitleaks detect --no-git` scanned 93.2 MB of current source and reported no leaks. Do not rewrite shared history without explicit approval. Confirm whether the 32-character key belongs to this organization and revoke/restrict it if so.

### Latest local gate snapshot

| Area | Result |
|---|---|
| Go race unit tests (`cmd/...`, `internal/...`) | PASS — all 9 packages |
| Go race server E2E | PASS |
| `go vet`, `go mod verify`, `govulncheck` | PASS — 0 known Go vulnerabilities |
| Web npm audit / TypeScript | PASS — 0 vulnerabilities |
| Web Vitest / media worker Node tests | PASS — 77 / 14 |
| Next.js production build | PASS |
| Firefox P2P / media / server-file E2E | PASS — 2 MiB P2P; real encrypted media; 8,388,645-byte streamed file |
| Flutter tests / analyzer / Web release build | PASS — 73 tests; 9 info-only diagnostics |
| Native Linux WebRTC E2E | PASS — 32 MiB, 683 authenticated frames; peak buffer 0; no congestion wait exercised |
| Root and standalone server Docker builds | PASS |
| Hardened root container smoke | PASS — `/healthz` and static `/`; UID 10001, read-only root, all capabilities dropped, no-new-privileges |
| `actionlint`, shell syntax, current-source Gitleaks | PASS |
| Full-history Gitleaks | FINDINGS — two historical Giphy key values described above; current source scan is clean |
| Android Gradle build | BLOCKED — no Android SDK installation/path on this host |
| Windows native E2E / Trivy / ShellCheck | NOT RUN — required host/tool unavailable |

- Firefox media E2E captured 1280×720@30 and decoded 960×540; it does not demonstrate 4K120–240. Current WebRTC audio uses lossy Opus; lossless call audio is not implemented. Do not advertise either target as achieved.
- The current shell's GitHub CLI is unauthenticated, so PR state/creation could not be queried through `gh`. The remote feature branch `fix/security-media-file-transfer-20261128` is confirmed as an ancestor of the integrated head. Push is still required to publish `2d03708` to that branch. Hosted CI/Security is not verified for this head; the previously recorded Actions budget block remains a merge gate, not a reason to bypass checks.

## 2026-11-28 Android native download bridge hardening

- Replaced the unauthenticated three-argument Android `saveBase64File` JavaScript bridge with a four-argument capability-gated method. A 256-bit `SecureRandom` token is generated per trusted top-level app page, injected only into that page's `window`, and checked with `MessageDigest.isEqual`; the bridge also requires the exact trusted HTTPS app origin. Trust state is maintained on the WebView thread and read through volatile fields by the JavaScript-interface thread; the bridge no longer reads `WebView.url` from the background thread.
- Added strict pre-decode Base64 validation: canonical alphabet/padding and unused pad bits, encoded-length bound, exact decoded-size comparison and a 16 MiB decoded cap. Filename and MIME type are allowlisted/sanitized. MediaStore writes use `IS_PENDING`, publish only after a successful complete write, delete partial rows on failure and zero the decoded byte array in `finally`.
- Updated the Web download path to pass the native capability only when present, use `navigator.canShare({files})` rather than assuming that `navigator.share` supports files, retain the 16 MiB native bridge limit, and use the browser/share fallback when the bridge is absent or rejects the request.
- Added Kotlin regression tests for capability generation/validation, canonical and malformed Base64, the 16 MiB boundary, filename/MIME sanitization and exact trusted-origin checks. The pure Kotlin policy and URL test classes were compiled with the cached Kotlin 2.2.21 compiler and run with JUnit 4.13.2: **8/8 passed**.
- The full Android Gradle lint/unit-test/APK task was attempted with strict dependency verification but could not start because this host has no Android SDK platform/build-tools installation and neither `ANDROID_HOME` nor `ANDROID_SDK_ROOT` is configured. Only `platform-tools` is present. No SDK licenses were accepted and no SDK was installed. The Android Gradle job remains an explicit merge gate.

### Exact-head verification for this continuation

- Go: uncached `go test -race ./...` plus a separate race run of `./e2e`, `go vet ./...`, `go mod verify` and `govulncheck ./...` passed; govulncheck reported no known vulnerabilities.
- Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), TypeScript typecheck, Vitest **77/77**, media-security worker Node tests **14/14**, and Next.js production build passed.
- Firefox E2E: P2P multi-chunk/zero-byte/tamper tests passed; media E2EE passed with 32 encoded and 32 decoded frames, 55 audio packets sent/received and wrong-key fail-closed; server-mediated transfer passed for 8,388,645 plaintext bytes in three authenticated packets, with wrong-key rejection and incomplete-upload cleanup.
- Flutter: lockfile-enforced dependency resolution, analyze, **73/73 tests** and Web release build passed. Analyze reports 9 info-only deprecation notices; no warning/error-level diagnostics.
- Native Linux WebRTC E2E: **32 MiB**, 683 authenticated SCTP frames, byte-exact verification and completion acknowledgement passed in 9.6 seconds. Peak buffered amount was 0 and no backpressure wait was exercised. `libpulse` development headers are absent, so Linux system-audio loopback capture was not tested.
- Security/tooling: actionlint, shell syntax, local pre-push guard regression, Gradle verification XML parsing and current-source Gitleaks passed; current-source Gitleaks found 0 leaks. The full Gradle Android build remains blocked as above.
- Performance claims remain bounded by evidence: Firefox media capture was 1280×720@30 and receiver decode 960×540, not 4K120–240. Current standard WebRTC audio uses lossy Opus; lossless audio transport is not implemented. Neither target is advertised as achieved.

### Remaining merge gates

- Obtain an Android SDK-capable runner and execute the repository's exact strict Gradle command: `./gradlew --dependency-verification=strict :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --no-daemon --stacktrace`.
- Verify the current PR/hosted CI status for the exact pushed head. The private repository's Actions budget and PAT permissions have previously prevented hosted checks/PR creation; do not treat absent jobs as passing or merge around failed/missing gates.
- Android and Windows device-level WebRTC E2E, constrained-network DataChannel backpressure saturation, true lossless audio and 4K120–240 end-to-end performance remain unverified.

## 2026-11-28 GitHub publication and hosted-check reconciliation

- Published the exact integrated head with fast-forward pushes to `origin/fix/security-media-file-transfer-20261128`. Latest remote/local HEAD: `ed8d952073aefa716a4d7526d990e39da3900b43`; local and remote SHAs were re-fetched and compared equal. The branch is 15 commits ahead of `origin/main` and 0 behind. Latest follow-up commits include `090ccf4` (shared/testable P2P backpressure), `3db2bce` (validation record) and `ed8d952` (publication status). No force-push and no write to `main` occurred.
- The feature branches `feature/auth-abuse-protection`, `feature/ci-cd-first-run-fixes` and `feature/ci-cd-hardening` have zero unique commits versus `origin/main`; they are already integrated. The stale `fix/security-p0-remediation` and old CI scratch branches do not contain unmerged work.
- GitHub REST reads show 29 open PRs, all Dependabot branches; no open or closed PR exists for `fix/security-media-file-transfer-20261128`. All 29 PR heads currently report `pending` with zero legacy commit-status contexts. The token cannot read Checks API (`GET /commits/{sha}/check-runs` returns 403), so no successful check-run evidence is available for these PRs.
- The exact new feature head has no Actions workflow run (`actions/runs?branch=fix/security-media-file-transfer-20261128` returned 0). Latest `main` CI and Security workflows for `0be5ec5` are marked failed within 6–7 seconds; every executed job has an empty runner name and an empty step list, while the integration/CodeQL aggregate gates were skipped. This is a pre-runner failure, not a test failure or a successful test result. The API data does not establish the precise billing cause; an organization/repository administrator must inspect runner/Actions entitlement and usage.
- PR creation was attempted for the published branch and rejected with HTTP 403 `Resource not accessible by personal access token`. The same credential can read PRs and workflow runs but lacks the required PR-write permission. The team can fetch the branch immediately; create its PR manually at `https://github.com/Pohek-LTD/HyperCord/compare/main...fix/security-media-file-transfer-20261128?expand=1` or authorize a token with `pull_requests:write`.
- Rechecked the latest `ed8d952` head after the last push: commit status is `pending` with 0 contexts, Actions runs for the feature branch are 0, and the all-state PR inventory still contains no PR for this head. The latest failed `main` CI log archive is an empty 22-byte ZIP; jobs have no runner assignment and no steps. The available token cannot read organization billing, so the exact runner-entitlement/billing cause remains unconfirmed.
- Do not merge this branch or the Dependabot PRs while the hosted CI/Security jobs are missing/failed and Android Gradle validation is blocked. Local tests are evidence, but do not substitute for the project's required Android/hosted gates. No paid plan upgrade, ruleset bypass, force-push or history rewrite was performed.

## 2026-11-28 P2P DataChannel backpressure regression coverage

- Extracted the production native DataChannel drain loop into `waitForP2PDataChannelDrain` and wired `WebRtcService` and the native Linux WebRTC E2E harness to the same implementation. The helper polls the native `getBufferedAmount()` API (not the cached property), uses a 256 KiB high-water mark and 50 ms poll interval, resets the 120-second idle deadline only when the queue actually decreases, and fails closed on cancellation, closed channel or an invalid negative buffered amount. Optional telemetry callbacks expose wait count and observed buffer values without changing the production path.
- Added **7 deterministic regression tests** covering drain/resume, no unnecessary polling below high-water, cancellation, channel closure, progress-based idle deadline reset, no-progress timeout and invalid native buffer values. The polling delay and monotonic clock are injected, so timeout coverage runs without real-time sleeps.
- The native Linux E2E harness now calls the exact production drain helper rather than maintaining a duplicate implementation. Full Flutter suite: **80/80 passed**; P2P-specific suite: **26/26 passed**; Flutter analyze has 9 info-only deprecation notices and no warning/error-level diagnostics; Flutter Web release build passed.
- Native Linux WebRTC E2E passed **three consecutive runs**: 32 MiB, 683 authenticated SCTP frames, byte-exact verification and completion acknowledgement. Durations: 9,757 ms, 9,710 ms and 9,605 ms. `peakBufferedAmount=0` and `backpressureWaits=0` in all runs: the local loopback transport did not create congestion. The production wait branch is covered deterministically by the 7 unit tests, but real constrained-network saturation remains unverified.
- Linux `libpulse` development headers remain absent; system-audio loopback capture is disabled in this test environment. This does not affect the data-channel E2E.

### Remaining media/transport gates

- Run native WebRTC with a controlled constrained network/slow receiver to force a nonzero native `bufferedAmount` and verify actual backpressure waits, recovery and cancellation while saturated. Do not alter the host's global loopback traffic to manufacture this result; use an isolated network namespace or dedicated test network.
- Android/Windows device-level E2E, lossless audio transport and 4K120–240 end-to-end performance remain unverified.


## 2026-11-28 shared-media API/storage hardening — current continuation

### Implemented in `/data/Dev/HyperCord-security-integrated`

- Private-channel ACL is enforced for shared-media state, upload, download and WebSocket synchronization. Internal media references are accepted only when the stored object belongs to the same channel and is unexpired.
- Upload channel scope is now supplied as exactly one `channel_id` query parameter. The server checks membership before reading or spooling multipart data; missing/duplicate scope and non-member requests are rejected without creating temporary files.
- Added a four-request global multipart-upload concurrency limit, early `Content-Length` check, `MaxBytesReader`, and cleanup of multipart temporary files even when parsing fails. Busy uploads receive 429 plus `Retry-After: 2`.
- Shared-media items are limited to 25 MiB each, 256 MiB per user and 32 items per user. Shared-media bytes are included in the same global storage quota as encrypted blobs; quota checks are atomic in SQLite.
- Expired-media cleanup is retry-safe: file removal happens before metadata deletion. If filesystem removal fails, the expired row remains for the next cleanup pass.
- Media WebSocket updates reject empty URLs for non-close actions; `close` does not propagate unused URL/title values.

### Exact-head verification observed

- Go: `gofmt`, uncached `go test -race -count=1 ./...` passed all 10 packages, `go vet ./...`, `go mod verify`, `govulncheck ./...` (no known vulnerabilities).
- Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), TypeScript, Vitest 77/77, media worker Node tests 14/14, Next.js production build.
- Firefox: P2P E2E passed real 2 MiB RTCPeerConnection transfer, zero-byte completion and tamper rejection; media E2E passed encoded audio/video encryption/decryption and wrong-key fail-closed; server-file E2E passed 8 MiB across three authenticated chunks, wrong-key rejection and incomplete-upload cleanup.
- Android Gradle task was attempted but could not start: `/usr/lib/android-sdk` contains only `platform-tools`; no SDK platform/build-tools are installed.
- Current Firefox media E2E is 1280×720@30 capture and 960×540 receive; it does not establish 4K120–240. Current WebRTC audio uses lossy Opus; lossless call audio is not implemented.

### Remaining merge/synchronization gates

- The integration branch is already pushed to `origin/fix/media-api-acl-and-quota-20261128` at `cd82738e6e9dca3a46fdf783fb92c5e1a98e722f`; no force-push and no direct `main` update occurred.
- A PR has not yet been created. GitHub supplied the compare/PR URL: `https://github.com/Pohek-LTD/HyperCord/pull/new/fix/media-api-acl-and-quota-20261128`. `gh auth status` reports no authenticated CLI session; do not claim hosted checks or PR creation.
- Review and integrate the remaining local worktrees without overwriting uncommitted work. Remote feature branches `feature/auth-abuse-protection`, `feature/ci-cd-first-run-fixes` and `feature/ci-cd-hardening` are already ancestors of `origin/main` and have no unique commits.
- Android Gradle validation needs a runner with a complete SDK. Android/Windows device-level E2E, constrained-network DataChannel saturation, 4K120–240 end-to-end performance and lossless audio remain unverified.


## 2026-11-28 latest-main WebSocket/client reliability reconciliation

- Integrated mainline commit `5aea636` changes while preserving the shared-media `channelId` upload scope and server-side media validation. The overlapping Hub/page/SharedMediaPlayer changes retain both `channelId` and `pingMs`, the sanitized queue, millisecond server timestamps and the latest drift correction.
- Preserved the team's Soundpad revert and Whiteboard reconnect resync; cursor sends are throttled client-side to 220 ms and persisted board state is reloaded when WebSocket connectivity returns.
- Hardened WebSocket rate limiting beyond mainline: `wb.cursor` and `typing` use a separate 32-token burst / 10-per-second drop-only budget, so ephemeral floods cannot consume the 160-token / 20-per-second control-message budget. Malformed JSON frames consume the normal budget rather than bypassing it.
- Added real WebSocket integration tests using a local live connection: a 320-frame cursor flood is followed by a successful ping/pong; malformed-frame floods are closed with policy-violation status.
- Exact-head verification after reconciliation: Go race suite, vet, module verification, govulncheck, Web 77/77 + 14 worker tests, TypeScript/build, and Firefox P2P/media/file E2E passed. Firefox media remained 720p30 capture / 540p receive, not 4K120–240.


## Current publication status — 2026-11-28

- Published `fix/media-api-acl-and-quota-20261128` to `origin`; remote ref verified at `cd82738e6e9dca3a46fdf783fb92c5e1a98e722f`. It contains feature commit `62391ed` plus merge commit `cd82738` that integrates latest `origin/main` `5aea636`. Branch is 4 commits ahead of main and 0 behind at the time of publication.
- GitHub returned the PR creation URL `https://github.com/Pohek-LTD/HyperCord/pull/new/fix/media-api-acl-and-quota-20261128`. No PR was created because `gh auth status` is unauthenticated; no hosted CI status is claimed.
- No direct `main` push, force-push, branch-protection bypass, production deployment or database migration rollout was performed.


## Current product architecture reconciliation — 2026-11-28

Commit 4b52bf8 removed the unused Flutter client and native Linux Flutter WebRTC E2E harness, together with the duplicate server/Dockerfile and root docker-compose.yml. The maintained release surfaces are the Next.js Web client, Android/Kotlin WebView shell, .NET/WebView2 Windows wrapper, root Dockerfile, and deploy/docker-compose.yml.

Flutter and native Flutter WebRTC results in earlier sections are historical records of the retired implementation. They must not be presented as current-main verification. CI, nightly, release, Dependabot and version metadata must target only the maintained components. Lossless WebRTC call audio and end-to-end 4K120–240 remain unimplemented/unverified.
