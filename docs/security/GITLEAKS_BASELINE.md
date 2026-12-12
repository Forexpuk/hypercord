# Gitleaks historical baseline review

The full-history Gitleaks scan remains enabled. The additional fingerprints below are narrowly baselined because their matched values are synthetic protocol/test data, not credentials. The current-tree scan must still pass independently.

| Commit | Path and line | Classification | Review rationale |
| --- | --- | --- | --- |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/room_key_v3.go:22,24` | Protocol identifiers | Public, fixed algorithm/profile identifiers; not API tokens or secret material. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `web/src/lib/pqc-crypto.ts:16,17` | Protocol identifiers | The same public wire-profile identifiers in the Web implementation. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/testdata/pqc-wire-interop-v3.json:4` | Deterministic test vector | A fixed synthetic room-key value in a fixture consumed only by the Go and Web interoperability tests; no production code loads this file. |
| `36ae4d55c639ed95d15bf92d0f36f9a23acfe208` | `.github/workflows/oci-transport-fixture.yml:198` | Loopback test fixture | The curl Basic-auth value is the same explicit synthetic fixture credential used to authenticate to a per-run registry bound to 127.0.0.1; the workflow labels the values synthetic. It is not a production registry credential. The finding is reachable from test/provenance-fixture-20261212, not from the RC9 branch or current main; the exact historical fingerprint is baselined without a rule/path/branch-wide exemption. |

The baseline stores only these exact fingerprints and redacted match/secret fields. Do not add a rule-wide, path-wide, or commit-range suppression. If any test vector is replaced with production-derived material, remove the corresponding baseline entry and treat the material as exposed.
