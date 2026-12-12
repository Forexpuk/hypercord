# WebSocket live client access

PR #170. Security maintenance, no product release.

The candidate resolves current persisted user authority instead of relying on cached roles when the principal or store is unavailable. It also checks ownership and revocation of bound ordinary client devices. Existing synthetic WebSocket fixtures now use persisted principals. MCP-specific authority and session validation remain separate; this is not a claim of transactional revocation fencing for every effect.

Integrated product main `6e1e2ac250d60ce15712ded643ea39c9c5c40bc5` without conflicts. Additional local regression coverage checks invalid input, a missing device record and a closed store, with a valid persisted principal as the positive control. Focused WebSocket and API race tests passed (2.288s and 59.267s); `go vet ./internal/ws ./internal/api` passed. The first combined run timed out during SQLite fsync on the data filesystem; the unchanged test selection passed using a dedicated tmpfs temporary directory. The attempted full WebSocket race run returned a tool error, so its outcome is not established. Hosted CI and Security remain required on the integrated head. No production deployment or full session lifecycle acceptance is claimed. No operator configuration change is required.
