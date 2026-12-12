# Passkeys / WebAuthn hardening plan

**Status:** implementation and automated regression coverage prepared; platform end-to-end verification remains open.

## Goal

Provide a single standards-based WebAuthn flow for external FIDO2 security keys (including YubiKey) and platform authenticators (Windows Hello and Android device authentication), without exposing biometric data or weakening the separate E2EE bundle-password boundary.

## Completed in this change

- Align registration and authentication option JSON with WebAuthn's camelCase browser contract (`excludeCredentials`, `allowCredentials`, `rpId`, `rp`, `pubKeyCredParams`).
- Fail closed if credential enumeration fails during registration option creation.
- Require user presence and user verification for both registration and assertion; require attested credential data during registration and reject the registration-only AT flag during assertions.
- Parse `fmt=none` attestation objects on the server; require a non-nil empty CBOR map for `attStmt` (reject `null` and `undefined`). Derive SPKI from the authenticator's COSE public key; verify RP ID hash, credential ID, supported COSE algorithm and key structure; persist the initial signature counter.
- Accept `packed` self-attestation only when its `alg` matches the COSE credential key and its signature verifies over `authenticatorData || SHA-256(clientDataJSON)` using that key (ES256 or Ed25519). Reject `x5c` device certificate chains and all other attestation formats.
- Resolve existing passkey records by decoded credential-ID bytes so valid legacy non-canonical/padded IDs continue to authenticate; reject ambiguous aliases and block re-enrollment of the same raw credential ID under a different encoding.
- Require a device-bound account-key step-up for registration. The Ed25519 signature covers the one-time challenge, user/device IDs, credential ID hash, client-data hash and exact registration-payload hash; a stolen bearer token alone cannot enroll a persistent credential, and request substitution after signing is rejected.
- Retain a constrained legacy registration request path, but verify the supplied SPKI/algorithm against the authenticator's COSE key before accepting it.
- Keep external authenticators eligible: no `authenticatorAttachment=platform` restriction. Request `userVerification=required`, `residentKey=preferred`, and `attestation=none`.
- Validate browser options before invoking WebAuthn: challenges, user IDs and other protocol fields remain canonical base64url; credential descriptors additionally normalize the raw base64url and padded standard-base64 encodings accepted by older servers. Deduplicate by decoded credential bytes, reject ambiguous aliases, wrong RP IDs, missing allow-lists and unsupported algorithms. Accept both legacy snake_case and current camelCase response fields during rolling deploys, preserve dual response fields for cached clients, and do not impose the old arbitrary 128-credential limit. Registration is fail-closed against old servers that do not advertise the account-key proof requirement.
- Add AndroidX WebKit + Credential Manager dependencies, enable only `WEB_AUTHENTICATION_SUPPORT_FOR_APP`, and expose a native capability that fails closed until the trusted origin's Digital Asset Links statement matches the installed package and every current signing certificate. The preflight disables HTTP caches and refuses redirects, non-JSON responses and oversized statements.
- Refresh the Android third-party-notice supplements for the new runtime dependency graph: remove stale locked coordinates and add five Apache-2.0 POM declarations with recorded POM SHA-256 and Gradle-pinned artifact hashes for dependencies without embedded notice files.
- Document Android Digital Asset Links requirements and the still-missing production/staging associations.

## Automated verification completed

