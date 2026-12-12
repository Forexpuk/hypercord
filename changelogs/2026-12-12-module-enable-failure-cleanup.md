# Module lifecycle failure cleanup — 2026-12-12

A module's `OnEnable` hook can register EventBus subscriptions before it reports an error or before the registry commits the enabled state. Previously, a failed enable caused by a hook error, a concurrent lifecycle change, or a persistence error could leave subscriptions active while the registry considered the module disabled. Two concurrent enable requests could also both run `OnEnable`; the losing request's compensating `OnDisable` could stop the winning activation while the registry still reported the module enabled.

The lifecycle transition now reserves the entry while enabling, rejects overlapping enable/disable/uninstall transitions, treats enabling an already-enabled module as an idempotent no-op, and checks entry identity as well as generation before committing. Every failed enable path removes EventBus subscriptions before best-effort `OnDisable` cleanup; cleanup no longer depends on `OnDisable` succeeding. Uninstall can be retried after the in-flight enable finishes.

Regression coverage:

- `TestSetEnabledFailedOnEnableRevokesPartialEventBusSubscriptions` verifies subscription revocation even when `OnDisable` fails.
- `TestSetEnabledConcurrentEnableRunsOneHookAndIsIdempotent` verifies duplicate enables cannot leave registry/runtime state divergent and repeated enable is a no-op.
- `TestSetEnabledPersistenceFailureRevokesPartialOnEnableSubscriptions` verifies persistence failure does not leave a partial subscription or enabled permission.
- The concurrent uninstall test verifies uninstall is rejected during an in-flight enable and succeeds afterward.

