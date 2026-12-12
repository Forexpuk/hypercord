# Module lifecycle failure cleanup — 2026-12-12

A module's `OnEnable` hook can register EventBus subscriptions before it reports an error or before the registry commits the enabled state. Previously, a failed enable caused by a hook error, a concurrent lifecycle change, or a persistence error could leave subscriptions active while the registry considered the module disabled. Two concurrent enable requests could also both run `OnEnable`; the losing request's compensating `OnDisable` could stop the winning activation while the registry still reported the module enabled.

The lifecycle transition reserves the entry while enabling, rejects overlapping requests during that enable transition, treats enabling an already-enabled module as an idempotent no-op, and checks entry identity as well as generation before committing. This does not establish serialization through the entire disable-hook cleanup; the remaining lifecycle coordination findings must be addressed before acceptance. Every failed enable path removes EventBus subscriptions before best-effort `OnDisable` cleanup; cleanup no longer depends on `OnDisable` succeeding. Uninstall can be retried after the in-flight enable finishes.

Regression coverage:

- `TestSetEnabledFailedOnEnableRevokesPartialEventBusSubscriptions` verifies subscription revocation even when `OnDisable` fails.
- `TestSetEnabledConcurrentEnableRunsOneHookAndIsIdempotent` verifies duplicate enables cannot leave registry/runtime state divergent and repeated enable is a no-op.
- `TestSetEnabledPersistenceFailureRevokesPartialOnEnableSubscriptions` verifies persistence failure does not leave a partial subscription or enabled permission.
- The concurrent uninstall test verifies uninstall is rejected during an in-flight enable and succeeds afterward.

## Scope, verification and operational limitations

- The registry changes also cover disable-hook failure handling, permission revocation and KV and webhook admission checks. Disable persists revocation before best-effort cleanup; the enable-failure regressions exercise cleanup even when the hook fails. These changes are not a claim that every lifecycle interleaving or in-flight operation is covered. Outstanding coordination and error-handling findings remain open.
- On historical head `2c4cf11d7c2459ab1af2171825cacccafbbef112`, [CI 48913370336](https://github.com/Forexpuk/hypercord/actions/runs/48913370336) and [Security 48913358168](https://github.com/Forexpuk/hypercord/actions/runs/48913358168) passed. On integration head `fb92084d008a035854866ee001f703cbdae50dbd`, `go test -race -count=1 -timeout=90s ./internal/modules` and `go vet ./internal/modules` passed locally. No full local cross-platform E2E is claimed.
- No schema migration or manual operator action is introduced by this candidate; normal uninstall retry after an in-flight enable is described above. No production deployment is claimed. Fresh hosted checks and remaining review fixes are prerequisites to merge.
