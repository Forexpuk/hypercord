# Infrastructure upstream reconciliation — 2026-12-12

## Reason

The one-VPS infrastructure feature and upstream licensing/notice packaging changes overlap in CI and release workflow definitions. Preserve both the required notice distribution and the separately approved production/publication flow.

## Changes

- Retain upstream licensing CI and source-provenance inventory checks alongside the DEV/STAGE/PROD integration checks.
- Preserve run-attempt-qualified artifacts, including the Windows notice archive; bind Windows and Go notices into the exact approved release manifest and checksums. The Windows rolling alias retains its notice archive and checksum.
- Keep candidate builds separate from publication; no direct tag promotion or release publishing is reintroduced into the build workflow.
- Preserve the previously uncommitted backup preflight changes and regression tests in the integration checkout.
- Record the owner's decision to evaluate the existing VPS before resizing and the refreshed DNS/secret presence metadata.

## Verification

- 105 nonproduction tests, 32 licensing tests, 21 release automation tests, 8 Terraform Python tests and notice collector tests passed.
- `actionlint` on CI, release and publication workflows passed.
- Missing or altered notice payloads are rejected; the synthetic publication API fixture verifies all required Windows rolling assets.
- Hosted exact-head CI/Security and independent review are pending. Earlier local Docker E2E runs are not exact merged-head product acceptance. No live deployment, secret changes or publication were performed.
