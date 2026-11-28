# 2026-11-28 — Scoped MCP Server, Key Auth, Kanban Hardening, and Chatbots

## Причина и цель
Реализация безопасного, протестированного (unit, security, regression, fuzz, E2E) MCP-сервера для HyperCord с:
1. Авторизацией по scoped API-ключам (`mcp_api_keys`).
2. Полным управлением существующей Kanban-доской (с устранением найденных дефектов REST API).
3. Управлением остальными элементами платформы: пользователями, устройствами, каналами, E2EE-чатом, чат-ботами, whiteboard, файлами, soundpad и диагностикой платформы.

## Затронутые компоненты и файлы
- `server/go.mod`, `server/go.sum` — добавлен `golang.org/x/crypto` (XChaCha20-Poly1305) для клиентского E2EE в `cmd/mcp`.
- `server/internal/e2ee/` (`e2ee.go`, `e2ee_test.go`) — клиентская совместимая с Web-клиентом реализация XChaCha20-Poly1305 (`hc_msg01:1`, `pad256`, `hc-seal-v1`).
- `server/internal/config/` (`config.go`, `config_test.go`) — `MCP_ENABLED`, `MCP_BOOTSTRAP_KEY` (минимум 32 символа), `MAX_BOTS`.
- `server/internal/auth/` (`auth.go`, `auth_test.go`) — генератор ключей `hcmcp_<8hex>_<32b_b64u>`, brute-force и request rate limiters для MCP.
- `server/internal/store/` (`sqlite.go`, `mcp_bots.go`, `sqlite_test.go`) — идемпотентные миграции (`users.is_bot`, `bots`, `mcp_api_keys`), защита последнего админа, каскадный отзыв MCP-ключей при `DisableUser`, `ErrNotFound` для отсутствующих Kanban-задач и каналов, атомарные операции создания/ротации/удаления ботов.
- `server/internal/mcp/` (`scopes.go`, `protocol.go`, `http_handler.go`, `tools_kanban.go`, `tools_users.go`, `tools_chat.go`, `tools_bots.go`, `tools_platform.go`, `mcp_test.go`) — ядро MCP JSON-RPC 2.0, Streamable HTTP `POST /mcp`, RBAC-скоупы и пресеты, пересечение ACL каналов, аудит-логирование без утечки секретов, все инструменты платформы и fuzz-тест.
- `server/internal/api/` (`handlers.go`, `mcp_bots.go`, `handlers_test.go`) — маршруты `/mcp`, `GET /api/kanban/{id}`, `/api/admin/mcp-keys*`, `/api/bots*`, частичное обновление Kanban `PATCH`, запрет человеческого входа для `is_bot`.
- `server/cmd/mcp/` (`main.go`, `main_test.go`) — обновлённый `stdio`-мост к `POST /mcp` с корректной обработкой JSON-RPC ошибок (`-32700`/`-32600`), лимитами и опциональным локальным клиентским E2EE через `HYPERCORD_ROOM_KEY`.
- `server/e2e/` (`web_e2e_test.go`, `mcp_e2e_test.go`) — сквозной E2E тест через `POST /mcp`, реальный бинарник `cmd/mcp` и живые WebSocket-клиенты.
- `Dockerfile`, `.env.example`, `SPEC.md`, `README.md`, `docs/PLAN-mcp-server.md`.

## Security Impact
- Сервер остаётся Zero-Knowledge E2EE: в БД хранятся только SHA-256 хеши MCP-ключей, чат-инструменты оперируют E2EE-конвертами, клиентское шифрование/расшифровка выполняются локально в `cmd/mcp`.
- Ключи принимаются только в заголовках (`Authorization: Bearer` / `X-MCP-API-Key`), query-параметры отклоняются (`401`).
- Защита от DNS-rebinding (`Origin`), oversized payload (`256 KiB`), trailing JSON (`-32700`), brute-force и flood rate limits (`429`), эскалации привилегий (`ValidateMemberAssignableScopes` + `AdminOnly`), утечек приватных каналов (`allowed_users` + `bot.allowed_channels`), отключения/понижения последнего админа и входа ботов через TOTP/Ed25519.
- Устранены дефекты предыдущего прототипа `cmd/mcp` (неработающий `trigger_fx`, неподставляемый `limit`, отсутствие `url.QueryEscape`, молчаливое игнорирование битого JSON) и Kanban REST API (`200 OK` при отсутствии `task_id`, потеря полей при частичном `PATCH`).

## Ограничения и ручные действия
- На Windows без установленных `gcc`/`docker` не запускались `go test -race`, `govulncheck`, `gitleaks` и сборка Docker-образа; эти проверки остаются за Linux/CI-окружением (локально выполнена полная проверка без `-race`, с `go vet`, fuzz и E2E).
- После мержа/деплоя на существующий инстанс необходимо пересобрать образ по обновлённому `Dockerfile` (добавляет `/app/hypercord-mcp`) и выпустить первый MCP-ключ через `POST /api/admin/mcp-keys` (или временно задать `MCP_BOOTSTRAP_KEY` длиной ≥ 32 символов).
