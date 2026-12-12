# HyperCord — Техническая спецификация (`SPEC.md`)

## 1. Цель и рамки

Приватный саморазвёртываемый E2EE-мессенджер для доверенной группы (2–10+ участников): чат, голосовые и видеозвонки (P2P Mesh + встроенный Go-SFU), демонстрация экрана, файлы, канбан-доска, совместная доска, общий медиаплеер и Zero-Knowledge MCP-интеграции.

Приоритеты по убыванию: **приватность (Zero-Knowledge E2EE)**, **удобство для пользователя**, **минимальная нагрузка на VPS**, **надёжность и проверяемость**.

**Поддерживаемые платформы:**
- **Web / PWA (`web/`):** основной клиент на Next.js (статический export `web/out`, раздаётся напрямую Go-сервером), включая static-only Service Worker (`sw.js`, строго `network-only` для `/api/*`, `/mcp`, `/ws`).
- **Windows (`windows/`):** нативный десктоп-клиент на .NET 10 + WinForms + WebView2 (профили серверов Prod/Staging/Custom, DPAPI vault для локального KEK, сохранение геометрии окна, бейдж непрочитанных в трее, глобальные хоткеи `Ctrl+Shift+M` / `Ctrl+Shift+V`, проверка обновлений по `SHA256SUMS`, опциональная Authenticode-подпись).
- **Linux (`linux/`):** нативный десктоп-клиент на **Rust + Tauri v2 + WebKitGTK** со строгой политикой origin (`url_policy.rs`), системным треем, нативными уведомлениями, глобальными хоткеями и переключением сервера.
- **Android (`android/`):** Kotlin WebView-оболочка с Firebase Cloud Messaging (`installation_id`), Foreground Service + Full-Screen Intent для входящих звонков (`CallNotificationService`), аппаратным Android Keystore AES-256-GCM vault (`AndroidKeystoreVault`), Android Share Sheet (`ACTION_SEND`) и настраиваемым HTTPS-сервером.
- **MCP CLI & Bots (`server/cmd/mcp`, `server/cmd/kanban-bot`):** Zero-Knowledge локальный `stdio`-мост (`hcmcp2_` composite token) и event-driven WebSocket-боты.

**Модель «2 → 10 пользователей»:**
- Приватная комната без публичной регистрации (`invite-only`), роли `admin` и `member`, лимиты `MAX_USERS` и `MAX_BOTS` в `.env`.
- Мультиустройственность с управлением и отзывом активных сессий и устройств (`/api/devices`).

---

## 2. Архитектура

```text
 ┌──────────────────────────┐    WSS (сигналинг, чат, SFU, события)    ┌────────────────────────┐
 │ Клиенты: Web / PWA /     │ ◄──────────────────────────────────────► │  Go-сервер (Go 1.26)   │
 │ Windows (.NET 10) /      │    HTTPS (файлы, бандлы, MCP, REST API)  │  + SQLite (modernc)    │
 │ Linux (Rust/Tauri v2) /  │                                          │  + Embedded Go-SFU     │
 │ Android (Kotlin)         │                                          │    (pion/webrtc v4)    │
 └────────────┬─────────────┘                                          └───────────┬────────────┘
              │  2–4 участника: WebRTC P2P Mesh (DTLS-SRTP + Media E2EE v4)        │
              │  5–10 участников: Embedded Go-SFU (opaque E2EE RTP forwarding)     │
              │  Fallback через coturn при симметричном NAT                 ┌──────┴──────┐
              ▼                                                             │   coturn    │
 ┌──────────────────────────┐                                               └─────────────┘
 │   Участники B .. N       │                                               ┌─────────────┐
 └──────────────────────────┘                                               │    Caddy    │ TLS 1.3 + PQC
                                                                            └─────────────┘
```

Компоненты на Ubuntu VPS (`deploy/docker-compose.yml`):
- **Caddy:** автоматический TLS 1.2/1.3 с гибридным постквантовым обменом ключей (`X25519MLKEM768`), строгим CSP, HSTS, `Permissions-Policy` и reverse proxy на Go-сервер.
- **Go-сервер:** HTTP API (разбит на доменные модули в `internal/api/`), WebSocket hub, встроенный Go-SFU (`internal/sfu/`), Zero-Knowledge MCP (`internal/mcp/`), аудит-логи, Prometheus `/api/admin/metrics/prometheus`, read-only парсер SSH-попыток.
- **SQLite:** `modernc.org/sqlite` (без CGO), WAL-режим, идемпотентные обратно-совместимые миграции.
- **coturn:** STUN/TURN с временными HMAC-кредитами (`use-auth-secret`).

