# Module lifecycle failure cleanup — 2026-12-12

A module's `OnEnable` hook can register EventBus subscriptions before it reports an error or before the registry commits the enabled state. Previously, a failed enable caused by a hook error, a concurrent lifecycle change, or a persistence error could leave subscriptions active while the registry considered the module disabled. Two concurrent enable requests could also both run `OnEnable`; the losing request's compensating `OnDisable` could stop the winning activation while the registry still reported the module enabled.

The lifecycle transition reserves the entry while enabling or disabling, rejects overlapping requests during activation and cleanup, treats enabling an already-enabled module as an idempotent no-op, and checks entry identity as well as generation before committing. Every failed enable path removes EventBus subscriptions before best-effort `OnDisable` cleanup; cleanup no longer depends on `OnDisable` succeeding. Uninstall is rejected while activation is in flight and can be retried after that transition finishes.

Regression coverage:

- `TestSetEnabledFailedOnEnableRevokesPartialEventBusSubscriptions` verifies subscription revocation even when `OnDisable` fails.
- `TestSetEnabledConcurrentEnableRunsOneHookAndIsIdempotent` verifies duplicate enables cannot leave registry/runtime state divergent and repeated enable is a no-op.
- `TestSetEnabledPersistenceFailureRevokesPartialOnEnableSubscriptions` verifies persistence failure does not leave a partial subscription or enabled permission.
- The concurrent uninstall test verifies uninstall is rejected during an in-flight enable and succeeds afterward.

## Scope, verification and operational limitations

