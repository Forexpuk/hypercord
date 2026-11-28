# Shared-media ACL, upload and storage hardening — 2026-11-28

## Why

Shared media must obey the same channel privacy and resource limits as messages and file attachments. Parsing a multipart upload before checking channel membership allowed a non-member to force temporary-file creation. The media cleanup path also removed database metadata before confirming that the corresponding file had been removed, which could leave untracked disk usage after a filesystem error.

## Changed

- `GET /api/media/state`, `POST /api/media/upload`, `GET /api/media/{id}` and `media.sync` enforce server-side channel membership. Non-members receive a hidden 404. Global media remains available to authenticated users.
- Upload requests carry exactly one `channel_id` query parameter. The handler validates membership before parsing the multipart body; missing or duplicate scope is rejected without consuming/spooling the body.
- Added a four-request global upload semaphore, early Content-Length rejection, `MaxBytesReader`, a 1 MiB multipart memory threshold, and deferred temporary-form cleanup even when parsing fails. Saturated uploads receive 429 with `Retry-After: 2`.
- Shared-media items have a 25 MiB per-file cap, a 256 MiB per-user quota, a 32-item per-user cap and are charged against the same global storage quota as encrypted blobs. SQLite applies the quota conditions atomically.
- Downloads validate canonical UUID-plus-extension IDs, enforce current channel membership and expiry, verify that the stored file is regular and has the expected size, and use explicit content types, `nosniff` and private no-store caching.
- WebSocket media synchronization validates HTTPS YouTube/audio URLs, exact YouTube hosts and IDs, title/time/queue bounds, and channel ownership of internal media URLs. Empty URLs are rejected for non-close actions; close events do not forward irrelevant URLs.
- Expired-media cleanup now lists expired metadata, removes valid files, and only then deletes metadata for successfully removed or already-absent files. Failed removals remain eligible for retry. Invalid identifiers are never used as filesystem paths.
- Updated the Web media player to send channel scope in the upload URL and to report all formats actually accepted by the server.

## Security impact

- Prevents cross-channel media-state/download access and cross-channel internal media URL injection.
- Prevents unauthorized users from causing multipart temporary-file writes before ACL rejection.
- Bounds concurrent multipart work and storage consumption, and avoids losing cleanup metadata after filesystem failures.
- Residual risk: arbitrary direct-audio host DNS resolution and redirect destinations are not pinned. The browser may resolve a hostname differently from the server; local hostname/IP literal checks do not fully eliminate DNS-rebinding or redirect-to-private-address exposure.

## Additional WebSocket and client reliability integration

- Preserved the latest mainline Soundpad revert, Whiteboard reconnect resync and ping-aware media drift correction while retaining channel-scoped upload behavior and URL validation.
- Isolated high-frequency `wb.cursor`/`typing` traffic into a separate 32-token burst / 10-per-second drop-only bucket. Ephemeral floods no longer consume the normal 160-token / 20-per-second control-message budget.
- Malformed WebSocket JSON frames now consume the normal control-message budget instead of bypassing rate limiting.
- Added real WebSocket integration tests: 320 cursor frames followed by a ping/pong exchange stay connected; malformed-frame floods receive a policy-violation close.

## Verification

- Go: `gofmt`, `go test -race -count=1 ./...` (all 10 packages), `go vet ./...`, `go mod verify`, `govulncheck ./...` (no vulnerabilities).
- Web: `npm ci`, `npm audit --audit-level=high` (0 vulnerabilities), TypeScript typecheck, Vitest 77/77, media-worker Node tests 14/14, Next.js production build.
- Firefox E2E: real 2 MiB P2P DataChannel transfer and negative cases; encoded audio/video E2EE with wrong-key fail-closed; 8 MiB encrypted server-file transfer with three authenticated chunks, wrong-key rejection and incomplete-upload cleanup.
- Android Gradle lint/unit/APK validation was attempted but did not start because the host has only Android `platform-tools`, not an SDK platform/build-tools installation.
- Media performance E2E captured 1280×720 at 30 fps and decoded 960×540. This does not validate 4K120–240. Current WebRTC audio uses lossy Opus; lossless audio is not implemented.

## Operational notes

- Web and server must be deployed together because the upload endpoint now requires exactly one `channel_id` query parameter. The current Web client sends it.
- No production deployment, database migration rollout or remote `main` merge was performed as part of this change.
