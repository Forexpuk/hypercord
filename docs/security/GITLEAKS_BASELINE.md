# Gitleaks historical baseline review

The full-history Gitleaks scan remains enabled. This file records only exact fingerprints for findings individually reviewed as public protocol identifiers or synthetic test fixtures. It does not suppress any rule, path, branch or commit range. The current-tree scan must still pass independently.

| Commit | Path and line | Classification | Review rationale |
| --- | --- | --- | --- |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/room_key_v3.go:22,24` | Protocol identifiers | Public, fixed algorithm/profile identifiers; not API tokens or secret material. |
| `98ecb23217be8074758bc04d8aad846b06db773a` | `scripts/tests/test_installers.py:357,365` | Synthetic test fixture | Fixed, non-production installer test data; the exact two findings are redacted and separately regression-tested. |
| `36ae4d55c639ed95d15bf92d0f36f9a23acfe208` | `.github/workflows/oci-transport-fixture.yml:198` | Synthetic loopback registry auth | The matched Basic Auth pair is explicitly labelled public synthetic fixture data, used only against an ephemeral registry bound to 127.0.0.1. The single exact curl-auth-user fingerprint is baselined; no rule or path is excluded. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `web/src/lib/pqc-crypto.ts:16,17` | Protocol identifiers | The same public wire-profile identifiers in the Web implementation. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/testdata/pqc-wire-interop-v3.json:4` | Deterministic test vector | A fixed synthetic room-key value in a fixture consumed only by the Go and Web interoperability tests; no production code loads this file. |

The baseline stores only these exact fingerprints and redacted match/secret fields. The pre-existing historical entries are retained unchanged. Do not add a rule-wide, path-wide, or commit-range suppression. If any test vector is replaced with production-derived material, remove the corresponding baseline entry and treat the material as exposed.
