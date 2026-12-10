# Gitleaks historical baseline review

The full-history Gitleaks scan remains enabled. The five additional fingerprints below are narrowly baselined because their matched values are synthetic protocol/test data, not credentials. The current-tree scan must still pass independently.

| Commit | Path and line | Classification | Review rationale |
| --- | --- | --- | --- |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/room_key_v3.go:22,24` | Protocol identifiers | Public, fixed algorithm/profile identifiers; not API tokens or secret material. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `web/src/lib/pqc-crypto.ts:16,17` | Protocol identifiers | The same public wire-profile identifiers in the Web implementation. |
| `240150765ad62bdf5222aefa3d5a8588d2b58900` | `server/internal/e2ee/testdata/pqc-wire-interop-v3.json:4` | Deterministic test vector | A fixed synthetic room-key value in a fixture consumed only by the Go and Web interoperability tests; no production code loads this file. |

The baseline stores only these exact fingerprints and redacted match/secret fields. Do not add a rule-wide, path-wide, or commit-range suppression. If any test vector is replaced with production-derived material, remove the corresponding baseline entry and treat the material as exposed.
