# Performance and reliability improvements — 2026-11-29

## Changes

- `web/src/app/page.tsx` now memoizes member/message lookups and channel-derived views so unrelated state updates do not repeatedly rebuild them. Local search is deferred; incoming `msg.new` updates use binary-search insertion, and cursor-page loads merge ordered messages instead of sorting the complete loaded message array.
- WebSocket reconnects use exponential backoff with bounded jitter, capped at 30 seconds and reset after a successful `pong`. Status polling now avoids overlapping requests, pauses while the document is hidden, aborts in-flight requests on hide/unmount, and resumes immediately when visible.
- Rich message rendering is memoized by its stable `text` and `token` props. Giphy searches keep their existing debounce and now abort stale in-flight requests. Pasted-image preview URLs are revoked on replacement, dismissal, or unmount.
- SQLite message history now has an index on `(channel_id, seq)`, matching the channel-scoped cursor query. Migration removes the redundant standalone sequence index; a regression test verifies the old-index migration and `EXPLAIN QUERY PLAN` use of the new index.
- Chat history is now a sliding, bounded cache: at most 500 messages per channel and 2,000 total, with active-channel history prioritized. The existing older cursor remains; a compatible channel-scoped `after_seq` cursor lets the UI restore newer pages when scrolling to the newest edge. A focused `useBoundedChatMessages` hook owns the bounded cache and message ref.
- Browser file-v2 AEAD now runs in a dedicated module worker for encryption and decryption. Chunk plaintext/packet and AAD buffers are transferred rather than cloned; the worker zeroes them and its per-file key, and is terminated after use. The queue is capped at two active workers and eight waiters. Wire format, nonce, AAD, chunk boundaries, and Flutter compatibility are unchanged.
- Message body and reaction rendering are extracted into focused memoized components; message types, content parsing, reaction grouping, and scroll-anchor capture/restore are covered by isolated helpers and regression tests.
- Hub broadcasts now snapshot client pointers while holding the hub read lock and enqueue after releasing it. A per-client send/close guard prevents the channel-close race that would otherwise make out-of-lock sends unsafe.
- FCM notification preparation and sends now use a bounded queue (128 jobs) with four workers. FCM HTTP sends honor worker cancellation and have a 12-second timeout. Saturation is best-effort: excess notifications are dropped with a warning instead of spawning unbounded goroutines.

## Confirmed existing protections

- Message history is fetched in pages of 50, and older pages are loaded on scroll; file-transfer v2 encrypts/uploads and decrypts one bounded chunk at a time.
- P2P file sending already waits for `RTCDataChannel.bufferedAmount` to drain below 256 KiB and has bounded receive queues and transfer-size limits.
- Media-frame encryption already runs in `web/public/e2ee-worker.js`. The decrypted-image URL cache is bounded, and shared-media object URLs are cleaned up.
- External safe-fetch clients already have connection, response-header, redirect, and overall timeouts.

## Not changed or not verified

- `web/src/app/page.tsx` remains a large orchestration component. Message body and reaction rendering are now split out, but the message-row shell still owns intertwined touch/context-menu, reply, file, delivery, and modal actions.
- True list virtualization remains deferred: the 500-row cap bounds the DOM already, no virtualization package or DOM test harness exists in `web/package.json`, and rows have asynchronous variable heights (Markdown, TODO lists, reactions/replies, decrypted images and audio/video). Current history prepending preserves the viewport by tracking a real message element, while message jumps use the same mounted-element ref map. Virtualization would need measured-height retention and offscreen jump/anchor semantics across media load/unload; those behaviors are not covered by the available browser E2E harness. No virtualization behavior is claimed.
- The password Argon2id helper has no runtime call site (only tests and an unused page import), so there is no runtime KDF workload to move into a worker. P2P chunks remain 48 KiB and use their existing bounded backpressure path.
- FCM retries are not implemented: a transport timeout can occur after FCM accepts a notification, and the current sender has no idempotency key, so retrying can duplicate user-visible notifications. The bounded queue drops excess best-effort work with warnings; it cancels active HTTP requests on shutdown.
- Hub broadcasts still require a linear client-map snapshot under `RLock`; sends happen after releasing the lock. Sharding was not added for the product's documented 10-user target, and no high-device-count load benchmark was run.
- No memory/CPU benchmark or browser scroll-anchor E2E was run. Window-boundary logic is unit-tested and the newer cursor is API-tested, but variable-height scroll restoration and constrained-network WebRTC saturation remain unverified.

## Verification

- Web: `npm test` passed (103 Vitest tests and 14 Node security tests); `npm run typecheck` and `npm run build` passed.
- Server: uncached `go test -race -count=1 ./...` and `go vet ./...` passed. The forward-history endpoint regression verifies ordering, pagination, invalid/conflicting cursors, and ACL isolation. `git diff --check` passed.

## Page decomposition and virtualization follow-up — 2026-11-29

- Extracted `ChatMessageBody` and `ChatMessageReactions` from the message-map JSX and memoized them behind stable inputs/callbacks. Moved message/member/reaction types to `web/src/lib/chat-types.ts`.
- Extracted call/TODO/Markdown message-kind parsing and added regression tests for default values, completed TODO indexes, and ordinary Markdown.
- Extracted the current element-based history scroll-anchor capture/restore logic and added tests for first-visible selection, preserving the row's pixel offset after prepending, and missing anchors.
- Confirmed ordering and optimistic/live message behavior remain covered by `chat-message-order.test.ts`; bounded history/page edge behavior remains covered by `chat-message-window.test.ts`.
- Virtualization was evaluated and deferred for the concrete reasons above; no new runtime dependency was added. Full row-level action extraction and browser verification of real variable-height anchor behavior remain open.
