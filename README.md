# HyperCord

Приватный мессенджер (текстовые каналы, голосовые и видеозвонки, демонстрация экрана, файлы, реакции, доска и общий медиаплеер) со сквозным шифрованием (E2EE) для доверенной группы от 2 до 10 пользователей.

## Структура проекта

- `server/` — бэкенд на Go (`coder/websocket`, `modernc.org/sqlite`, без CGO): HTTP API, WebSocket hub, E2EE relay, FCM push-уведомления и RFC 6238 TOTP.
- `web/` — Next.js Web-клиент и статический export (`web/out`), обслуживаемый сервером и используемый в WebView-оболочках.
- `android/` — Android/Kotlin WebView-клиент (`HyperCordAndroid`) с поддержкой Firebase Cloud Messaging (FCM) и фоновых push-уведомлений.
- `windows/` — Windows desktop-клиент (.NET 10 / WinForms + WebView2) с треем, нативными уведомлениями и автозапуском в фоне.
- `deploy/` — production `docker-compose.yml`, `Caddyfile` и конфиг `coturn` для Ubuntu VPS.
- `SPEC.md` — техническая спецификация и криптографические инварианты.
- `docs/CI_CD.md` — CI/CD, security checks и процедура релизов.
- `SECURITY.md` — порядок сообщения об уязвимостях.

## Ключевые возможности

- **E2EE и авторизация**: вход по логину и 6-значному TOTP-коду (Google Authenticator), инвайт-регистрация, сброс TOTP администратором с выдачей одноразового 6-значного кода и привязкой нового TOTP по QR-коду, авто-ротация ключа комнаты при подключении нового участника.
- **Каналы и доступ**: текстовые каналы с настройкой имени и списка допущенных участников (`allowed_users`), индикатор прочитанного (`✓` / `✓✓`), тихие сообщения (`/silent`), встроенный плеер видео/аудио и просмотр изображений, контекстное меню по ПКМ (как в Discord/Telegram).
- **Звонки и уведомления**: WebRTC аудио/видео и screen sharing, приоритет десктопных клиентов, буферизация входящего вызова для оффлайн-пользователей с доставкой при открытии приложения, FCM-пуши на Android и tray-уведомления на Windows, кастомные звуки уведомлений и звонков, статусы присутствия (`В сети`, `Отошёл`, `Не беспокоить`) и отображение типа устройства (ПК/мобильный).
- **MCP-сервер и чат-боты**: встроенный Streamable HTTP MCP (`POST /mcp`) и локальный `stdio`-мост (`server/cmd/mcp`) с авторизацией по scoped API-ключам (`hcmcp_...`), управлением Kanban-доской, пользователями, каналами, E2EE-чатом (с опциональным локальным клиентским шифрованием в `cmd/mcp`), чат-ботами (отдельная квота `MAX_BOTS`), whiteboard, файлами и soundpad.

## Локальный запуск на Windows

### 1. Сервер и Web-клиент
Скопируйте `.env.example` в `.env` в корне репозитория и при необходимости измените `SETUP_TOKEN`:
```powershell
cd web
npm ci
npm run build

cd ..\server
go run ./cmd/server
```
Сервер запустится на `http://localhost:8080`, раздаст статику из `web/out` и создаст SQLite-базу в `./data`.

### 2. Windows Desktop (.NET / WebView2)
```powershell
dotnet restore windows/HyperCord.csproj -r win-x64 --locked-mode
dotnet publish windows/HyperCord.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true
```

### 3. Android APK
```powershell
cd android
.\gradlew.bat :app:assembleDebug --no-daemon
```

## Развёртывание на Ubuntu VPS

Production использует `deploy/docker-compose.yml` (сервер + Caddy + coturn). Подробная инструкция по конфигурации, volumes, резервным копиям и GHCR находится в [`deploy/README.md`](deploy/README.md).

Откройте порты: `80/tcp`, `443/tcp`, `3478/tcp+udp`, `5349/tcp`, `49160-49200/udp`.

## Проверки и тесты

- **Go**: `cd server && gofmt -l . && go vet ./... && go test -race ./...`
- **Web**: `cd web && npm ci && npm run typecheck && npm test && npm run build`
- **Android**: `cd android && ./gradlew --dependency-verification=strict :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --no-daemon`
- **Windows**: `dotnet test windows/HyperCord.Tests/HyperCord.Tests.csproj --configuration Release`

Подробная инструкция: [`docs/CI_CD.md`](docs/CI_CD.md). История изменений: [`CHANGELOG.md`](CHANGELOG.md).