---

## 3. Технологический стек

| Слой | Технология |
| :--- | :--- |
| Web / PWA | Next.js 16 (Static Export), React 19, TypeScript, `@noble/ciphers`, `@noble/hashes`, `@noble/curves`, `@noble/post-quantum` (ML-KEM-1024) |
| Windows Desktop | .NET 10 LTS, WinForms, WebView2, Win32 DPAPI (`crypt32.dll`), Global Hotkeys (`user32.dll`) |
| Linux Desktop | Rust (2021), Tauri v2, WebKitGTK 4.1, system tray, `url_policy` + XDG config |
| Android | Kotlin, Android WebView, Firebase Messaging + Firebase Installations, `AndroidKeyStore`, `CallNotificationService` |
| Backend | Go `1.26.12` (stdlib `crypto/mlkem`, `crypto/fips140`), `coder/websocket`, `modernc.org/sqlite`, `pion/webrtc/v4` |
| Деплой (VPS) | Docker Compose + Caddy + coturn (Ubuntu Linux, UID 10001, read-only rootfs, `cap_drop: ALL`) |

---

## 4. Криптография, E2EE, PQC и соответствие стандартам

### 4.1. Регистрация, вход, MFA и Passkeys
1. **Первый запуск (Админ):** `POST /api/setup` с `SETUP_TOKEN`, логином, паролем и обязательной привязкой TOTP (RFC 6238).
2. **Приглашения:** одноразовые инвайт-коды (`POST /api/invites`, TTL 24 часа).
3. **Аутентификация:** Ed25519 challenge-response + TOTP (6 цифр), **одноразовые TOTP recovery codes** (SHA-256 хеши в `totp_recovery_codes`) и **WebAuthn / Passkeys** (ES256 / Ed25519, `webauthn_credentials`). WebAuthn challenges одноразовые и привязаны к purpose, origin и RP ID; регистрационные challenges дополнительно привязаны к точному device session. Регистрация требует независимый step-up: Ed25519-подпись существующим account auth key (`auth_seed`) над domain-separated v2 transcript, который связывает user ID, device ID, challenge, SHA-256 credential ID, `clientDataJSON` и точный attestation/legacy payload. Поэтому одного bearer token недостаточно; замена credential ID или регистрационного payload после подтверждения отклоняется. Для `fmt=none` `attStmt` обязан быть пустой CBOR-картой (CBOR `null`/`undefined` отклоняются). Поддерживается `packed` self-attestation только с `alg`/`sig`, проверенной ключом из authenticator data; `x5c` device certificate chains и другие форматы не принимаются. UP+UV+AT flags, credential ID и COSE public key проверяются; SPKI строится сервером, а не принимается на доверии от клиента. Вход требует UP+UV, валидную подпись, RP ID и монотонный `signCount` там, где аутентификатор его поддерживает. Для обеих операций User Verification обязательна.
4. **Типы аутентификаторов:** внешние FIDO2 security keys (например, YubiKey) не ограничены `platform` attachment; встроенные platform authenticators используют Windows Hello, Android device screen lock/биометрию или аналогичную системную проверку. HyperCord не получает и не хранит биометрические шаблоны. `attestation: none` выбран намеренно: сервер проверяет структуру регистрации и ключ, но не собирает аппаратную аттестацию/идентификаторы устройства.
5. **Клиенты:** браузеры с WebAuthn работают через стандартный WebAuthn API. Web parser принимает как новые camelCase, так и прежние snake_case option fields для login во время rolling deploy; сервер временно возвращает обе формы. Новый клиент не регистрирует ключ на старом сервере без `registration_proof_required`; старые клиенты не могут обойти step-up на новом сервере и должны обновиться для регистрации. Android WebView включает app-scoped WebAuthn через AndroidX WebKit и Credential Manager; приложение предварительно проверяет Digital Asset Links ассоциацию текущего RP-домена с package `com.nexxrt.hypercord` и всеми текущими signing certificates установленного приложения, без redirect/cache, а при отсутствии/ошибке ассоциации отключает Passkeys. Windows desktop использует WebView2; Windows Hello и физические security keys в нативной оболочке требуют отдельной проверки на поддерживаемом WebView2 Runtime, поэтому browser Edge/Chrome остаётся контрольным способом.
6. **Разделение секретов:** Passkey аутентифицирует пользователя на сервере, но не заменяет пароль шифрования E2EE bundle. После Passkey login пользователь по-прежнему вводит encryption password для локальной разблокировки приватных ключей; биометрия не передаётся серверу.
7. **Аудит:** неизменяемый журнал `audit_logs` фиксирует все операции входа, неудачные попытки, выпуск/отзыв ключей, Passkeys, recovery codes и административные действия.

