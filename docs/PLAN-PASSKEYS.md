# Passkeys / WebAuthn hardening plan

**Status:** implementation and automated regression coverage prepared; platform end-to-end verification remains open.

## Goal

Provide a single standards-based WebAuthn flow for external FIDO2 security keys (including YubiKey) and platform authenticators (Windows Hello and Android device authentication), without exposing biometric data or weakening the separate E2EE bundle-password boundary.

## Completed in this change

- Align registration and authentication option JSON with WebAuthn's camelCase browser contract (`excludeCredentials`, `allowCredentials`, `rpId`, `rp`, `pubKeyCredParams`).
- Fail closed if credential enumeration fails during registration option creation.
- Require user presence and user verification for both registration and assertion; require attested credential data during registration and reject the registration-only AT flag during assertions.
- Parse `fmt=none` attestation objects on the server; derive SPKI from the authenticator's COSE public key; verify RP ID hash, credential ID, supported COSE algorithm and key structure; persist the initial signature counter.
- Retain a constrained legacy registration request path, but verify the supplied SPKI/algorithm against the authenticator's COSE key before accepting it.
- Keep external authenticators eligible: no `authenticatorAttachment=platform` restriction. Request `userVerification=required`, `residentKey=preferred`, and `attestation=none`.
- Validate browser options before invoking WebAuthn and reject malformed/non-canonical base64url values, wrong RP IDs, missing allow-lists and unsupported algorithms.
- Add AndroidX WebKit + Credential Manager dependencies, enable only `WEB_AUTHENTICATION_SUPPORT_FOR_APP`, and expose a native feature capability to the web client.
- Refresh the Android third-party-notice supplements for the new runtime dependency graph: remove stale locked coordinates and add five Apache-2.0 POM declarations with recorded POM SHA-256 and Gradle-pinned artifact hashes for dependencies without embedded notice files.
- Document Android Digital Asset Links requirements and the still-missing production/staging associations.

## Automated verification completed

- Go: `go test ./internal/auth ./internal/api`; race-enabled auth tests and the WebAuthn API lifecycle test; `go vet ./internal/auth ./internal/api`; server binary build.
- Web: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:license`, `npm run license:collect`.
- Android: dependency-verification-strict debug lint/unit/build and release lint/build with Android SDK 35; exported debug/release runtime notice inventories; `collect_android_notices.py verify` passed for both APKs.
- Repository policy: `python3 -m unittest discover -s scripts/tests -p 'test_*.py'` passed, including Android notice manifest/verification checks.
- The full Go module suite (`go test ./...`) was not completed in this pass; the complete affected `internal/auth` and `internal/api` package suites, focused race tests, vet and server build passed.

## Remaining acceptance work / blockers

1. **Android production association:** deploy a valid `assetlinks.json` on `hc.nexxrt.com` using the SHA-256 fingerprint of the actual installed release signing certificate. The endpoint currently serves HTML with HTTP 200, not JSON. Do not guess or extract the fingerprint from a private keystore without authorization.
2. **Android staging association:** restore/verify DNS for `gazenwagen.nexxrt.com`, then publish and verify its `assetlinks.json` with the same package and correct signing certificate.
3. **Android physical E2E:** on a supported device, install the signed app and test registration/login using fingerprint and device PIN; verify cancellation, unavailable biometrics, screen-lock changes, and TOTP fallback. The Android device tunnel was unavailable during this pass.
4. **Windows desktop E2E:** verify Windows Hello and a physical FIDO2 key in the shipped WebView2 runtime. The Windows host tunnel was unavailable during this pass. Edge/Chrome browser testing is the control case; do not mark the native wrapper verified until the platform test passes.
5. **Physical YubiKey E2E:** verify registration, repeat login, wrong-origin rejection, key removal, and recovery fallback on current Chrome/Edge/Firefox versions. Automated backend tests use synthetic authenticator data and do not replace a physical key test.

## Security invariants

- Server challenges are single-use, purpose-bound, origin-bound and RP-ID-bound.
- `clientDataJSON.crossOrigin=true` is rejected.
- UP and UV are mandatory; registration additionally requires AT.
- The server derives the registered public key from the COSE key in authenticator data; it does not trust a client-selected key.
- The server never receives biometric templates. `attestation=none` avoids device attestation identifiers.
- Passkey login authenticates the account but does not unlock the E2EE bundle without the separate encryption password.
- Unsupported clients/domains must fail closed to the existing TOTP/recovery flow; no downgrade to weaker WebAuthn verification is allowed.
