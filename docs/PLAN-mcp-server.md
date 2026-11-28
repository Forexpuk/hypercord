# PLAN: HyperCord MCP Server (`feature/mcp-server`)

**Branch:** `feature/mcp-server`  
**Owner Request:** Полностью спланировать и реализовать безопасный, покрытый E2E, регрессионными, security и unit-тестами MCP-сервер для HyperCord:
1. Авторизация по ключу.
2. Функции управления существующей Kanban-доской.
3. Функции управления остальными функциональными элементами платформы (создание и управление пользователями, чат, создание и управление чат-ботами в рамках функционала платформы).

## Acceptance Criteria
1. **Key-based Auth & Security:**
   - Dedicated `mcp_api_keys` table storing only `SHA-256` hash (`key_hash`) and `key_prefix` (`hcmcp_<8hex>_<32b_b64u>`), scopes, optional `bot_id`, `allowed_channels`, `expires_at`, `revoked_at`, `last_used_at`.
   - Header-only auth (`Authorization: Bearer` or `X-MCP-API-Key`), query-string keys rejected (`401`).
   - Optional `MCP_BOOTSTRAP_KEY` (must be >= 32 chars; ignored otherwise), `MCP_ENABLED` toggle (`404` when disabled).
   - Separate MCP rate limiter + brute-force auth failure limiter (`429`), DNS-rebinding `Origin` check (`403`), bounded 256 KiB JSON-RPC body, trailing JSON rejection, structured audit logging without leaking raw keys/plaintext/secrets.
   - Least-privilege RBAC scopes + presets (`readonly`, `kanban`, `bot`, `operator`, `admin`) + private channel ACL intersection.
   - Cascade revocation when a user or bot is disabled/deleted.
2. **Hybrid Transport:**
   - Streamable HTTP MCP endpoint `POST /mcp` (`GET/DELETE /mcp` -> `405`, `Allow: POST`) inside `hypercord-server`.
   - Upgraded `stdio` MCP client `server/cmd/mcp` with proper JSON-RPC 2.0 error handling (`-32700`, `-32600`, `-32601`, `-32602`), `HYPERCORD_MCP_KEY`, and optional local client-side E2EE via `HYPERCORD_ROOM_KEY`.
   - Root `Dockerfile` builds both `hypercord-server` and `hypercord-mcp`.
3. **Kanban Management:**
   - Harden `store` & REST (`/api/kanban`, `/api/kanban/{id}`): `GetKanbanTask`, `ErrNotFound` (`404`) on missing update/delete, partial `PATCH` preserving omitted fields, `assignee_id` active user check, `description` length cap, backwards compatible with `KanbanBoardModal.tsx`.
   - MCP tools: `kanban_list_tasks`, `kanban_get_task`, `kanban_create_task`, `kanban_update_task`, `kanban_move_task`, `kanban_assign_task`, `kanban_delete_task` (all mutations emit `kanban.updated` WS events).
4. **Platform Management (Users, Chat/Channels, Chatbots, Other):**
   - **Users & Devices:** `users_list`, `users_get`, `users_create_invite`, `users_create` (Zero-Knowledge v2), `users_update_role` (last-admin guard), `users_disable` / `users_enable` (last-admin & self guard, WS/ticket/key revocation), `users_reset_totp`, `users_update_profile`, `users_update_status`, `devices_list`, `devices_revoke`.
   - **Channels & Chat:** `channels_list`, `channels_create`, `channels_update`, `channels_delete` (`general` protected), `chat_list_messages`, `chat_send_message` (E2EE envelope + idempotency + ACL), `chat_edit_message`, `chat_delete_message`, `chat_pin_message`, `chat_toggle_reaction`, `chat_toggle_todo`, `chat_mark_read`, `chat_trigger_fx` (fixes legacy `cmd/mcp` bug).
   - **Chatbots:** `bots` table + `users.is_bot`, separate `MAX_BOTS` quota (default 10), bots rejected on human login endpoints (`prelogin`, `challenge`, `login`, `verify-totp`, `login-totp`). REST `/api/bots*` + MCP tools `bots_list`, `bots_get`, `bots_create`, `bots_update`, `bots_rotate_key`, `bots_delete`, `bots_send_message`, `bots_grant_room_keys`.
   - **Other Platform Features:** `whiteboard_list_boards`, `whiteboard_get_elements`, `whiteboard_upsert_element`, `whiteboard_delete_element`, `whiteboard_clear`, `files_list`, `files_quota`, `files_delete`, `soundpad_list`, `soundpad_delete`, `platform_health`, `platform_status`, `platform_metrics`, `mcp_keys_list`, `mcp_keys_create`, `mcp_keys_revoke`.
5. **Testing & Verification:**
   - Unit, security/negative, regression, concurrency, fuzz, and full E2E tests (both `POST /mcp` and `cmd/mcp` stdio + live WebSockets).
   - Local checks: `gofmt -l .`, `go vet ./...`, `go test -count=1 -coverprofile=coverage.out ./cmd/... ./internal/... ./e2e`, `go test -fuzz=Fuzz -fuzztime=5s ./internal/mcp`, `go build ./cmd/server ./cmd/mcp`, `python3 scripts/version.py check`, `git diff --check`.

## Scope & Out-of-Scope
- **In Scope:** `server/` (Go backend, `internal/e2ee`, `internal/mcp`, `cmd/mcp`, `internal/store`, `internal/auth`, `internal/config`, `internal/api`, `e2e`), `Dockerfile`, `.env.example`, `SPEC.md`, `README.md`, `CHANGELOG.md`, `changelogs/`.
- **Out of Scope:** Web UI (`web/src/`) changes, Android/Windows shell changes, outbound bot webhooks, breaking existing REST/WS/E2EE contracts.

## Task Progress
- [x] Step 1: Branch `feature/mcp-server` & task ledger
- [x] Step 2: `server/internal/e2ee` + unit tests
- [x] Step 3: `internal/config` & `internal/auth` extensions + tests
- [x] Step 4: `internal/store` schema migrations & methods + tests
- [x] Step 5: `internal/mcp` server, tools, HTTP handler + tests/fuzz
- [x] Step 6: Wire MCP & REST endpoints into `internal/api` + tests
- [x] Step 7: Upgrade `cmd/mcp` stdio bridge + `Dockerfile`
- [x] Step 8: Full `e2e/mcp_e2e_test.go`
- [x] Step 9: Local verification, documentation, changelog, clean commits

## Verification Summary (2026-11-29)
- Go `gofmt -l .`, `go vet ./...`, `go test -race -count=1 ./cmd/... ./internal/... ./e2e` (MinGW GCC 16.2.0, `CGO_ENABLED=1`): all 11 packages PASS (including `TestWebBrowserSmokeEdgeE2E` & `TestMCPFullPlatformE2E`).
- Go fuzz `FuzzParseRPCRequest` (5s): PASS (111,484 execs).
- `govulncheck ./...`: 0 vulnerabilities.
- `gitleaks dir` & `gitleaks git`: 0 leaks.
- Web `npm audit`, `typecheck`, `vitest` (77/77), `security-tests` (14/14), `next build` (`web/out`): PASS.
- Windows `.NET`: 32/32 PASS.
- Python `version.py check` & `test_version.py`: 10/10 PASS.
- Android `--dependency-verification=strict`: blocked on Windows host by `aapt2-8.13.2-14304508-windows.jar` not listed in Linux-oriented `android/gradle/verification-metadata.xml` (verification left strict).
- Docker / Trivy: not run (Docker not installed on Windows host).