### 4.2. Bundle v2 (server-blind at rest для новых и мигрированных Web accounts; rollout legacy ещё продолжается)
- **Реализованная Web KDF:** Argon2id v1.3 (`memory = 64 MiB`, `iterations = 3`, `parallelism = 1`, `salt = 16 bytes`, `KEK = 32 bytes`). `deriveKekFromPassword` используется при регистрации, setup, TOTP login и Passkey login.
- **Ключи пользователя:** `auth_keypair` (Ed25519), `identity_keypair` (X25519), опциональная постквантовая пара **ML-KEM-1024** (`users.pqc_kem_pubkey`, FIPS 203).
- **Web bundle v2:** новая регистрация и первичная настройка создают случайный 16-byte `kdf_salt`, выводят 32-byte KEK через Argon2id (64 MiB, 3 iterations, parallelism 1) и шифруют bundle локально. На сервер уходят только `kdf_salt`, `bundle_version=2`, public keys и encrypted bundle; `sync_key` не отправляется. TOTP и Passkey login используют один и тот же client-side unlock path. Старые bundle-v1 аккаунты автоматически мигрируют при первом успешном TOTP/Passkey входе: браузер расшифровывает legacy bundle, выводит новый KEK из введённого пользователем encryption password, шифрует bundle заново и отправляет одноразовый v1→v2 update. Сервер атомарно сохраняет новый salt/ciphertext и очищает `sync_key`; v2 updates сохраняют прежний salt, downgrade запрещён. Потеря encryption password означает потерю доступа к bundle и зашифрованным данным: серверного recovery key нет. Аккаунты, которые ещё не вошли и не мигрировали, остаются server-decryptable. Это защита от database-only compromise, но не от actively malicious same-origin web deployment, способного подменить JavaScript и перехватить пароль.
- **Локальная защита Web KEK:** KEK, bearer token, decrypted bundle, identity/ML-KEM private seeds остаются только в RAM вкладки и не сохраняются в `localStorage`; после полной перезагрузки страницы требуется повторная TOTP/Passkey-аутентификация и ввод encryption password. Drafts и sent-message history также memory-only; pending outbox хранит только ciphertext, nonce и delivery metadata. Windows DPAPI (`DpapiVault.cs`) и Android `AndroidKeyStore` (`AndroidKeystoreVault.kt`) относятся к отдельным платформенным vault-интеграциям и не меняют описанный Web flow.

