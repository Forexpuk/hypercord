# SFU peer revocation independent of the voice roster — 2026-12-13

## Reason and scope

SFU admission is independent of `voice.join`. An authenticated client can join an eligible channel's SFU room without creating a `voiceRooms` participant entry. The existing administrative cleanup paths used that separate voice roster as their source of SFU membership, so an ACL or voice-permission revocation could leave a roster-independent SFU peer connected and forwarding its existing tracks.

## Components

- `server/internal/sfu/sfu.go`
- `server/internal/ws/voice.go`
- `server/internal/ws/sfu_acl_eviction_test.go`

The MCP channel update/delete integration remains in PR #167 and is included in the eventual server extraction. No HTTP, WebSocket, E2EE or media wire format is changed.

## Behavior before and after

- Before: ACL cleanup only captured SFU peers after removing a matching voice-roster participant. Peers that joined SFU directly, including peers in eligible text channels, were missed.
- After: ACL cleanup snapshots every exact SFU peer in the affected room and checks its current user, voice permission and channel access independently of `voiceRooms`.
- Before: voice-permission revocation iterated only `voiceDeviceRoom` and could miss SFU-only peers.
- After: permission revocation snapshots every exact SFU peer for the affected user across rooms and evicts those captured incarnations.
- Both paths use exact `PeerRef` snapshots. A stale revocation cannot remove a replacement peer that reuses the same device or room identifiers.
- Existing control compatibility is retained: voice-roster peers continue to receive the established `voice.evicted` control, while SFU-only peers receive `sfu.evicted` because no voice-roster recipient exists.
- Missing users, disabled users, missing voice permission, and store/ACL errors fail closed during channel ACL reconciliation.
- A name-only channel update does not evict an otherwise authorized SFU peer.

## Security impact

Closes a media-access revocation gap for SFU sessions that do not have a voice roster entry. Revocation now tears down the captured peer and emits an `sfu.evicted` control with the corresponding reason. This does not replace admission-time authorization or session/device revocation checks; it makes the existing administrative cleanup paths cover the complete SFU membership set.

## Verification

- Regression reproduced before the fix: `TestEvictUnauthorizedSFUPeerWithoutVoiceRoster` failed because `ActivePeers` remained 1 after ACL removal.
- The same real WebSocket + Pion SFU regression passed after the fix, including the no-roster precondition and name-only update control.
- `go test ./internal/sfu -count=1 -timeout=120s` passed before the final user-peer snapshot helper was added (96.335 s); the final SFU package compiled successfully with `go test ./internal/sfu -run '^$' -count=1`.
- Final ACL/permission revocation and stale-peer replacement regressions passed: `go test ./internal/ws -run '^(TestEvictUnauthorizedSFUPeerWithoutVoiceRoster|TestEvictVoicePermissionRevokedSFUPeerWithoutVoiceRoster|TestQueuedSFUAdministrativeEvictionKeepsReplacement/access_revoked/different-session)$' -count=1 -timeout=120s` (12.051 s).
- Existing HTTP administrative eviction compatibility passed: `go test ./internal/api -run '^TestAdministrativeSFUEvictionHTTPAndWS$' -count=1 -timeout=120s`.
- Final race-enabled ACL/permission regressions passed: `go test -race ./internal/ws -run '^(TestEvictUnauthorizedSFUPeerWithoutVoiceRoster|TestEvictVoicePermissionRevokedSFUPeerWithoutVoiceRoster)$' -count=1 -timeout=120s` (22.353 s).
- `go vet ./internal/sfu ./internal/ws ./internal/api` passed on the final diff.
- A broader combined WS/API/SFU regression command timed out at the 180-second package limit during an existing long-running SFU replacement scenario. It is not counted as a pass; the exact relevant suites above passed separately.
- Hosted CI/Security and full-server race/E2E acceptance are still required on the updated PR head.

## Limitations and manual actions

- Native client and multi-client network E2E have not been run for this change.
- No production deployment or release was performed.
- No manual user action is required.
