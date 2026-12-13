# Enforce MCP channel grants at mutation boundaries — 2026-12-13

## Reason and scope

MCP actors carry an effective channel grant formed from the intersection of the API key and bot grants. Read and message tools already enforce that grant, but channel administration tools did not check it before changing or deleting a target channel. A restricted admin key with `channels:write` could therefore mutate a channel outside its grant. Channel creation also cannot be scoped to a pre-approved generated channel ID.

## Behavior

- `channels_update` now checks both the key/bot channel grant and the user's current channel ACL before reading or mutating the target channel.
- `channels_delete` performs the same authorization check before deletion.
- `channels_create` is denied for actors with a non-nil channel restriction because the generated ID cannot be covered by an existing grant. Unrestricted admin keys retain the existing create behavior.
- Denied operations return `errForbidden` before persistence or downstream SFU eviction.

## Verification

- `go test -race ./internal/mcp -run '^TestMCPChannelMutationsRespectAllowedChannelGrant$' -count=1 -timeout=180s` passed (7.247 s).
- PR #167 MCP update/delete and administrative SFU HTTP E2E regressions passed: `go test ./internal/api -run '^(TestMCPChannelsUpdateEvictsUnauthorizedVoiceAndSFUUser|TestMCPChannelsDeleteEvictsAllVoiceAndSFUUsers|TestAdministrativeSFUEvictionHTTPAndWS)$' -count=1 -timeout=180s` (35.440 s).
- `go vet ./internal/mcp ./internal/ws ./internal/api` passed.
- Existing `TestMCPChannelGrantAdmission` remains the authority-grant regression baseline.

## Compatibility

No protocol schema changes. Restricted keys that previously performed channel administration outside their grants will now receive a forbidden response. This is an intentional enforcement of the existing grant contract.