### 4.3. Room-key envelopes (`hc-seal-v1/v2/v3`) и message crypto profile `hc-msg-v3`
- **Legacy envelopes:** `hc-seal-v1` использует X25519 ephemeral ECDH + XChaCha20-Poly1305 без AEAD AAD. `hc-seal-v2` использует X25519 + ML-KEM-1024 (NIST FIPS 203) → HKDF-SHA-384 → AES-256-GCM; AAD v2 аутентифицирует производный salt, но не recipient/epoch context. Оба формата остаются decrypt-only для ранее сохранённых ключей. Новый Web `/api/setup` заранее выбирает client-generated `user_id` и выдаёт initial room key только в v3 с контекстом `global` / epoch 1 / user ID; сервер отклоняет v1/v2 bootstrap для bundle-v2.
- **Новый формат `hc-seal-v3`:** AES-256-GCM + HKDF-SHA-384 с каноническим transcript в KDF info и AEAD AAD. Transcript domain-separated и включает algorithm, `room_scope`, `epoch` (uint64 big-endian), `recipient_type` и `recipient_id` с length-prefix полями. При unseal клиент обязан передать ожидаемый context; envelope с другим scope, эпохой или получателем не расшифровывается. Сервер сравнивает поля v3 с фактической DB row перед сохранением.
- **Политика выбора алгоритма для новых grants:** у пользователя с зарегистрированным и валидированным `users.pqc_kem_pubkey` используется hybrid v3 `X25519 + ML-KEM-1024`; пользователь без ML-KEM получает classical v3 `X25519`; MCP API credentials пока имеют только X25519 `e2ee_pubkey` и получают classical v3. Это обеспечивает context binding для всех новых grants; PQC-защита пока отсутствует у MCP credentials. Новые исторические grants и ротации принимают только v3. Уже сохранённые v1/v2 envelopes остаются неизменяемыми и доступны для расшифровки старым ключевым материалом.
- **Граница доверия:** hybrid v3 защищает envelope от пассивного перехвата и будущих квантовых атак на классический ECDH. Для новых и мигрированных Web accounts bundle v2 не содержит server-held KEK, поэтому database-only compromise не раскрывает X25519/ML-KEM private seeds. Неперешедшие v1 accounts остаются уязвимы к раскрытию со стороны сервера. Bundle v2 не защищает от actively malicious same-origin deployment, способного доставить изменённый JavaScript и перехватить encryption password; это не устраняет residual H-03/H-04 trust-boundary проблемы: TOFU защищает только после первого наблюдения и не заменяет независимую key transparency.
- **Атомарная ротация эпох:** `POST /api/room/keys` с объектом `transition` фиксирует следующую эпоху, полный snapshot активных human users, owner-attested E2EE bots и активных E2EE MCP credentials одной SQLite-транзакцией. Каждый human recipient обязан иметь валидную self-signed account key record; E2EE bot допускается только при валидной owner-signed bot record и валидной self-signed record владельца. Non-E2EE bots не являются room-key recipients. В `room_key_epoch_commits` сохраняются epoch, transition ID, предыдущая эпоха, actor, digest запроса и монотонный `recipient_sequence_snapshot`; `room_key_epoch_recipients` фиксирует получателей этой ротации. Таблица `room_key_recipient_sequence` присваивает каждому user/MCP credential устойчивый AUTOINCREMENT sequence в той же транзакции, что и создание principal. Неполный snapshot, epoch jump, повтор эпохи с другим материалом или неполная запись отклоняются. Точный повтор идемпотентен; конфликт возвращает HTTP 409. Ошибка записи любого получателя откатывает всю транзакцию.
- **Исторические grants:** новые пользователи и credentials могут получить только уже существующие эпохи. Существующие конверты append-only и неизменяемы; выдача не может переписать envelope или добавить пропущенного получателя в snapshot эпох, созданных после включения commit ledger. Запросы grant повторно проверяют активную admin authority внутри транзакции. Для эпох с commit ledger допускаются только principals с sequence строго больше зафиксированного watermark; изменение `created_at`, совпадение Unix-second и VACUUM не меняют результат. При миграции legacy ledger watermark восстанавливается консервативно по `created_at`; совпавшие секунды могут привести к отказу в выдаче, но не к выдаче истории старому principal. Для legacy-эпох без `room_key_epoch_commits` сервер не может восстановить исходный recipient snapshot; такие исторические grants остаются совместимыми, но не имеют полной snapshot-проверки.
- **Ограничение MCP PQC:** `mcp_api_keys` пока содержит только X25519 `e2ee_pubkey`, без ML-KEM public key. MCP envelopes теперь context-bound v3, но не имеют постквантовой защиты. Для hybrid v3 потребуется отдельное расширение схемы, клиентского provisioning и безопасной доставки ML-KEM private seed.
- **Подписанный epoch transition:** каждый новый `POST /api/room/keys` transition обязан содержать Ed25519 `signature`, созданную клиентом из `bundle.auth_seed`. Канонический transcript domain-separated и включает `room_scope`, `transition_id`, `actor_user_id`, `previous_epoch`, новый `epoch`, а также полный отсортированный список user/MCP grants: grant epoch, recipient type/ID и SHA-256 точных байтов envelope. Это включает исторические grants, передаваемые в том же запросе. Сервер повторно проверяет активную admin authority и подпись против `users.auth_pubkey` внутри транзакции до записи. В `room_key_epoch_commits` сохраняются transition hash, signature и actor public key; `room_key_epoch_transition_entries` хранит envelope hashes всех подписанных entries. `GET /api/room/keys` всегда возвращает `epoch_commits`, включая пустой массив и legacy rows с пустыми новыми полями; отсутствие или malformed metadata является protocol error, а не поводом перейти к unsigned fallback. Web-клиент проверяет transcript/signature и хэш собственного envelope до unseal, считает эпоху proof-required при наличии любого signed metadata/transition entries даже если отдельное поле удалено, а также отвергает опубликованный signed commit, если для получателя отсутствует соответствующая запись. Для собственной учётной записи trust key выводится локально из `auth_seed`; для других human administrators `auth_pubkey` из member directory сверяется с self-signed account key record и локальным TOFU pin до проверки epoch proof. На первом контакте злонамеренный сервер всё ещё может заменить auth key вместе с self-signature; same-origin script/очистка browser storage также могут удалить или изменить pin. Role metadata остаётся server-controlled и не входит в независимо авторизованный role-change record. Злонамеренный сервер также может скрыть commit row/array целиком при первом контакте; без out-of-band fingerprint или transparency log клиент не может доказать отсутствие записи. Это не полноценная защита от злонамеренного сервера.
- **Signed standalone historical grants:** new standalone user, bot, and dedicated MCP historical-grant requests require an Ed25519-signed `grant_batch`, separate from `transition`. A batch covers exactly one recipient and may contain several epochs. Its domain-separated transcript binds the global room scope, batch UUID, actor user ID, recipient type/ID, epochs, and SHA-256 of each exact envelope. The store verifies the active administrator and signed account key record, atomically persists the batch and entries, and treats exact retries as idempotent. `GET /api/room/keys` and MCP room-key listing include `grant_batches`; clients verify the matching batch and envelope before unsealing. Pre-existing unbatched rows remain an explicit legacy exception; an unchanged v3 envelope may be re-attested after current recipient and context validation, whereas v1/v2 envelopes remain decrypt-only. This does not solve first-contact trust, server-controlled role metadata, or legacy proof omission.
- **Подписанные account key records и TOFU:** human account публикует canonical domain-separated Ed25519 record, подписанный его `auth_seed`. Transcript имеет wire encoding: `domain = "hypercord:account-key-record:v1\0" || u32be(len(user_id)) || user_id_utf8 || u64be(generation) || u32be(len(suite)) || "hc-seal-v3" || u32be(len(identity_pubkey)) || identity_pubkey || u32be(len(pqc_pubkey)) || pqc_pubkey`; отсутствие ML-KEM задаётся нулевой длиной последнего поля. `key_record_signature` — Ed25519 signature над этими точными байтами, в unpadded base64url. Generation 1 требует пустой PQC field; generation 2 требует ML-KEM-1024 public key длиной 1568 bytes. Новые Web setup/registration создают generation 1; успешный login мигрирует legacy accounts после локальной разблокировки bundle и self-attests generation 1/2. PQC enrollment атомарно добавляет ML-KEM public key, зашифрованный bundle с private seed и generation-2 signature. Web-клиент проверяет подпись до использования human recipient key, сверяет собственные directory keys с локально выведенными из bundle и сохраняет TOFU pins auth/identity/PQC keys в local storage. Подмена ключей, rollback и неподдерживаемые изменения generation отклоняются. Разрешён только переход generation 1 → 2 при добавлении PQC; полноценная ротация ключей не реализована.
- **Ограничения TOFU:** self-signature не является независимым identity proof. Злонамеренный сервер может заменить auth public key вместе с подписью при первом контакте; same-origin script или очистка browser storage могут удалить/изменить pin. Независимой key transparency, out-of-band fingerprint verification и подписанного role-change протокола пока нет. E2EE bot keys имеют отдельный owner-attested generation-1 record: transcript domain `hypercord:bot-account-key-record:v1\0` связывает `bot_user_id`, `owner_user_id`, generation, suite и X25519 identity key; подпись создаётся `auth_seed` владельца. Сервер принимает запись только от текущего admin-владельца, чья собственная human account record валидна; клиент проверяет и TOFU-pins владельца до проверки bot signature. После attestation bot identity key immutable; для замены требуется удалить и создать bot заново. Bot ML-KEM generation пока не поддерживается. MCP credential `e2ee_pubkey` не покрыт account-key-record протоколом. v3 связывает envelope с `recipient_id`, но не заменяет независимую аутентификацию получателя.
- **Шифрование сообщений (`hc-msg-v3`):**
  - `v1/v2` (совместимость): `XChaCha20-Poly1305` с subkey `HKDF-SHA-256(room_key, "hc_msg01:1")` и AAD `message_id|sender_device_id|epoch`.
  - `v3` (CNSA 2.0-ориентированный профиль): `AES-256-GCM` с subkey `HKDF-SHA-384(room_key, "hc_msg_cnsa_v3")` и 96-битным случайным nonce (`DecryptMessageAny` прозрачно читает message v1/v2/v3).
