# PLAN: Admin UI для управления MCP-ключами и чат-ботами

## 1. Исходная формулировка владельца
> «Добавь управление новым функционалом прямо в админку, в интерфейсе»

## 2. Цель и scope
Добавить в Web-клиент (`web/`) графический интерфейс администратора для управления MCP API-ключами и чат-ботами поверх существующего REST API (`/api/admin/mcp-keys`, `/api/bots`, `/api/room/keys`):

- **Вкладки администратора в `SettingsModal` (раздел «Администрирование», видимый только `role === "admin"`):**
  - `MCP-ключи` (`GET/POST/DELETE /api/admin/mcp-keys`):
    - Список ключей, статус (`Активен` / `Отозван` / `Истёк`), префикс, владелец (с меткой `BOT` при `bot_id`), права (`scopes`), ограничение по каналам, даты создания / последнего использования / истечения, фильтр «Показать отозванные».
    - Форма выпуска ключа: название, владелец, пресеты (`readonly`, `kanban`, `bot`, `operator`, `admin` с учётом роли владельца), ручной выбор scopes с блокировкой admin-only scopes для не-админов, фильтр по каналам, срок действия.
    - Одноразовый баннер показа созданного ключа (только в памяти React, без сохранения в `localStorage`/логи, с очисткой при закрытии) + готовые сниппеты подключения (`curl`, PowerShell, `hypercord-mcp` JSON).
    - Отзыв ключа с подтверждением (`DELETE /api/admin/mcp-keys/{id}`).
  - `Чат-боты` (`GET/POST/PATCH/DELETE /api/bots`, `POST /api/bots/{id}/rotate-key`, `POST /api/room/keys`):
    - Карточки ботов с аватаром, описанием, статусом (`Активен`/`Отключён`), разрешёнными каналами, scopes и отпечатком `identity_pubkey`.
    - Создание бота (`username`, `display_name`, `description`, `avatar_color`, пресеты/scopes, каналы, опциональный `identity_pubkey`) с одноразовым показом созданного `api_key`.
    - Переключение `enabled`, редактирование параметров и прав (`PATCH /api/bots/{id}`), ротация ключа (`POST /api/bots/{id}/rotate-key`), удаление бота (`DELETE /api/bots/{id}`).
    - Кнопка «Выдать E2EE-ключ комнаты»: локально запечатывает все эпохи из `session.bundle.room_keys` на `bot.identity_pubkey` через `sealRoomKey` и отправляет на `POST /api/room/keys`.
- **Интеграция в `web/src/app/page.tsx`:**
  - Кнопка быстрого входа в админ-панель (для `session.role === "admin"`) в шапке боковой панели рядом с настройками.
  - Передача `members`, `channels`, `onMembersChanged`, `onGrantBotRoomKeys` в `SettingsModal`.
  - Метка `BOT` у чат-ботов в списке участников и в модалке профиля, скрытие звонков и TOTP-сброса для ботов.
- **Тесты и сборка:**
  - Доменный модуль `web/src/lib/mcp-admin.ts` + Vitest unit-тесты `web/src/lib/mcp-admin.test.ts`.
  - Обновление `web/out`, прогон `typecheck`, `test`, `build`, `server` E2E (`./e2e`) и `gitleaks`.

## 3. Out of scope
- Изменение бэкенд-схемы БД, криптографического протокола или контрактов REST/MCP API.
- Нативные изменения в `android/` и `windows/` (оба используют встроенный WebView к статическому Web-клиенту `web/out`).
- Прямые коммиты/слияние в `main` без отдельного разрешения владельца.

## 4. Критерии приёмки
1. Обычный пользователь (`role !== "admin"`) не видит вкладок и кнопки администрирования MCP/ботов; даже при принудительной передаче `initialTab` отображается вкладка профиля.
2. Администратор может выпустить и отозвать MCP-ключ, создать/отредактировать/включить-отключить/удалить бота, перевыпустить ключ бота и выдать боту запечатанный E2EE-ключ комнаты без использования curl.
3. Нельзя назначить admin-only scopes (`users:write`, `bots:write`, `channels:write`, `keys:admin`) не-админу или боту ни в UI, ни в `mcp-admin.ts`.
4. Одноразовые секреты `api_key` не сохраняются в `localStorage`/`sessionStorage` и не логируются; сбрасываются при скрытии или закрытии модального окна.
5. `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run build`, `CGO_ENABLED=1 go test -race -count=1 ./e2e` и `gitleaks` проходят без ошибок.

## 5. Статус и шаги
- [x] Создана ветка `feature/mcp-admin-ui` от `main` (`24cbdc3`).
- [x] Создан модуль `web/src/lib/mcp-admin.ts` и unit-тесты `web/src/lib/mcp-admin.test.ts`.
- [x] Созданы компоненты `web/src/components/AdminMcpKeysTab.tsx` и `web/src/components/AdminBotsTab.tsx`.
- [x] Интегрированы вкладки в `SettingsModal.tsx` и кнопка админки / бейджи `BOT` в `web/src/app/page.tsx`.
- [x] Проведены локальные проверки (`typecheck`, `test` 83 Vitest + 14 Node, `build`, `go test -race -count=1 ./e2e`, `gitleaks dir` & `gitleaks git` — 0 утечек).
- [x] Обновлены `CHANGELOG.md` и `changelogs/2026-11-29-mcp-admin-ui.md`.
