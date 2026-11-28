# 2026-11-29 — Admin UI для управления MCP-ключами и чат-ботами

## Причина и цель
Добавить управление MCP API-ключами, чат-ботами и выдачей E2EE-ключей комнаты ботам непосредственно в Web-интерфейс администратора без необходимости использовать CLI/curl.

## Затронутые компоненты и файлы
- `web/src/lib/mcp-admin.ts` — типы, 19 MCP scopes, 5 пресетов (`readonly`, `kanban`, `bot`, `operator`, `admin`), проверка ограничений прав по ролям (`ValidateMemberAssignableScopes` parity), валидация и сборка payload для `POST /api/admin/mcp-keys`, `POST /api/bots`, `PATCH /api/bots/{id}`, генерация сниппетов подключения.
- `web/src/lib/mcp-admin.test.ts` — 6 Vitest-наборов unit-тестов (паритет пресетов/скоупов, запрет эскалации admin-only scopes на `member`/`bot`, статусы ключей, валидация создания/обновления, сниппеты и fingerprint).
- `web/src/components/AdminMcpKeysTab.tsx` — вкладка «MCP-ключи» (`GET/POST/DELETE /api/admin/mcp-keys`): статистика, фильтр отозванных, форма создания ключа с пресетами/скоупами/каналами/TTL, одноразовый показ `api_key` только в памяти React + готовые сниппеты (`curl`, PowerShell, `hypercord-mcp`), отзыв с подтверждением.
- `web/src/components/AdminBotsTab.tsx` — вкладка «Чат-боты» (`GET/POST/PATCH/DELETE /api/bots`, `POST /api/bots/{id}/rotate-key`): создание бота, редактирование, включение/отключение, ротация ключа с одноразовым показом, удаление с подтверждением, кнопка выдачи запечатанного E2EE-ключа комнаты (`onGrantBotRoomKeys`).
- `web/src/components/SettingsModal.tsx` — раздел «Администрирование» в сайдбаре (`role === "admin"`) с вкладками `mcp_keys` и `bots` и безопасным сбросом при не-админ роли.
- `web/src/app/page.tsx` — кнопка быстрого входа в админку в шапке боковой панели для администратора, передача `members`/`channels`/`onMembersChanged`/`onGrantBotRoomKeys` (`sealRoomKey` -> `POST /api/room/keys`), бейджи `BOT` в списке участников и профиле, скрытие звонков и TOTP-сброса для ботов.
- `docs/PLAN-mcp-admin-ui.md`, `CHANGELOG.md`.

## Security Impact
- UI управления MCP и ботами отображается и монтируется только при `role === "admin"`, при этом авторизация по-прежнему принудительно проверяется на сервере.
- Одноразовые секретные ключи (`api_key`) при создании ключа/бота и ротации хранятся исключительно в памяти React и очищаются при скрытии или закрытии модального окна (`localStorage`/`sessionStorage` и логи не используются).
- E2EE-ключи комнаты по-прежнему запечатываются на стороне клиента (`sealRoomKey`) под X25519 `identity_pubkey` бота — сервер получает только ciphertext.

## Проверки и результаты (Windows host, 2026-11-29)
- `npm.cmd run typecheck` (`tsc --noEmit`) — PASS.
- `npm.cmd test` — PASS: Vitest 10 файлов / 83 теста (включая `src/lib/mcp-admin.test.ts` 6/6) + Node security-tests 14/14.
- `npm.cmd run build` (`next build --webpack`) — PASS, статический экспорт `web/out` обновлён.
- `CGO_ENABLED=1 go test -race -count=1 ./e2e` — PASS (`ok hypercord/server/e2e 10.472s`).
- `gitleaks dir . --config .gitleaks.toml --redact --no-banner` и `gitleaks git . --baseline-path .gitleaks-baseline.json --redact --no-banner` — 0 утечек.