- **FIPS 140-3 режим сервера:** сервер отражает `fips140_enabled` и `fips140_enforced` в `/api/status` и `/api/metrics`. `GODEBUG=fips140=on` включает режим Go Cryptographic Module; целевые Go E2EE-тесты в этом режиме проходят. `GODEBUG=fips140=only` включает strict enforcement non-approved operations, но текущий протокол HyperCord использует X25519, arbitrary-IV AES-GCM API и legacy ChaCha20-Poly1305, которые strict-only режим запрещает; целевые E2EE-тесты в `only` завершаются ошибкой на этих границах. Поэтому strict-only сейчас не является поддерживаемым профилем запуска. Эти флаги отражают runtime-состояние Go-модуля, а не сертификат FIPS 140-3 для HyperCord в целом; браузерный код на Noble/WebCrypto не выполняется внутри Go Cryptographic Module. Не заявлять product-level FIPS validation на основании этих флагов.
- **Safety Numbers:** 6×5 цифр + эмодзи-отпечаток активного `room_key` для визуальной проверки отсутствия MITM.
- **Media E2EE v4:** WebRTC `RTCRtpScriptTransform` (`/e2ee-worker.js`) с автоматической перегенерацией ключа при смене `key_epoch` во время звонка.

---

## 5. Функциональные возможности

