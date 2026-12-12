# EventBus typed-nil compatibility — 2026-12-12

The server EventBus payload-copying candidate converted typed nil slices to untyped nil, changing the values observed by consumers. Preserve the concrete types of nil `[]any`, `[]string`, and `[]byte`; non-nil empty slices remain non-nil. The change is confined to three return statements in `server/internal/modules/eventbus.go`. The existing test cases are retained and a regression in `eventbus_isolation_test.go` checks subscriber delivery and history snapshots for all three types and their empty counterparts.

## Verification

- On integration head `fd1fb63e71720893172b8f31b1b165ea5f0f0032`, the new regression `TestEventBusPreservesTypedNilSlices` failed against the unchanged implementation, then passed with the correction. On local pre-documentation tree `ab5ffbee506c19a5ee6e9b9f69b726b50c66c6da`, `go test -race -v -count=1 -timeout=90s ./internal/modules -run '^TestEventBusPreservesTypedNilSlices$'`, `go test -race -count=1 -timeout=90s ./internal/modules`, and `go vet ./internal/modules` passed. Formatting and `git diff --check` passed.
- Kilo generated the patch in isolated copies; the resulting implementation changes and preservation of existing tests were independently verified before applying it.
- No wire-format, deployment, schema, or migration change is introduced by this follow-up. No manual operator action is required for this correction. The remaining EventBus review findings and fresh required hosted gates still need to be addressed; this is not full payload-isolation acceptance or cross-platform E2E evidence.
