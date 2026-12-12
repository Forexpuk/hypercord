![HyperCord](hypercord_banner.png)

HyperCord is a private, self-hosted, invite-only **end-to-end encrypted (E2EE)** messenger for a trusted crew of 2–10+. Built on an evolving **v2.0 Core + Modules architecture**, it combines text channels & private 2-party DMs, Discord-style multi-user Go-SFU voice channels alongside direct 1-on-1 P2P calls, screen sharing, resumable encrypted file transfers, and toggleable built-in/third-party modules (Kanban v2, Whiteboard, Zero-Knowledge MCP, Tamagotchi) in one self-hosted stack.

## Table of Contents

- [One-Line Installation (Server & Client)](#one-line-installation-server--client)
- [Project Layout](#project-layout)
- [Features](#features)
- [Local Development](#local-development)
- [Production Deployment](#production-deployment)
- [Testing](#testing)
- [Documentation](#documentation)

---

## One-Line Installation (Server & Client)

> All installers enforce HTTPS (`TLS 1.2+`) and verify release binaries against `SHA256SUMS` before installing.

### Server (Ubuntu/Linux VPS with Docker Compose + Caddy + coturn)

```bash
curl -fsSL https://raw.githubusercontent.com/nexxrt/safkjkgfasgfkdjalkaffa/main/scripts/install-server.sh | sudo HYPERCORD_DOMAIN=hc.example.com bash
```

Optional environment variables: `HYPERCORD_DIR=/opt/hypercord`, `HYPERCORD_VERSION=vX.Y.Z`, `HYPERCORD_IMAGE_DIGEST=sha256:...`. Existing `.env` secrets and volumes are preserved.

### Client — Linux Desktop (Rust / Tauri v2) & optional `hypercord-mcp` CLI

```bash
# Desktop client only:
curl -fsSL https://raw.githubusercontent.com/nexxrt/safkjkgfasgfkdjalkaffa/main/scripts/install-client.sh | bash

# Desktop client + hypercord-mcp CLI:
curl -fsSL https://raw.githubusercontent.com/nexxrt/safkjkgfasgfkdjalkaffa/main/scripts/install-client.sh | bash -s -- --mcp
```

### Client — Windows Desktop (.NET 10 / WebView2) & optional `hypercord-mcp.exe`

```powershell
# Desktop client only:
irm https://raw.githubusercontent.com/nexxrt/safkjkgfasgfkdjalkaffa/main/scripts/install-client.ps1 | iex

# Desktop client + hypercord-mcp.exe CLI:
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/nexxrt/safkjkgfasgfkdjalkaffa/main/scripts/install-client.ps1))) -Mcp
```

---

## Project Layout

| Path | Description |
|:---|:---|
| `server/` | Go `1.26.12` backend (`coder/websocket`, `modernc.org/sqlite`, embedded `pion/webrtc` Go-SFU, PQC `crypto/mlkem`, Zero-Knowledge MCP, `cmd/mcp`, `cmd/kanban-bot`). |
| `web/` | Next.js web & PWA client (`web/out` static export, `manifest.webmanifest`, static-only `sw.js`, AudioWorklet RNNoise, Media E2EE worker). |
| `windows/` | Native Windows desktop client (.NET 10, WinForms, WebView2, DPAPI KEK vault, server switcher, tray unread badge, global hotkeys). |
| `linux/` | Native Linux desktop client (**Rust / Tauri v2 / WebKitGTK**, strict `url_policy`, system tray, global shortcuts, server switcher). |
| `android/` | Kotlin Android client (WebView, FCM + Firebase Installation ID, Foreground Call Service + Full-Screen Intent, Keystore AES-256-GCM vault, Share Sheet). |
| `deploy/` | Production Docker Compose, Caddyfile (TLS 1.3 + `X25519MLKEM768` + strict CSP), coturn config, and rollback-safe SSH deploy tooling. |
| `scripts/` | One-line server/client installers, version consistency checker (`version.py`), OCI multi-arch verifier, and CI/CD security gates. |

---

## Features

### Security, Post-Quantum Crypto & Authentication
- **Context-bound room-key envelopes (`hc-seal-v3`):** canonical AEAD AAD binds room scope, epoch, recipient type and recipient ID. Registered PQC users use hybrid `X25519 + ML-KEM-1024` (NIST FIPS 203); non-PQC users and MCP credentials use classical X25519 v3 until MCP ML-KEM provisioning is implemented. Legacy v1/v2 envelopes remain decryptable. New Web accounts use bundle v2 with a client-derived Argon2id KEK; legacy v1 accounts migrate on their first successful Web TOTP/Passkey login and have their server-held `sync_key` cleared. Accounts not yet migrated remain server-decryptable. This protects v2 bundle storage from database-only compromise, not from a malicious same-origin deployment that can replace the served JavaScript. Losing the encryption password is unrecoverable. Web sessions are memory-only and require TOTP/Passkey re-authentication plus the encryption password after a full page reload. See `SPEC.md` §4.2–4.3.
- **Signed room-key epoch transitions and recipient keys:** new rotations require an Ed25519 signature from the administrator's client key. Human account X25519/ML-KEM keys are also covered by self-signed account records and per-browser TOFU pins before client-side key distribution. New standalone historical grants also require recipient-scoped administrator signatures and client-verifiable proofs. Pre-existing unbatched grants remain a legacy compatibility exception. First-contact key transparency, authenticated role changes, and authenticated MCP recipient-key provisioning remain separate hardening items. E2EE bot identity keys require an owner-signed record backed by the owner's verified human account record; bot identity-key replacement after attestation is rejected.
- **CNSA 2.0-aligned message crypto profile (`hc-msg-v3`):** `AES-256-GCM` / `HKDF-SHA-384` alongside backwards-compatible `XChaCha20-Poly1305` (message v1/v2). The server reports Go FIPS mode (`GODEBUG=fips140=on`) and strict enforcement status. Strict `GODEBUG=fips140=only` is currently incompatible with HyperCord's X25519, arbitrary-IV GCM, and legacy ChaCha20-Poly1305 operations. These are Go Cryptographic Module runtime flags, not product-level FIPS 140-3 validation; browser crypto is outside that module.
- **Auth & MFA:** Invite-only signup, Ed25519 challenge-response, RFC 6238 TOTP, single-use TOTP recovery codes, **WebAuthn / Passkeys** (ES256/Ed25519; YubiKey/FIDO2 security keys and platform authenticators such as Windows Hello in supported browsers or Android device authentication). Passkey enrollment requires a fresh device-bound signature from the unlocked account key; a bearer token alone cannot add a persistent authenticator. Native Android WebView requires a valid Digital Asset Links association and stays disabled until it is verified; Windows WebView2 still needs platform E2E verification. Passkeys do not replace the separate E2EE bundle password; see `docs/ANDROID-PASSKEYS.md` and `docs/PLAN-PASSKEYS.md`.
- **Transport Hardening:** Caddy TLS 1.3 with PQC key exchange (`X25519MLKEM768`), strict CSP, HSTS, and `Permissions-Policy`.

### Chat, Encrypted Search, Files & Kanban v2
- **Chat:** Viewport-accurate read receipts, `@username`/`@all` mentions with per-channel notify modes (`all` / `mentions` / `muted`), per-channel persistent drafts, **E2EE Polls** (`/poll`), **E2EE Threads**, `/todo`, `/silent`, reactions, pins, and zero-layout-shift image attachments.
- **Encrypted Full-History Search:** Local `IndexedDB` search index encrypted with `XChaCha20-Poly1305` derived from your KEK (`HKDF-SHA-256`), filtering by query, channel, author, date range, and attachment type.
- **Resumable File Transfer v3:** 4 MiB independently authenticated chunks, chunk-level resume (`GET /api/files/{upload_id}/status`), live upload/download progress bars, client-side photo compression, and P2P DataChannel v2.
- **Kanban v2:** Comments, subtask checklists, due dates & overdue badges, tags + filters, E2EE file attachments, create-task-from-message action, and clickable `#kanban:<task_id>` deep links.
- **Tamagotchi Server Monitor:** Live Ping RTT, Availability %, and Packet Loss % sparklines; version hard-hat update notifier (yellow → white after update); read-only SSH failed-attempt counter (since boot / total); admin Prometheus `/api/admin/metrics/prometheus`.

### Modular Architecture v2.0 (Core + Built-in & Installable Modules)

The Stage 0 architecture boundary rules defined in [`scripts/architecture/boundaries.json`](scripts/architecture/boundaries.json) and enforced by [`scripts/architecture/check-boundaries.mjs`](scripts/architecture/check-boundaries.mjs) track component ownership and prevent new cross-boundary imports while built-in module extraction and runtime isolation remain pending.

- **Core:** Text channels, strict 2-party private DMs (`POST /api/channels/dm`), direct 1-on-1 P2P calls, multi-user Go-SFU voice channels, and E2EE file exchange (Server v2/v3 + P2P DataChannel v2).
- **Built-in Modules (toggleable, protected from deletion):** `builtin.whiteboard`, `builtin.kanban`, `builtin.mcp`, and `builtin.tamagotchi`. Disabling a built-in module fail-closes its backend endpoints (`503`) and hides its client surface cleanly.
- **Installable Third-Party Modules (`client` / `server` / `hybrid`):** Versioned manifests (`api_version: "2.0"`), SemVer dependency validation, explicit permission allowlists, isolated server KV (`module_kv`) & client storage, centralized EventBus, and synchronized lifecycle via `/api/modules*` and the in-app **Модули и плагины** dialog.

### Calls, Multi-User Voice Channels & Embedded Go-SFU
- **Discord-Style Voice Channels:** One-click join/switch/leave voice rooms directly under text channels (`Гостиная` seeded by default, 2–10 participants) powered by the embedded Pion Go-SFU (`pion/webrtc/v4`) from participant #1, with live WS presence, speaking indicators, server ACL eviction, client→server `sfu.offer` renegotiation (mid-call cam/screen share), RTCP PLI forwarding, opaque RTP forwarding preserving Media E2EE v4, and dynamic E2EE media key rotation on membership change.
- **Direct 1-on-1 P2P Calls + Single Active Voice Session Rule:** Direct P2P calls (`RTCPeerConnection` + coturn fallback + `RTCDataChannel("files")`) are preserved intact. An incoming P2P call rings without leaving your voice room; accepting it (or placing an outgoing P2P call) cleanly disconnects from the voice room and connects P2P without auto-rejoining on hangup.
- **Audio & Controls:** AudioWorklet spectral/RNNoise noise suppression (`/rnnoise-worklet.js`), configurable Push-to-Talk (PTT) with native desktop global hotkeys, and WebRTC Encoded Transform Media E2EE v4 with live room-key re-keying.

### Zero-Knowledge MCP UX v2 & Event-Driven Bots
- **1-Token E2EE Setup (`hcmcp2_...`):** Only `HYPERCORD_URL` and `HYPERCORD_MCP_KEY` are required; `cmd/mcp` splits the local X25519 seed locally and the server fail-closes (`400`) if a composite key ever leaks over HTTP.
- **Streamable HTTP (`2025-03-26`):** `mcp_whoami`, `#channel` & `@username` resolution, 1-click key/bot setup & connection test in Settings, event-driven WebSocket `kanban-bot`, and slash commands (`/task`, `/kanban`, `/remind`, `/help`).

---

## Local Development

```powershell
# 1. Copy environment config
Copy-Item .env.example .env

# 2. Build static web client
cd web
npm ci
npm run build

# 3. Run Go server (serves web/out on http://localhost:8080)
cd ..\server
go run ./cmd/server
```

### Native Clients

```powershell
# Windows (.NET 10)
dotnet restore windows/HyperCord.csproj -r win-x64 --locked-mode
dotnet publish windows/HyperCord.csproj -c Release -r win-x64 --self-contained true --no-restore -p:PublishSingleFile=true

# Linux (Rust / Tauri v2, on Linux host with libwebkit2gtk-4.1-dev)
cd linux
cargo test --locked
cargo build --release --features tauri-gui --locked

# Android (Kotlin)
cd android
./gradlew --dependency-verification=strict :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --no-daemon
```

---

## Production Deployment

See [`deploy/README.md`](deploy/README.md) for the immutable GHCR rollout architecture, firewall ports (`80/tcp`, `443/tcp`, `3478/tcp+udp`, `5349/tcp`, `49160–49200/udp`), restricted SSH deployment, and backup/rollback recovery.

---

## Testing

```bash
# Go backend (formatting, vet, race tests, E2E)
cd server && gofmt -l . && go vet ./... && go test -race -timeout=15m ./...

# Web client (typecheck, Vitest + Media E2EE Node security tests, production build)
cd web && npm ci && npm audit --audit-level=high && npm run typecheck && npm test && npm run build

# Rust Linux desktop client
cd linux && cargo test --locked

# Windows desktop client
dotnet restore windows/HyperCord.Tests/HyperCord.Tests.csproj --locked-mode
dotnet test windows/HyperCord.Tests/HyperCord.Tests.csproj --configuration Release --no-restore

# Android client
cd android && ./gradlew --dependency-verification=strict :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --no-daemon

# Repository & CI/CD invariants
python3 scripts/version.py check
python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v
```

---

## Documentation

| Document | Contents |
|:---|:---|
| [`SPEC.md`](SPEC.md) | Technical architecture, E2EE/PQC/CNSA cryptography, SFU, MCP v2, and API specification. |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) / [`.github/workflows/security.yml`](.github/workflows/security.yml) / [`.github/workflows/release.yml`](.github/workflows/release.yml) | Deduplicated CI/CD pipelines, security gates, Linux/Windows/Android/MCP releases, and verification checks. |
| [`deploy/README.md`](deploy/README.md) | Production Docker Compose, Caddy PQC TLS, coturn, SSH monitoring, and rollback deployment. |
| [`SECURITY.md`](SECURITY.md) | Vulnerability reporting and security boundaries. |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history and engineering notes. |


## License

**Current copyright status.** All rights reserved in first-party HyperCord material by the respective copyright holders, except to the extent rights are available under applicable law, existing valid licences or other authorisations from the relevant rights holders, or the GitHub Terms of Service. While the proposed public licences remain ineffective, public access does not itself grant permission to copy, modify, redistribute, relicense, or commercially exploit protected first-party material outside those permissions. Third-party material remains governed by its own terms. This notice does not claim ownership of material belonging to others, revoke existing rights, or alter the proposed HCL or MIT terms.

The proposed licensing model is documented in the draft [HyperCord Community License](LICENSE). HyperCord supports joint commercial development and independent commercial products on equal terms for both Founders. Under the executed Founders Agreement, distributable profits from all official joint commercial activity would be allocated 50% to Forexpuk and 50% to nexxrt; each retains their own independent business proceeds.

The proposal covers first-party software and accompanying project documentation in the paths listed by HCL, including `docs/` and the explicitly listed root-level project documents. The plugin developer guide, SDK, fixtures, and starter templates in `plugins/README.md`, `plugins/sdk/`, and `plugins/templates/` are proposed to be licensed separately under MIT in [plugins/LICENSE](plugins/LICENSE). Once approved, developers will be able to reuse the SDK and templates in paid or closed-source independent plugins without royalties or revenue sharing. HCL prohibits standalone resale of HyperCord or a fork and third-party commercial hosted application services (including SaaS and paid managed HyperCord), unless separately authorised in writing under Section 3, to the maximum extent permitted by applicable law. Free self-hosting and non-commercial hosted services, internal corporate use, ordinary infrastructure rental, and paid support for customer-controlled deployments remain permitted. Hosted services must also provide visible HyperCord attribution.

The proposed [Founders Agreement](FOUNDERS_AGREEMENT.md) gives nexxrt and Forexpuk equal separate rights to develop and commercialise independently identified products from expressly admitted common material without further consent, royalties, or mandatory sharing of independent work. The agreement permits qualifying independent product business transfers without a second-Founder veto and unilateral withdrawal with vested rights preserved and the reciprocal common-material pool frozen. The initial rights schedule may expressly admit cleared material from either repository without upstream integration; independently owned changes are not automatically included. Subsequent new feature work in Forexpuk/hypercord remains with its respective rights holders and outside the common pool until agreed integration into the official production upstream with the required express advance grants; a later evidence record does not delay a valid grant; a development-fork merge does not create special founder permissions. Separate reciprocal grants may become effective independently of public HCL/MIT approval and Governance adoption, upon valid execution and rights clearance. The public HCL restrictions remain in force for other recipients once adopted. [Governance](GOVERNANCE.md) distinguishes official-project decisions from independent products and preserves existing repository administration. Official HyperCord branding is shared for official use under the proposed agreement; each Founder may create a distinct independent brand without further consent. See the [upstream admission evidence procedure](docs/UPSTREAM_ADMISSION.md) for recording agreed code transfers.

**Neither draft licence is currently effective.** The HCL and MIT notices require written approval from both equal project co-authors, nexxrt and Forexpuk, and permission from any additional rights holders whose material is included. Do not treat either draft as an effective licence until those approvals are recorded and the relevant material is released under it. HCL additionally requires a verified public-licence rights record for the exact cleared scope under Section 14. Public licence adoption does not require signing the separate Founders Agreement or adopting Governance, and does not activate their proposed permissions. See [AUTHORS.md](AUTHORS.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [NOTICE.md](NOTICE.md).

If adopted, HCL will be a source-available licence, not an OSI-approved Open Source licence. Third-party components retain their own licences and notices.