- **Чат:** Markdown, code blocks, replies, **E2EE Threads** (`thread_root_id` + боковая панель треда), **E2EE Polls** (`/poll Вопрос | Вариант 1 | Вариант 2` + `/api/messages/{id}/poll-votes`), `@username`/`@all` упоминания с подсветкой и per-channel режимом уведомлений (`all` / `mentions` / `muted`), per-channel черновики, **viewport-only read receipts** (сообщения ниже области видимости не помечаются прочитанными при скролле вверх), реакции, закрепление, `/silent`, `/todo`.
- **Зашифрованный клиентский поиск по всей истории:** локальный индекс в `IndexedDB` (`hypercord_e2ee_search_v1`), каждая запись зашифрована `XChaCha20-Poly1305` ключом `HKDF-SHA-256(KEK, "hc_local_idx_v1")`; фильтры по тексту, каналу, автору, диапазону дат и типу вложений; очищается при выходе.
- **Звонки и SFU:** WebRTC P2P Mesh (2–4 участника) и встроенный Go-SFU (`pion/webrtc/v4`, 5–10 участников с пересылкой непрозрачных E2EE RTP-пакетов), **AudioWorklet RNNoise/DSP** шумоподавление (`/rnnoise-worklet.js`), **Push-to-Talk (PTT)** с настраиваемой клавишей и мостом к глобальным хоткеям Windows/Linux.
- **Файлы (Server Transfer v2/v3 + P2P v2):**
  - Клиентское шифрование чанками по 4 MiB (`XChaCha20-Poly1305`), **докачка чанков v3** через `GET /api/files/{upload_id}/status`, живые прогресс-бары загрузки и скачивания в чате и `FilesPanel`.
  - Автоматическое сжатие крупных изображений перед отправкой и сохранение `file_width` / `file_height` внутри E2EE-конверта (нулевой layout shift в `VirtualizedMessageList`).
- **Kanban v2:** комментарии (`/api/kanban/{id}/comments`), чек-листы подзадач, дедлайны с индикацией просрочки, теги и фильтрация, E2EE-вложения на карточках, создание задачи из контекстного меню сообщения и кликабельные deep-links `#kanban:<task_id>`.
- **Тамагочи и мониторинг:** графики Ping RTT (ms), Доступности (%) и Потери пакетов (%) в реальном времени; сравнение версий клиент/сервер (жёлтая каска + уведомление об обновлении → белая после обновления); счётчик неудачных SSH-попыток (с запуска сервера / всего, из read-only auth-лога).

---

## 6. Серверная часть (API, БД и MCP UX v2)

### 6.1. Ключевые таблицы SQLite
- `users`, `devices`, `sessions`, `invites`, `room_keys`, `room_key_epoch_commits`, `room_key_epoch_recipients`, `room_key_recipient_sequence`, `room_key_grant_batches`, `room_key_grant_batch_entries`, `channels`, `messages`, `receipts`, `blobs`, `soundpad`, `whiteboard_elements`
- `kanban_tasks` (с `due_at`, `tags_json`, `checklist_json`, `attachments_json`), `kanban_comments`, `kanban_events`, `poll_votes`
- `push_tokens` (с `installation_id` для дедупликации Firebase Installations)
- `mcp_api_keys` (с `e2ee_pubkey`), `mcp_key_room_keys`, `bots` (с `has_client_e2ee_key`)
- `audit_logs`, `totp_recovery_codes`, `webauthn_credentials`, `server_counters`

