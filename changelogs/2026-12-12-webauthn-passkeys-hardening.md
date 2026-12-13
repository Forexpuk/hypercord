# 2026-12-12 — WebAuthn passkeys hardening across web and Android

## Reason

The original Passkey flow needed stricter server-side ceremony validation, a real step-up boundary for enrollment, browser/server version-skew handling, and an Android WebView association check that does not advertise native support before Digital Asset Links is valid.

## Changes

- Require an Ed25519 account-key step-up for passkey registration, bound to the exact user, device and bearer session hash, one-time challenge, credential ID, client data and registration payload. A stolen bearer token alone cannot add a persistent authenticator; changing the credential, session or attestation payload after signing invalidates the proof.
- Isolate registration challenge rate limits from login challenge budgets, so enrollment traffic cannot lock out users sharing an IP/NAT with the registration client. The authenticated registration route and auth-manager tests verify the separation at per-IP and global scopes; registration is not coupled to the password-login failure limiter.
- Require `registration_proof_version: 2` in the registration-begin request and return HTTP 426 to stale clients before challenge issuance. This prevents already-open legacy tabs from creating an authenticator credential that the new server will reject at finish. New clients still check the response proof capability when talking to older servers.
- Preserve a pending registration challenge when an unauthenticated login endpoint is given that challenge with the wrong purpose. Expired challenges are still evicted, and the correct ceremony endpoint still consumes a matching challenge atomically exactly once.
- Extend the license inventory collector to recursively visit nested Webpack compilation children, in addition to MultiStats and child Stats objects, so packages present only in `compilation.children` are included.
- Validate `fmt=none` with a non-nil empty CBOR map; reject CBOR `null` and `undefined`. Support `packed` self-attestation only when the ES256/Ed25519 signature verifies with the credential COSE key; reject `x5c` device certificate chains and unsupported formats.
- Preserve login compatibility across rolling deploys by accepting legacy snake_case option fields and returning both old and current option fields. New clients refuse registration against an old server without the account-key proof requirement; old clients cannot bypass the new server-side requirement.
- Remove the arbitrary 128-credential client cap and cover accounts with 129 descriptors.
- Preserve valid passkeys created by older servers when credential IDs use non-canonical base64url trailing bits or padded standard base64. Resolve login and duplicate checks by decoded bytes; reject ambiguous aliases rather than selecting one record. The web client deduplicates aliases and skips unusable legacy ID rows while retaining other valid descriptors; it refuses login when no usable allow-list entry remains.
- Keep `residentKey=discouraged` to preserve the existing non-discoverable flow and avoid authenticators replacing an existing discoverable credential before the server commits a new registration.
- Fix the production web-license inventory plugin to collect full Webpack client `compilation.modules` sets and recurse through MultiStats `stats` and nested compilation `children`, instead of relying on the display-limited `stats.toJson()` module list. The previous collector saw only a small subset and failed closed; the latest corrected Next.js 16 build inventories 574 module identifiers and resolves 13 browser packages. Regression tests exercise both child-stat shapes.
- Enable Android app-scoped WebAuthn through AndroidX WebKit and Credential Manager only after a live Digital Asset Links preflight. The preflight disables HTTP caching, refuses redirects, validates JSON and requires all current installed signing certificates to be associated across all matching DAL statements. Async preflight results are bound to the exact page-load generation so stale reload completions cannot disable a newer successful result.
- Refresh Android dependency locks, Gradle verification metadata, runtime notice supplements, platform documentation and the authentication specification. Upgrade the JVM-test-only `org.json:json` dependency to fixed version `20260719` for GHSA-ghc9-756g-vrcv / CVE-2026-59171; it is not included in the APK runtime classpath.

## Security impact

- Enrollment now requires proof of possession of the existing account authentication key held in the locally unlocked E2EE bundle, in addition to the bearer session and authenticator ceremony. The server never receives the private key or biometric material.
- `fmt=none` remains privacy-preserving; packed self-attestation proves possession of the credential key but does not establish hardware provenance. Device attestation chains are intentionally not trusted or stored.
- Android native Passkeys fail closed when the RP origin is not associated with the installed app signing certificate. Production and staging associations are not deployed yet, so native Android Passkeys remain unavailable on those origins until the external deployment steps are completed.

## Verification

- Go: before the final client-negotiation guard, full `./internal/auth` and `./internal/api` package tests passed; the final worktree passed full `./internal/auth`, all V16 API integration tests, focused race-enabled WebAuthn API/auth tests, `go vet ./...` and server build. The prior 15-second attestation fuzz run completed 4,550,850 executions with no failures. A fresh full `./internal/api` package rerun returned an internal error from the remote execution tool; the pushed CI run is the package-wide acceptance gate.
- Web: typecheck; 83 Vitest files / 611 tests; 57 Node security tests; production build; `npm audit --audit-level=high` (0 vulnerabilities); license tests (8) and collection (13 browser packages, 0 missing metadata/notices; 574 module identifiers). Firefox client-flow E2E passed with a synthetic authenticator, validating explicit proof-version negotiation, exact proof inputs, fail-closed behavior against an old server, and HTTP 426 handling before invoking the authenticator (not a physical authenticator test).
- Android: dependency-verification-strict debug lint, JVM tests and build; release lint/build; debug/release license notice collection and APK verification. The local release APK is unsigned because no release signing credentials are present.
- Repository: 162 Python tests passed, including Android dependency/notice verification and release policy checks.

## Remaining acceptance work

- Publish and verify production and staging `assetlinks.json` using the actual installed release signing certificate. `hc.nexxrt.com` previously served HTML at the association path. `stage.hc.nexxrt.com` resolves through the system resolver, but the configured proxy currently fails its HTTPS TLS handshake, so its association response remains unverified.
- Re-run the separate Security workflow on the updated PR SHA: its previous Android/Java CodeQL build failed while Maven Central returned HTTP 429 during dependency resolution; the main CI run passed.
- Perform physical Android Credential Manager, Windows WebView2/Windows Hello and physical YubiKey E2E tests. The Android tunnel-client is currently disconnected; automated API/parser tests do not replace these platform tests.
- The E2EE bundle encryption password remains required after Passkey authentication to unlock local private keys.