- Go: focused auth/API tests and race-enabled WebAuthn auth/API tests passed, including stolen-bearer, cross-account proof, null attestation, legacy credential-ID login and duplicate-alias registration regressions. `FuzzParseWebAuthnAttestationObject` ran for 15 seconds (2,951,756 executions; no failures). `go vet ./...` and server build passed. Local `staticcheck`/`golangci-lint` binaries are not installed; deprecated P-256 APIs and unchecked test length narrowing flagged by review were replaced/guarded.
- Web: `npm run typecheck`; `npm test` (83 Vitest files / 611 tests and 57 Node security tests); `npm run build`; `npm audit --audit-level=high` (0 vulnerabilities); `npm run test:license` (8 tests); `npm run license:collect` (1 browser package, 0 missing metadata/notices). The inventory plugin now traverses webpack multi-compiler child stats; Next 16 had emitted an empty local inventory until this was corrected. Firefox client-flow E2E passed, including a synthetic WebAuthn credential flow that checks the exact account-proof inputs/request body and proves old-server registration fails before invoking the authenticator.
- Android: dependency-verification-strict `lintDebug`, `testDebugUnitTest`, `assembleDebug`, `lintRelease`, and `assembleRelease` passed; debug/release runtime notice inventories were collected and `collect_android_notices.py verify` passed for both APKs. The local release output is unsigned because no release signing credentials are present; it is not evidence of a signed production artifact.
- Repository policy: `python3 -m unittest discover -s scripts/tests -p 'test_*.py'` passed, including Android notice manifest/verification checks.
- Go: the full non-race `go test -count=1 ./...` run passed in 20/21 packages. The sole failure is in the unchanged baseline `server/tools/collect-notices` integration test: its read-only nested module-cache fixture prevents `t.TempDir` cleanup (`unlinkat .../nested/NOTICE: permission denied`). CI's Go race gate intentionally covers `./cmd/... ./internal/... ./pkg/...` and excludes `tools`; all those packages were `ok` in the full run. The later passkey changes were rechecked with focused normal/race tests, the attestation fuzzer, `go vet ./...`, and server build.
- GitHub Actions on PR base SHA `445426d1`: the main CI run passed. The separate Security workflow's Android/Java CodeQL build hit Maven Central HTTP 429 while resolving dependencies; its failure was external rate limiting, not a compiler or analyzer finding. Re-run the Security workflow after updating the PR branch.

## Remaining acceptance work / blockers

1. **Android production association:** deploy a valid `assetlinks.json` on `hc.nexxrt.com` using the SHA-256 fingerprint of the actual installed release signing certificate. The endpoint currently serves HTML with HTTP 200, not JSON, and the local release APK is unsigned. No production fingerprint was available in the repository or release assets; do not guess one or use the upload/debug key. Native Android Passkeys remain disabled until this is deployed and verified.
2. **Android staging association:** restore/verify DNS for `gazenwagen.nexxrt.com`, then publish and verify its `assetlinks.json` with the same package and correct signing certificate.
3. **Android physical E2E:** on a supported device, install the signed app and test registration/login using fingerprint and device PIN; verify cancellation, unavailable biometrics, screen-lock changes, and TOTP fallback. The Android device tunnel was unavailable during this pass.
4. **Windows desktop E2E:** verify Windows Hello and a physical FIDO2 key in the shipped WebView2 runtime. The Windows host tunnel was unavailable during this pass. Edge/Chrome browser testing is the control case; do not mark the native wrapper verified until the platform test passes.
5. **Physical YubiKey E2E:** verify registration, repeat login, wrong-origin rejection, key removal, and recovery fallback on current Chrome/Edge/Firefox versions. Automated backend tests use synthetic authenticator data and do not replace a physical key test.
6. **Security workflow:** rerun the CodeQL Android/Java job on the updated PR SHA to distinguish the recorded Maven Central 429 from a reproducible build issue.

## Security invariants

- Server challenges are single-use, purpose-bound, origin-bound, RP-ID-bound and device-bound for registration.
- Passkey registration requires the existing account auth key and signs the exact credential ID, client data and attestation payload; a bearer token alone cannot authorize enrollment.
- `clientDataJSON.crossOrigin=true` is rejected.
- UP and UV are mandatory; registration additionally requires AT.
- The server derives the registered public key from the COSE key in authenticator data; it does not trust a client-selected key. Packed self-attestation is verified with that same key; device certificate chains are not trusted.
- The server never receives biometric templates. `attestation=none` avoids device attestation identifiers.
- Passkey login authenticates the account but does not unlock the E2EE bundle without the separate encryption password.
- Unsupported clients/domains must fail closed to the existing TOTP/recovery flow; no downgrade to weaker WebAuthn verification is allowed.