### 6.2. Ключевые эндпоинты
- Auth & Security: `POST /api/setup`, `GET /api/auth/prelogin`, `POST /api/auth/challenge`, `POST /api/auth/login`, `POST /api/auth/verify-totp`, `POST /api/auth/login-totp` (поддерживает recovery codes), `POST /api/auth/recovery-codes`, `POST /api/auth/webauthn/register/{begin,finish}`, `POST /api/auth/webauthn/login/{begin,finish}`, `GET/DELETE /api/auth/webauthn/credentials`, `GET/PUT /api/users/me/pqc-key` (PQC status and atomic public-key + encrypted-bundle registration; GET returns the encrypted-bundle SHA-256 and bundle version so clients can reconcile a lost/failed PUT response against the exact committed state).
- Chat, Polls & Files: `GET /api/messages`, `GET/POST /api/messages/{id}/poll-votes`, `POST /api/room/keys` (Ed25519-signed recipient-scoped historical grant batch or signed atomic epoch transition), `GET /api/room/keys` (room-key grants, epoch commit proofs, and historical grant-batch proofs), `GET /api/room/members`, `POST /api/files`, `GET /api/files/{upload_id}/status`, `PUT /api/files/{upload_id}/chunks/{index}`, `POST /api/files/{upload_id}/complete`, `GET/DELETE /api/files/{blob_id}`.
- Kanban: `GET/POST /api/kanban`, `PATCH/DELETE /api/kanban/{id}`, `GET/POST/DELETE /api/kanban/{id}/comments`.
- Admin & Monitoring: `GET /healthz`, `GET /api/status`, `GET /api/metrics`, `GET /api/admin/metrics/prometheus`, `GET /api/admin/audit-logs`, `POST /api/admin/mcp-keys/{id}/room-keys`.
- WebSocket (`WSS /ws`): чат, реакции, опросы (`msg.poll.vote`), P2P-сигналинг (`signal`), SFU (`sfu.join`, `sfu.offer`, `sfu.answer`, `sfu.ice`, `sfu.leave`), whiteboard, shared media, event-driven подписка ботов через `POST /api/mcp/ws-ticket`.

### 6.3. MCP UX v2 (1-токен Zero-Knowledge E2EE)
- **Составной токен `hcmcp2_<key_id>_<auth_secret>.<x25519_seed>`:** содержит auth-секрет и локальный X25519-сид в одном токене. `cmd/mcp` и `cmd/kanban-bot` отрезают `.seed` локально и **никогда** не отправляют приватный сид на сервер; серверный `POST /mcp` при получении `hcmcp2_` по HTTP отвечает `400 Bad Request` (fail-closed + аудит).
- **2-параметровая настройка:** клиенту нужны только `HYPERCORD_URL` и `HYPERCORD_MCP_KEY` (поддерживаются также `--url` / `--key`).
- **Мультиэпоховый кеш:** `cmd/mcp` запрашивает обёрнутые `room_keys_list`, расшифровывает все эпохи локально, автообновляет кеш при ротации и прозрачно переписывает схему инструментов (`text` + `#channel` / `@username`).
- **Протокол:** Streamable HTTP `2025-03-26` (с обратной совместимостью `2024-11-05`), диагностический инструмент `mcp_whoami`, slash-команды ботов (`/task`, `/kanban`, `/remind`, `/help`).

---

## 7. Архитектура HyperCord v2.0 (Модули, Голосовые каналы SFU и UI-интеграция)

### 7.1. Разделение Core и Modules (API v2.0)

**Нормативные границы (этап 0):** [ARCHITECTURE_BOUNDARIES.md](docs/ARCHITECTURE_BOUNDARIES.md). Встроенные функции ниже описывают текущее состояние v2.3.0, а не достигнутую изоляцию: все прикладные модули должны стать отдельными пакетами с едиными контрактами. Существующий API 2.0 сохраняется.

- **Core (неотключаемое ядро):** текстовые каналы, приватные личные сообщения (`dm`, строгий 2-сторонний ACL, недоступный третьим лицам включая администраторов), прямые P2P 1-на-1 звонки, многопользовательские голосовые каналы (Go-SFU), защищённый обмен файлами (Server v2/v3 + P2P DataChannel v2), аутентификация и E2EE-инфраструктура.
- **Встроенные модули** (предустановлены и включены по умолчанию, отключаемы администратором без возможности случайного удаления, защищены серверным `requireModuleEnabled` с ответом `503 Service Unavailable` при отключении):
  - `builtin.whiteboard` (`hybrid`) — совместная доска (`/api/whiteboard`, WS `wb.*`).
  - `builtin.kanban` (`hybrid`) — доска задач (`/api/kanban*`, WS `kanban.updated`).
  - `builtin.mcp` (`hybrid`) — Streamable HTTP MCP (`/mcp`), управление ключами и ботами (`/api/admin/mcp-keys*`, `/api/bots*`, `/api/mcp/ws-ticket`); все 62 инструмента сохраняют совместимость без ручного управления `room_key` / `key_epoch` в штатных сценариях (`cmd/mcp` скрывает низкоуровневые поля шифрования при активном E2EE).
  - `builtin.tamagotchi` (`hybrid`) — интерактивный питомец и монитор сервера.