- The registry changes also cover disable-hook failure handling, permission revocation and KV and webhook admission checks. Disable persists revocation before best-effort cleanup; the enable-failure regressions exercise cleanup even when the hook fails. These changes are not a claim that every lifecycle interleaving or in-flight operation is covered. Outstanding coordination and error-handling findings remain open.
- On historical head `2c4cf11d7c2459ab1af2171825cacccafbbef112`, [CI 48913370336](https://github.com/Forexpuk/hypercord/actions/runs/48913370336) and [Security 48913358168](https://github.com/Forexpuk/hypercord/actions/runs/48913358168) passed. On integration head `fb92084d008a035854866ee001f703cbdae50dbd`, `go test -race -count=1 -timeout=90s ./internal/modules` and `go vet ./internal/modules` passed locally. No full local cross-platform E2E is claimed.
- No schema migration or manual operator action is introduced by this candidate; normal uninstall retry after an in-flight enable is described above. No production deployment is claimed. Fresh hosted checks and remaining review fixes are prerequisites to merge.

## KV concurrency fixture isolation

Use one fixed key per worker in the existing concurrent KV test rather than generating up to 1,200 distinct keys. This isolates lifecycle concurrency from the unrelated storage quota. The six workers, per-worker iteration limit, error checks and post-transition assertions remain unchanged. Production code and quota enforcement are unchanged. The prior fixture's potential quota exhaustion is established by its key count and existing quota configuration, not by an observed intermittent failure.

Verification on `996268ca441f3c5684a1e510424cbb1836b44a1c`, pre-documentation tree `b7bd86712e012f2ce69a29c2a48a0ee2044fb3c9`: 100/100 repetitions of the existing targeted test passed with the Go race detector, the full modules package race tests passed, and Go vet and formatting passed. The change does not establish deterministic overlap of the worker and disable operations; that separate review concern remains open. No full server suite, live E2E, or new hosted gate pass is claimed. This limited test correction was implemented directly.

## Cleanup-failure wire contract

Document the existing server status `failed` in the Go and TypeScript ModuleState contracts as a disabled module with a cleanup error. Retain all previous status values. No runtime logic, permission checks, serialization, or lifecycle transitions change.

Verification on `00ba6eb7a7c8b721e530dfa52ca2501bdd480674`, pre-documentation tree `a199cfd8619cec9489bc3c135e50fef0d6d67835`: the new exact union type assertion failed TypeScript compilation before the correction and passed afterward. Locked offline npm install, full Web tests (628 Vitest and 57 Node), TypeScript, Go vet for modules, and diff checks passed. This is a type-contract correction; no new runtime E2E or hosted gate pass is claimed. Other lifecycle review findings remain open. The limited correction was implemented directly.

## Cleanup retry error state

Clear the previous runtime error when the persisted disable transition starts, so a successful cleanup retry reports disabled without a stale error. The existing failure path records the current hook error instead. Persistence-first ordering, hook invocation, status transitions and admission checks are otherwise unchanged. The separate concurrent lifecycle cleanup findings remain open.

Verification on `1787ebe77bf92cd1f40d961a0a5d121ee647f208`, pre-documentation tree `9631169ce15b1a85acf421e4dc66b618b8c138cf`: the new sequential cleanup retry regression failed on the old revision because the successful third attempt retained the second error. The fixed version passed 100/100 repetitions with the Go race detector, the full modules package race tests, Go vet and diff checks. The regression checks returned, stored runtime and broadcast state after two different hook errors followed by success. No full server suite, concurrent cleanup acceptance, live E2E or hosted gate pass is claimed. This limited correction was implemented directly.

## Pending KV commit coverage

The existing concurrent fixture observes successful persistence completion rather than entry into the backing store. Add a separate ordinary-write lifecycle regression with a controlled persistence barrier, direct observation of the current registry synchronization contract, and recorded write-before-disable persistence ordering. The original stress test and its assertions remain. No production code, storage quotas or interfaces change. The new white-box synchronization assertion intentionally reflects the current lock-based implementation and may need adaptation if that design changes.

Verification on `c9cd3414fe538f462d4010206e63d9cae978bdf6`, pre-documentation tree `9c6b99fcd9b9790f25b7019e15e5fde168e6cfb4`: both the new pending-commit test and existing concurrent KV test passed 100/100 repetitions each with the Go race detector. The complete modules package race tests, Go vet, formatting and diff checks passed. The new test uses a memory-store fixture, not SQLite or a live deployment. No deliberately modified production implementation, new full server E2E or hosted gate pass is claimed. This limited test correction was implemented directly. Remaining lifecycle findings are separate.

## Lifecycle reservation through notification

Retain the per-installation lifecycle reservation during disable cleanup and through state-change publication for successful enable and disable operations. Release the reservation after notification, outside the registry mutex. Manifest edits remain permitted; the cleanup result belongs to the existing installation rather than the previous manifest generation. The final disable snapshot reflects the current manifest and cleanup outcome. This supersedes the earlier limitation concerning serialization of the disable cleanup. It does not impose global ordering on all registry events or guarantee that asynchronous consumers complete in notification order. Same-module lifecycle requests during publication may receive the existing transition-in-progress error and need to retry after completion. No persisted schema or public status changes are introduced.

Verification on `7fa7c8d9a02b5f95e4fad5a7f5b454d2462cd087`, pre-documentation tree `6f53193c9c1f6ec7876069ebc15b390085ae2c1c`: the new ordinary lifecycle reservation/publication and cleanup-with-manifest-edit tests each passed 100/100 repetitions under the Go race detector. The complete modules package race tests, Go vet, formatting and diff checks passed. The tests use an in-memory store and synchronous notification observations. No pre-fix execution of the new concurrency tests, full server run, external runtime E2E or hosted gate pass is claimed. This limited correction was implemented directly.

## Storage error recovery

Ensure registry resources are released on the existing storage-error return path. Preserve the existing failure handling and normal dispatch contract. Extend the existing local fixture to check that ordinary module lifecycle operations and normal action execution resume after storage recovery.

Verification on `466b576b9f411d73ae681606fd1081c51c19e8fd`, pre-documentation tree `5619808e93d6543d618904f84c4f1bc8b9711b6e`: the extended test passed 100/100 repetitions under the Go race detector, the complete modules package race tests passed, and Go vet, formatting and diff checks passed. The fixture uses a memory store and local callback. No pre-fix failure execution, external webhook delivery, full server E2E or hosted gate pass is claimed. This limited correction was implemented directly.

## Webhook dispatch installation fencing

Webhook secret retrieval now runs outside the registry read lock. The registry checks the captured installation identity, generation and webhook permission before storage access, then repeats that check after storage returns and immediately before dispatch. If the module was disabled, uninstalled, or reinstalled under the same ID while the secret read was in flight, dispatch fails closed; the old manifest URL cannot be paired with the replacement installation's secrets. Storage errors remain fail-closed and no registry lock is held across the storage call.

`TestInvokeActionRejectsReinstalledModuleBeforeWebhookDispatch` uses a controlled secret-store barrier to uninstall and reinstall the same module ID with a different webhook URL and signing secret while an old invocation is suspended. It verifies that uninstall is not blocked by secret-store I/O and that the stale invocation is rejected without calling the webhook.

Verification on the local PR integration branch based on `ecb4523e`: the new replacement-installation regression passed 100/100 repetitions with `go test -race`; the complete `internal/modules` race suite passed; focused API module/webhook regressions passed under the race detector; `go vet ./internal/modules ./internal/api`, `gofmt` and `git diff --check` passed. A mutation check that removed the entry-identity comparison caused the new regression to fail with a nil error, proving the test detects the stale-dispatch defect. The test uses an in-memory store and a local webhook callback; it does not make an external HTTP request. This check covers replacement before dispatch validation; it does not claim to serialize an already-dispatched webhook request with a later lifecycle transition. Full repository `go test ./...` and fresh hosted checks for the new commit remain pending.


## Install and uninstall lifecycle fencing — 2026-12-14

`Install` now persists the new module as disabled, creates a transitioning entry, and runs `OnEnable` while that entry is reserved. The registry commits `Enabled=true` only after the hook succeeds and the active-state persistence succeeds. If activation or that persistence step fails, it revokes partial EventBus subscriptions, runs best-effort `OnDisable`, and retains a disabled `failed` entry with the error; it does not report an active installation.

`Uninstall` now keeps the disabled entry and a module-ID reservation while EventBus access is revoked and `OnDisable` cleanup runs. The entry and ID remain reserved through the `module.updated` uninstall notification. A same-ID `Install`, a second `Uninstall`, and same-module enable/update/settings/secret mutations cannot overlap the old cleanup. On cleanup failure, the entry remains disabled/failed and the ID cannot be reused while the failed installation remains registered.

Regression coverage added or updated:

- `TestInstallReservationCoversActivationAndPublication` blocks `OnEnable` and verifies that enable, uninstall, update, settings changes and duplicate install cannot overlap activation; the installed notification is published while the reservation is still held.
- `TestInstallFailureRevokesPartialSubscriptionsAndStaysDisabled` makes `OnEnable` subscribe and fail, then verifies compensating cleanup, subscription revocation and disabled/failed state.
- `TestUninstallReservationCoversCleanupAndPublication` blocks `OnDisable` and verifies that same-ID reinstall and concurrent lifecycle mutations are rejected until cleanup and publication finish.
- `TestDisableCleanupRejectsConcurrentMutationAndReportsFailure` verifies that an update attempted from `OnDisable` is rejected and the failed cleanup result remains disabled with the original manifest.
- The concurrent enable/update regression now verifies that manifest mutation is rejected during the reserved activation instead of expecting a generation change to race through it.
- `TestDisableWaitsForPendingKVCommit` now starts observing explicit disable persistence only after the install path's initial disabled persistence has completed; its write-before-disable ordering assertion remains unchanged.

Verification: the focused lifecycle regression set passed 20/20 repetitions with the Go race detector; the complete `internal/modules` package race suite passed; module API regressions passed with the Go race detector; `go vet` passed for `internal/modules` and `internal/api`; formatting and diff checks passed. No database schema change, product version bump, deployment, or manual operator action is introduced. No live runtime E2E or hosted CI result is claimed here.
