# 2026-12-12 — WebAuthn passkeys hardening across web and Android

## Reason

The original Passkey flow needed stricter server-side ceremony validation, a real step-up boundary for enrollment, browser/server version-skew handling, and an Android WebView association check that does not advertise native support before Digital Asset Links is valid.

## Changes

- Require an Ed25519 account-key step-up for passkey registration, bound to the exact user, device session, one-time challenge, credential ID, client data and registration payload. A stolen bearer token alone cannot add a persistent authenticator; changing the credential or attestation payload after signing invalidates the proof.
- Validate `fmt=none` with a non-nil empty CBOR map; reject CBOR `null` and `undefined`. Support `packed` self-attestation only when the ES256/Ed25519 signature verifies with the credential COSE key; reject `x5c` device certificate chains and unsupported formats.
- Preserve login compatibility across rolling deploys by accepting legacy snake_case option fields and returning both old and current option fields. New clients refuse registration against an old server without the account-key proof requirement; old clients cannot bypass the new server-side requirement.
- Remove the arbitrary 128-credential client cap and cover accounts with 129 descriptors.
- Preserve valid passkeys created by older servers when credential IDs use non-canonical base64url trailing bits or padded standard base64. Resolve login and duplicate checks by decoded bytes; reject ambiguous aliases rather than selecting one record.
- Fix the production web-license inventory plugin to traverse webpack multi-compiler child stats, preventing Next.js 16 builds from emitting an empty browser-module inventory.
- Enable Android app-scoped WebAuthn through AndroidX WebKit and Credential Manager only after a live Digital Asset Links preflight. The preflight disables HTTP caching, refuses redirects, validates JSON and requires all current installed signing certificates to be associated.
- Refresh Android dependency locks, Gradle verification metadata, runtime notice supplements, platform documentation and the authentication specification.

## Security impact

- Enrollment now requires proof of possession of the existing account authentication key held in the locally unlocked E2EE bundle, in addition to the bearer session and authenticator ceremony. The server never receives the private key or biometric material.
- `fmt=none` remains privacy-preserving; packed self-attestation proves possession of the credential key but does not establish hardware provenance. Device attestation chains are intentionally not trusted or stored.
- Android native Passkeys fail closed when the RP origin is not associated with the installed app signing certificate. Production and staging associations are not deployed yet, so native Android Passkeys remain unavailable on those origins until the external deployment steps are completed.

## Verification

- Go: `go test -count=1 ./...` passed in 20/21 packages; the sole failure is the unchanged baseline `server/tools/collect-notices` integration test's read-only nested fixture cleanup (`unlinkat .../nested/NOTICE: permission denied`). All packages in CI's `./cmd/... ./internal/... ./pkg/...` race gate were `ok`; focused race-enabled WebAuthn auth/API tests, 15-second attestation fuzzing (2,951,756 executions), `go vet ./...` and server build passed.
- Web: typecheck; 83 Vitest files / 611 tests; 57 Node security tests; production build; `npm audit --audit-level=high` (0 vulnerabilities); license tests (8) and collection (1 browser package, 0 missing metadata/notices). Firefox client-flow E2E passed with a synthetic authenticator, validating exact proof inputs and fail-closed behavior against an old server (not a physical authenticator test).
- Android: dependency-verification-strict debug lint, JVM tests and build; release lint/build; debug/release license notice collection and APK verification. The local release APK is unsigned because no release signing credentials are present.
- Repository: 162 Python tests passed, including Android dependency/notice verification and release policy checks.

## Remaining acceptance work

- Publish and verify production and staging `assetlinks.json` using the actual installed release signing certificate. `hc.nexxrt.com` currently serves HTML at the association path; `gazenwagen.nexxrt.com` did not resolve during verification.
- Re-run the separate Security workflow on the updated PR SHA: its previous Android/Java CodeQL build failed while Maven Central returned HTTP 429 during dependency resolution; the main CI run passed.
- Perform physical Android Credential Manager, Windows WebView2/Windows Hello and physical YubiKey E2E tests. The Android tunnel-client is currently disconnected; automated API/parser tests do not replace these platform tests.
- The E2EE bundle encryption password remains required after Passkey authentication to unlock local private keys.