- **Устанавливаемые сторонние модули (`client` | `server` | `hybrid`):**
  - Единый манифест (`api_version: "2.0"`), SemVer-версионирование, проверка зависимостей (`dependencies`) и запрет удаления/отключения при активных зависимых модулях.
  - Явные гранулярные разрешения (`events:*`, `channels:*`, `messages:*`, `voice:read`, `files:*`, `ui:*`, `storage:module`, `server:kv`, `server:routes`, `server:ws`, `server:webhook`, `mcp:tools`, `telemetry:read`).
  - Изолированное хранилище (`module_kv` с квотой 1 МиБ/модуль и `global` / `user:<id>` областями на сервере; префикс `hc_mod_<id>__` на клиенте), централизованная шина событий (`EventBus` на сервере и клиенте), SSRF-защищённый webhook-клиент (`newSafeHTTPClient`, блокировка приватных/loopback/link-local диапазонов и редиректов).
  - API управления модулями: `GET/POST /api/modules`, `GET/PUT/DELETE /api/modules/{id}`, `PATCH /api/modules/{id}/state`, `PUT /api/modules/{id}/settings`, `GET/PUT/DELETE /api/modules/{id}/kv/{key}`, `POST /api/modules/{id}/actions/{action}`, `POST /api/modules/{id}/events`, `GET /api/modules/events`.
  - Хранение состояния в SQLite: таблицы `modules`, `module_kv`; каналы расширены идемпотентными миграциями (`channels.kind`, `channels.max_participants`, `channels.dm_peer_key`).

### 7.2. Многопользовательские голосовые каналы (Go-SFU) и правило одной активной сессии
- **Голосовые каналы (`kind = "voice"`, по умолчанию создаётся «Гостиная» `voice-general`, лимит 2–10 участников):**
  - Подключение в один клик без вызова и ожидания ответа, свободное переключение между комнатами и выход.
  - Используют встроенный Pion Go-SFU (`server/internal/sfu`) с первого участника (`room_<channel_id>`), поддерживают ренегоциацию клиент→сервер (`sfu.offer` → `sfu.answer`) для включения/выключения камеры, демонстрации экрана и ICE restart, а также проброс RTCP PLI/FIR от подписчиков к публикаторам.
  - Авторитетное серверное состояние присутствия (`GET /api/voice/rooms`, WS `voice.snapshot`, `voice.join`, `voice.leave`, `voice.state`, `voice.speaking`, `voice.room_update`, `voice.evicted`, `voice.key_dist`), мгновенная проверка ACL канала и принудительное выселение (`voice.evicted`) при отзыве прав или удалении канала.
  - Media E2EE v4 поверх SFU: сервер пересылает только непрозрачные зашифрованные RTP-пакеты; при изменении состава комнаты инициируется ротация ключа медиа-сессии через `voice.key_dist` (с ограниченным grace-окном при входе нового участника и немедленным отзывом старого ключа при выходе участника). Media key передаётся только в `hc-seal-v3` с `room_scope=voice:<channel_id>`, epoch и recipient user ID; PQC-enrolled recipients обязаны получать hybrid X25519 + ML-KEM-1024. Elected E2EE leader подписывает Ed25519 transcript, связывающий channel, sender/recipient user+device IDs, epoch, hash sealed envelope и `revoke_old_keys`. Сервер проверяет account key records, подпись, v3 context, hybrid capability, активное членство и leader authority; клиент повторно проверяет sender record/signature/leader и точную привязку к собственному device до unseal. Legacy unsigned voice-key packets отклоняются.
- **Правило одной активной голосовой сессии:**
  - Входящий прямой P2P-звонок во время нахождения в голосовой комнате показывает уведомление и рингтон **без** отключения от комнаты.
  - Принятие входящего P2P-звонка (или совершение исходящего P2P-звонка) чисто завершает текущую голосовую сессию (`voice.leave` + `sfu.leave`), уведомляет пользователя и устанавливает прямое P2P-соединение.
  - Завершение P2P-звонка переводит пользователя в состояние покоя **без** автоматического возврата в прежнюю голосовую комнату.
- **Прямые P2P 1-на-1 звонки:** сохранены полностью без регрессий (прямой `RTCPeerConnection`, coturn fallback, Media E2EE v4, прямой `RTCDataChannel("files")`).

### 7.3. Единый UI на базе HTML-шаблона
- Web-клиент (`web/src/components/template/`) интегрирует оригинальную CSS-архитектуру, встроенные шрифты Geist 1.9.2 WOFF2, 31-символьный SVG-спрайт, режимы раскладки (`team` / `focus` / `tabs`), полупрозрачные Studio `graphite` диалоги, встроенную и перетаскиваемую магнитную PiP-поверхность звонка, панель управления модулями и живую синхронизацию со всеми API/WS/E2EE-подсистемами HyperCord.
