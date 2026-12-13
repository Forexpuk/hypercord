# Single-VPS environment foundation

Target: three logical deployments on one VPS, not three virtual machines.
The existing production project, persistent volumes, ingress and release
workflow must remain intact until a separately reviewed cutover.

| Boundary | DEV | STAGE | PROD |
| --- | --- | --- | --- |
| Proposed DNS | dev.example.com | stage.example.com | existing production domain |
| Compose project | hypercord-dev | hypercord-stage | existing project (verify) |
| App volume | hypercord-dev_app_data | hypercord-stage_app_data | existing volume (verify) |
| Edge network | hypercord-dev_edge | hypercord-stage_edge | existing network (verify) |
| Proxy upstream | hypercord-dev-upstream | hypercord-stage-upstream | existing upstream |
| Runtime config | independent | independent | existing |
| Artifact | reviewed development digest | reviewed candidate digest | accepted candidate digest |

The two nonproduction projects have independent, pre-provisioned internal
bridge networks, persistent data and runtime environment files. The networks
are external to the application Compose lifecycle; their reviewed CIDRs must
remain stable across deployments. No host HTTP ports or host directories
are published by the application-only Compose file. The existing public
reverse proxy is the intended sole HTTP/TLS ingress. A separate ingress
overlay and configuration renderer are provided. DEV and STAGE access must
be team-restricted before enabling ingress. This change does not install
routes, expose DNS, or open host ports.

One VPS means a shared kernel, Docker daemon, disk, ingress and failure
domain. Docker networks are not a security boundary against host root or
Docker administrators. Never run untrusted PR code on this host. Do not mount
the Docker socket or share production data, provider secrets or host logs.
Set CPU/memory limits from measured capacity; disk quotas and production
headroom require operator review. Do not start both projects on the observed
small VPS until capacity has been assessed.

## Current implementation scope

- `compose.yml` and `smoke.sh`: disposable two-project local regression
  test using synthetic tokens and local immutable image IDs.
- `compose.vps.yml` and `vps-smoke.sh`: application-only same-VPS deployment foundation and real Docker regression.
  Requires independently approved image digest, runtime file, unique upstream
  alias, pre-provisioned internal edge network and CPU/memory limits. No production config is copied or loaded by
  default. Do not use this as a complete public deployment.
- `compose.ingress.yml`, `render-ingress.py` and `ingress-smoke.sh`: reviewed
  shared Caddy topology, fail-closed configuration generator and real
  three-instance HTTPS regression.
- `../../infra/terraform/inventory`: provider-free inventory validation,
  not resource provisioning. One host identity is required; logical network,
  state keys and hostnames must be distinct. Explicit measured CPU/RAM/free-disk
  capacity and budgets for DEV, STAGE, PROD, shared services and headroom
  are required. The VPS itself is one provider resource, not three imports.
  Read-only SSH inspection on 2026-12-12 confirmed the existing 1-vCPU /
  approximately 1.9-GiB / 25-GB guest; this capacity is not accepted for
  three contours. Provider account/service ID and a supported Hosting-VDS
  API remain unconfirmed.
- `../../infra/terraform/check_import_plan.py`: read-only initial import
  and post-import no-op plan admission. See the [IaC contract](../../security/infrastructure-as-code.md#prepared-single-vps-inventory-and-import-admission);
  real provider/backend selection remains unconfirmed. Live guest capacity
  was measured read-only, but has not passed the three-contour resource-budget
  gate; see `security/infrastructure-as-code.md`.

For actual deployment, keep separate root-owned config directories and
deployment identities. Provision independent setup/TURN/session/provider
credentials and synthetic data; do not copy production data or secrets.
Use a trusted workflow and environment-specific authorization. The current
production forced-command deployment must not be reused unchanged for DEV
or STAGE: image authorization, locks, paths, backup and rollback scopes
require explicit separation.

## Persistent application rollout (operator-only, pre-cutover)

`rollout.py` is the first application-only persistent deployment transaction
for DEV and STAGE. It is not installed on the VPS. Do not grant the
operator CLI as a sudo command or use it for PROD.
Install reviewed code and `compose.vps.yml` in a trusted root-owned location
only after approving the live topology and capacity. The operator must have
authorized read access to the release registry; the tool consumes a digest
and checks its source revision label, not a mutable image tag.

**Docker image store contract.** The current signed candidate and runtime
records bind an OCI platform config digest to Docker image/container IDs.
DEV, STAGE and PROD validation therefore require the tested classic
`overlay2` backend (with d_type support), and refuse containerd snapshotter
stores and unrecognized metadata before accessing the deployment target.
Fresh Docker Engine 29 installations use containerd image storage by default;
its image IDs can identify the selected OCI manifest instead of its config.
See [Docker's storage documentation](https://docs.docker.com/engine/storage/containerd/).
For a new, empty, independently approved host, configure the supported
backend before installing application images or containers. Never switch a
populated daemon as an automatic repair: a store switch can hide existing
images and containers. Review the installed daemon and preserve its state.
The deployment tools do not modify daemon settings or migrate any image
store. Native containerd-backed deployment requires a separate identity
protocol migration and runtime acceptance; do not substitute a manifest
digest for a signed config digest.

The ordinary CI container job and release candidate-runtime job prepare the
same supported store before any Docker workload or registry credentials.
`scripts/prepare-ci-classic-docker.py` is exclusively for disposable
GitHub-hosted Linux jobs; it refuses unknown stores or existing containers
and volumes before any switch, preserves unrelated daemon settings, validates
the replacement and restores the original configuration on restart/admission
failure. Do not execute it on a VPS, developer machine or self-hosted runner.

For each contour, prepare the independent root-owned, mode-0700 directory
`/etc/hypercord/nonproduction/dev` or `/etc/hypercord/nonproduction/stage`
under a root-owned mode-0700 parent. Create these mode-0600 files:

- `runtime.env`: independently provisioned synthetic/nonproduction application
  settings. Do not copy production data or credentials.
- `target.json`: approved non-secret configuration with exactly
  `network_id` (the complete pre-provisioned internal bridge Docker ID),
  `cpu` (decimal CPU limit as a string) and `memory` (memory limit as a
  string, with a k or m suffix). Derive these from reviewed inventory and
  capacity; no live values are supplied by this repository.

The target's project, volume, network name and upstream are derived from
the selected contour; the operator cannot supply arbitrary Compose paths,
project names or volume names. Example command shape (replace placeholders
with approved values):

```sh
python3 rollout.py dev <candidate-digest> <source-sha> <expected-current-digest-or-none>
```

The first rollout refuses any existing unrecorded application or volume.
Every later rollout requires the recorded predecessor, the observed
healthy container with the exact image ID, matching resource limits,
expected volume identity and pinned network identity. A volume attached
to another container is refused. A per-contour lock serializes changes.
Retries against the current accepted digest are no-ops; an outdated
predecessor is refused. The local operator still authorizes the target
digest: this is not authenticated release provenance or a trusted
STAGE acceptance decision.

Before updating, stop the prior app and create an owner-only offline archive
from its own volume with a pinned utility image, no network and a read-only
volume mount. Check archive readability and gzip integrity and record the
SHA-256 checksum. The transaction persists an atomic `deployment.json`
record before changing runtime state. A backup failure before attempting
the new image restores the prior healthy app. Once new code may have
executed, failure stops the candidate and records `recovery-required`;
it never automatically restores an old binary on potentially migrated
data. Preserve the archive and state; inspect and resolve the migration
and authority continuity before approved recovery. An abrupt interruption
can leave a `pending` record with uncertain actual service state; reconcile
manually before retry. Neither state authorizes production promotion.

The disposable Docker E2E creates two random project identities, exercises
deployment, stale/locked/wrong-network/foreign-volume denial, same-digest
retry, backup failure recovery and a failed candidate, and restores the
actual archive into a third volume. It checks SQLite integrity and foreign
keys and boots the previous application on the restored synthetic state
with no network. Run with an existing immutable local image ID:

```sh
python3 deploy/nonproduction/tests/rollout-e2e.py "$(docker image inspect hypercord:ci --format '{{.Id}}')"
```

The CI container job and published-candidate runtime job run this test.
It does not prove a live VPS rollout, registry pull authorization, real
production-schema migration, off-host recovery, revocation continuity,
browser acceptance, or a full STAGE gate. Automatic backup pruning is
intentionally omitted until an approved retention and recovery policy is
implemented.

## Restricted deployment identities (prepared, not installed)

The separate `remote-rollout.py` entry point is not the unrestricted
operator CLI. Install the three reviewed implementation files
(`remote-rollout.py`, `rollout.py`, `compose.vps.yml`) in
`/opt/hypercord/nonproduction`, with root-owned non-writable ancestors and
files. The root-owned sudoers example permits only the fixed Python isolated
mode invocation for the respective DEV or STAGE account. Use distinct
locked-password accounts, distinct SSH keys, no Docker/sudo supplementary
groups, root-owned homes and authorized_keys, no other login credentials,
and an approved sshd policy denying password authentication, interactive
shell, forwarding and user-controlled environment. Only install the matching
forced-command line from `authorized_keys.example` for each account.
Root-owned public-key files must remain readable by sshd under the account:
directories mode 0755, authorized_keys mode 0644; no account write access.
Private SSH keys are held separately by their respective trusted deployment
principals. Verify effective sudo and sshd policy, not just file syntax.

Each contour requires a separate private, root-owned `registry` directory
(mode 0700) containing its own mode-0600 Docker `config.json` with approved
read-only registry credentials (or an empty object for a public registry).
Never copy production credentials. The restricted pull uses this exact
configuration; no registry token or shell expression is accepted from SSH.

An authorized operator places a private root-owned `approved.json` in the
contour directory before dispatch. It contains exactly the request fields
`environment` (dev or stage), `digest` (immutable OCI index SHA-256),
`source_sha` (40 lowercase hex), `expected_previous` (exact existing index
digest or none for an empty target), `approval_id` (unique 32 lowercase hex)
and `expires_at` (UTC timestamp, YYYY-MM-DDTHH:MM:SSZ). Replace atomically or
remove to revoke a pending approval. This approval is operator custody,
not generated by the SSH client. The fixed SSH command is literally
`deploy`, with a JSON object of those five request fields (without expiry)
on stdin, closed after the bounded request. The entry point validates the
actual sudo caller, fixed contour, exact request and approval; it rechecks
inside the deployment lock and after backup before starting the candidate.
Revocation after candidate execution has begun does not interrupt execution
or restore data automatically.

The successful response includes the observed immutable image config ID,
container ID, container start timestamp, network ID and unique deployment
ID, bound to source, index digest, contour and approval ID. Same-digest
retry verifies that the observed instance has not changed; a restart or
replacement refuses to reissue the stale receipt. A new approved deployment
can establish a new receipt. Older deployment records lacking these fields
require operator reconciliation before a same-digest receipt can be issued.
These are runtime deployment receipts, not complete STAGE acceptance.
Independent reviewer authorization, acceptance lease, signed or otherwise
trusted provenance, full deployed acceptance and production enforcement
remain required.

The SSH boundary test uses a disposable Ubuntu container with real OpenSSH
and sudo, no network beyond loopback and no Docker socket. It verifies
separate keys, forced-command restrictions, exact sudo scopes, wrong-contour
and wrong-digest refusal, and that an approved request reaches the real
rollout's unavailable Docker boundary. The separate Docker rollout E2E
verifies application execution and recovery. No live VPS SSH account or
policy is installed by these tests.

## Trusted nonproduction workflow (prepared, disabled)

Release records the raw OCI index and platform manifest/config identities
after verifying their content digests. The disposable candidate runtime
job verifies the pulled amd64 image config ID against that record, runs
its existing acceptance lab, then uploads a public build-only JSON record
named `release-candidate-<run-id>-<attempt>`. The new independent
`nonproduction-rollout.yml` workflow accepts the release run ID, attempt,
and DEV-only or DEV-then-STAGE selection, not an arbitrary digest.
It verifies the latest completed canonical main Release attempt, the exact
candidate job and required successful steps, the artifact metadata and
downloaded ZIP checksum, and the record's source and platform identities.
It refuses a superseded attempt, missing artifact, skipped check or
inconsistent evidence. The artifact is retained for 30 days; absence or
expiry requires a fresh eligible release record. GitHub API authenticated
metadata and artifact integrity do not themselves establish signed OCI provenance.
The candidate build and protected deployment jobs additionally verify the
GitHub-signed OCI attestation described below.

The independent workflow has no production credentials or deployment
operation, does not rebuild, and does not hold the release-management
concurrency lock while waiting for reviewers. Its STAGE job depends on
successful DEV deployment of the same record. Both jobs repeat the
candidate, OCI provenance and environment checks after approval, then send only the
approved request through the fixed contour SSH identity. The runner
checks that the ready receipt matches the requested source and digest
and that the observed image ID belongs to one of the recorded platform
configs. Host-specific receipt fields and credentials are not published
as public workflow artifacts or logs. Successful receipts are stored in
owner-only files under the target's private receipts directory, keyed by
deployment and approval IDs; conflicting receipt content is refused. The amd64 runtime lab is not an arm64 runtime acceptance.

The GitHub Environments `development` and `staging` are provisioned.
Both require approval from the independent author set (`Forexpuk` or
`nexxrt`), prevent self-review and administrator bypass, and must use
**Selected branches and tags**, with exactly one branch rule named `main`
and no tag rules. The same exact policy is required for
`production-promotion` and `release-publication`. The validator deliberately
rejects **Protected branches only**, even when `main` is currently the only
protected branch. Readback on 2026-12-12 found the four deployment/publication
Environments still in that rejected mode; narrow them to the exact `main`
rule before activation and verify the resulting policy via the API. Preserve
independent approval and disabled administrator bypass. `android-signing`,
`windows-signing`, and the tag-only `production` smoke environment (`v*`)
have separate release-specific policies. `release-management` and `release-candidate`
are restricted to protected branches without a manual approval gate.
The settings were read back from the GitHub API on 2026-12-12.

Deployment credentials and activation variables remain unprovisioned. The
separate release-management and draft-read secret names have been confirmed
by metadata readback; their functionality has not been verified. Each of `development` and `staging` still
needs its own distinct `NONPROD_SSH_HOST`, `NONPROD_SSH_PRIVATE_KEY`,
and `NONPROD_SSH_KNOWN_HOSTS` secrets plus `NONPROD_APPROVAL_ID` and
`NONPROD_EXPECTED_PREVIOUS` variables matching that contour's root-owned
approval. Do not place deployment keys at repository or organization
scope. Host keys must be independently pinned; the workflow never
learns and trusts an unverified SSH host key.

After an authorized nonproduction installation and policy verification,
the repository variable `NONPRODUCTION_DEPLOY_ENABLED=true` would allow
main dispatch. It is currently absent. The workflow refuses activation
while the legacy direct production auto-deploy variable
`AUTO_DEPLOY_ENABLED=true` is present; that legacy variable is also
absent. The draft Release workflow has no direct production job and
refuses the legacy enabled flag before candidate build. The deployed
main and installed host commands remain unchanged. Do not activate the
workflow until the VPS installation, independent STAGE acceptance and
fail-closed PROD path are verified against the actual deployment.

## STAGE acceptance lease and signed review (prepared, not installed)

The root-only `stage_acceptance.py` operator CLI shares the deployment lock
with the application rollout. Install it and `candidate_evidence.py` next
to the existing reviewed root-owned installation, without additional sudo
privileges for either deployment account. A lease is for one exact STAGE
deployment ID, running container ID/start timestamp, source, OCI index and
observed platform config ID. It binds the expected immutable GHCR PROD
predecessor and requires a fresh healthy observation. A prior deployment
without the recorded application policy requires reconciliation or a new
approved rollout; do not fabricate historical metadata.

The private root-owned STAGE directory must contain:

- `candidate.json`: the exact record independently retrieved and verified
  using the trusted main release-run verifier. The operator is responsible
  for authenticated import into private custody; the local CLI validates
  identity/shape, not the GitHub API provenance of the imported file.
- `stage-policy.json`: schema 1 with exactly `issuer`, `suite_sha`,
  `configuration_digest`, `dependencies_digest`, `client_artifacts_digest`
  and `schema`. The suite is an immutable source SHA; the digests are
  SHA-256 identities of reviewed, sanitized configuration/allowed differences,
  dependency/plugin and applicable signed-client manifests. Do not include
  secrets or hashes of low-entropy secret values. These manifests require
  separate operator measurement/review; the CLI observes app/container
  policy, not external ingress/media configuration.
- `reviewer-allowed-signers`: OpenSSH allowed-signers file with the trusted
  independent reviewer principals and public keys, restricted to the
  `hypercord-stage-acceptance` namespace. Verify reviewer identity, key
  separation from issuer/deployment accounts, custody and revocation policy
  independently. Host root and the approved reviewer trust policy remain
  trusted; distinct principal strings alone do not prove separate humans.

These files and the lease/evidence records must be owner-only (0600);
directories must be 0700. Use the root-owned CLI directly, not the deploy
account sudo rules.

```sh
python3 stage_acceptance.py acquire <deployment-id> <prod-predecessor-sha256> <hours>
python3 stage_acceptance.py verify <lease-id> <prod-predecessor-sha256>
python3 stage_acceptance.py revoke <lease-id>
```

The lease duration is explicitly chosen between 1 and 48 hours (requires
a reliable UTC host clock). While active it refuses all normal STAGE
rollouts, including same-digest retries. DEV remains independent. Revoke
the exact lease or let it expire before replacement. A new lease has a
new random ID. Out-of-band root actions and Docker restarts are not blocked
by this advisory lock; verification rejects changed running identity.
The application policy binds the Compose file, configured limits, network
identity and private runtime-file generation without hashing secret
values. Candidate, reviewed policy and signer files are bound by content
and file generation; changing and restoring their bytes does not revive
the old lease.

Store redacted evidence in the private
`acceptance-evidence/<lease-id>/` directory. The mandatory check IDs are
`ci`, `security`, `identity`, `core`, `media`, `plugins`,
`configuration`, `migration`, `recovery` and `clients`. Each has a
`<check>.report` (nonempty actual report bytes, up to 16 MiB) and
`<check>.json` (schema 1, exact `check`, `lease_sha256`, `suite_sha`,
`outcome`, nonempty unique `run_ids` and `report_sha256`). CI and
security run identities must be exactly `github:<release-run-id>:<attempt>`.
Reviewers must verify all positive and negative observations in the
approved acceptance matrix, with no skipped mandatory tests. A signature
does not make synthetic or false evidence a real test result.

The private `review.json` contains schema 1, `lease_sha256` (SHA-256 of
the exact lease file), `reviewer`, `reviewed_at` (UTC timestamp) and
`checks` (exact mandatory IDs, each with `outcome` and
`evidence_sha256` of its JSON envelope). All outcomes must be pass.
The independent reviewer signs the exact reviewed bytes in trusted
custody, using their own key and OpenSSH signature namespace
`hypercord-stage-acceptance`. Store the detached `review.json.sig`
privately next to the review. The signing key must not be copied to
the deployment host for this purpose. Verification checks the signature,
all evidence subjects and content digests, the current lease, predecessor,
expiry and current observed STAGE instance both before and after the
evidence checks. No report or host-specific receipt is published.

This is an acceptance verification primitive, not a production
authorization or a signed OCI provenance mechanism. The separate production transaction described below retains the STAGE
lock across fresh preflight and execution, requires independent PROD
approval, and validates the actual predecessor. It never trusts a
previously printed verification result. The disposable rollout E2E now uses real
OpenSSH signatures and actual Docker restart/update operations to exercise
the mechanism with synthetic review reports. A full live acceptance matrix and actual operational cutover remain
outstanding.

## STAGE-gated production transaction (prepared, disabled)

The new root-only `production_rollout.py` uses the existing production
Compose project, network and named app_data volume; it changes only the
server container, not the Caddy or coturn services. It shares the existing
production `deploy/.deploy.lock` with production maintenance, and holds
the STAGE deployment lock for the entire transaction (lock order: STAGE,
then PROD). It refuses bootstrap, mutable image tags, a missing/stopped
predecessor, a different platform than the accepted STAGE instance,
unexpected mounts, a shared production volume or unresolved promotion.
A pre-existing local-image bootstrap must be reconciled in a separate
owner-approved maintenance procedure.

The deployment host is not provisioned by this repository. Before an
authorized cutover, inspect the actual production Compose project,
image.env, running image, mounts, default network, secret ownership,
available capacity, ingress/media and backup/recovery. Preserve them.
Do not infer these values from the lab. Prepare a private root-owned
`/etc/hypercord/production` directory (0700), containing:

- `target.json`: exactly `app_dir` (canonical absolute path of the existing
  installation), `project`, `network_id` (complete existing default bridge
  ID), and `configuration_digest` (the same reviewed sanitized configuration
  and allowed-difference manifest digest bound by STAGE).
- `registry/config.json`: independently provisioned read-only registry
  credentials, or an empty object for a public registry, under a private
  registry directory. Do not copy deployment credentials between contours.
- `reviewer-allowed-signers`: a separate approved OpenSSH reviewer trust
  policy, namespace `hypercord-production-promotion`. The PROD approval
  principal and actual signing key must be independent of the STAGE review;
  the verifier uses OpenSSH find-principals to reject overlap of the actual
  signing keys with the other review policy, including differently named
  principals or namespaces. Separate human custody still needs verification.

All control files are owner-only (0600). Existing production runtime files
must remain root-owned and non-writable by deployment accounts. The Firebase
and TURN bind files must not be world-readable; any group access must use
the approved runtime group IDs. The transaction binds private file
generations and observed runtime shape (mounts, network, isolation and
port configuration), without persisting secret values or hashes of
secret-bearing files. The reviewed policy digest itself is supplied from
operator custody; the code does not independently measure the full external
ingress, media, dependency, or signed-client acceptance matrix.

During an explicitly authorized cutover, install the reviewed root-owned
code into the trusted implementation directory with non-writable ancestors:
`production_rollout.py`, `stage_acceptance.py`, `candidate_evidence.py`,
`rollout.py`, `compose.vps.yml`, `remote-production.py`,
`operations_readiness.py`, `periodic_backup.py`, and `legacy-probe-only.sh`. Replace the old installed
`/usr/local/sbin/hypercord-deploy` with the exact reviewed
`legacy-probe-only.sh` (root-owned, executable), and remove or revoke any
other legacy mutating sudo rule or deployment credentials after checking
effective authorization. The probe-only replacement never contacts Docker,
even if historical workflows send a token. The production transaction
requires the installed legacy command bytes to match that replacement.
Set the private root-owned `deploy/promotion-only` marker in the existing
application directory to the exact text `stage-gated-v1` followed by a
newline only after this authorization check. The updated pre-cutover
legacy script also refuses any deployment when that marker exists. These
are cutover conditions, not actions performed by CI or the lab.

With an active accepted STAGE lease, the root operator prepares the exact
private subject using:

```sh
python3 production_rollout.py prepare <lease-id> <expected-prod-predecessor>
```

This writes `approval-subject.json` in the private control directory.
The independent PROD reviewer verifies that exact subject and evidence and
signs a private `approval.json` with schema 1, `subject` (the complete
object), `reviewer`, `issued_at`, and `expires_at` (UTC timestamps).
The expiry must not exceed the STAGE lease expiry or 24 hours after issue.
The detached signature is `approval.json.sig`; use the PROD namespace
above and retain the signing key in independent reviewer custody. Store
approval and evidence in private operator custody; do not upload them to
a public workflow or log. Removing the signed approval revokes a pending
promotion. Changes to trusted policy or the observed instance require a
new subject and approval.

The root operator CLI may invoke `promote` with the same lease and
predecessor. The new restricted `hypercord-prod-deploy` account may invoke
only the exact `remote-production.py` sudo command in isolated Python mode
using the corresponding public key line and sudoers example. It cannot
prepare, sign, revoke or recover state, choose a shell, or access DEV/STAGE
sudo commands. Its bounded JSON request includes the exact authenticated
candidate record, lease ID, expected predecessor and approved file SHA-256.
The host checks these against its signed custody and actual state, not just
a previously printed verification result.

The independent `production-promotion.yml` workflow is main-only,
explicitly disabled by default, and separate from the release build.
It accepts a completed Release run and attempt, not a user-selected image
tag or digest. It verifies the current candidate record and all three
Environment policies, repeats verification after protected approval, and
sends the exact candidate through the dedicated pinned-key SSH command.
The `production-promotion` Environment is provisioned with the two
independent authors as eligible reviewers, self-review and administrator
bypass disabled. Before activation, replace its observed protected-branch-only
policy with **Selected branches and tags** and exactly one `main` branch rule
(no tags), as required by the candidate verifier. Store the
dedicated `PROD_PROMOTION_HOST`, `PROD_PROMOTION_SSH_KEY`,
`PROD_PROMOTION_KNOWN_HOSTS`, `PROD_LEASE_ID`,
`PROD_EXPECTED_PREVIOUS`, and `PROD_APPROVAL_SHA256` only there. The latter
three identify the exact private approval. None is currently configured.
Keep the repository variable `AUTO_DEPLOY_ENABLED` absent (it is absent
at present). Only after owner-authorized cutover and operational
acceptance may the repository variable `PRODUCTION_PROMOTION_ENABLED=true`
enable dispatch; it is currently absent. No live VPS configuration is
changed by the environment provisioning.

Before mutation the transaction checks actual healthy PROD predecessor,
candidate platform/config/source, STAGE acceptance, the separate signed
PROD approval and exact approved configuration. Before stopping the server,
it validates the backup directory owner/mode, checks the configured production
`min_free_mib` threshold, pulls the digest-pinned backup utility and verifies
that image is present. It then rechecks STAGE, PROD and the independent
approval immediately before downtime. After stopping the exact predecessor
it creates and validates a private offline archive of the production volume
using the pinned backup utility, with no network and a read-only volume mount.
It rechecks both signed approvals and current STAGE/PROD identity after backup,
before candidate execution. It records
pending state durably before mutation. The candidate runs by immutable
digest without rebuild or Compose pull. It checks observed image, same
volume and runtime shape, actual health endpoint, and fresh signed
acceptance/approval before recording success.

Before production downtime, verify the canonical numeric `major.minor.patch`
OCI version labels of the exact observed predecessor image and accepted
candidate image. The candidate version must match its authenticated release
tag and must not be lower than the predecessor. Equal versions are allowed
only through the existing independent approval and exact digest checks; this
gate does not replace immutable alias checks. Missing, malformed or
nonrelease version labels require operator reconciliation before promotion.
This check is not a substitute for confirming the installed runtime version
and its database migration compatibility; it does not apply to pre-start
recovery of the exact prior container or authorize a downgrade rollback.

Before recording `ready`, the host must also obtain HTTP 200 from the
canonical production endpoint `https://hc.nexxrt.com/healthz` using normal
certificate verification, no redirects, a bounded response and timeout,
`ok: true` and the exact candidate version. The host checks the same
container identity again after the probe. A missing executable refuses
promotion before downtime. A failed public probe after candidate startup
uses the existing post-execution recovery fence; it never starts the
predecessor on potentially migrated data. The runner independently probes
the same endpoint before uploading publication evidence, and publication
requires that successful workflow step. A receipt retry rechecks public
health without modifying an already committed deployment on probe failure.
These checks confirm the HTTPS route and reported version, not the digest
of the HTTP responder, global reachability, WebSocket/media functionality,
or continuous service availability. Immutable image and approval checks
remain mandatory. The host requires `/usr/bin/curl` and a configured trusted
CA store. Disposable internal-network Docker fixtures omit the live probe;
the separate loopback TLS fixture tests the same verifier with real curl.

Production promotion uses a 40-minute monotonic work budget, followed by
at most 10 minutes for recovery within the 50-minute total host budget.
Docker and signature subprocess timeouts are capped by the remaining
budget. Archive validation and evidence hashing check it between chunks;
backup container creation/capture reserves three minutes of the work
budget for identity-checked cleanup. Recovery polling stops when its
reserve is exhausted and the recovery fence is persisted. The runner SSH
exchange has a 55-minute timeout, and the protected promotion job has a
130-minute timeout (including bounded preflight, retention copies,
the 55-minute SSH exchange and final receipt upload). The individual
preflight step ceilings total 60 minutes; the host step, independent HTTPS
probe and receipt upload are bounded to 57, one and five minutes respectively,
leaving seven minutes of job-level margin.
These limits are a provisional engineering budget, not measured VPS RTO.
Blocking filesystem I/O, daemon operations continuing after client exit,
network loss or runner termination can still defeat a wall-clock deadline;
never treat timeout as proof of completed rollback. The durable pending
or recovery-required record remains authoritative and requires reconciliation.

If a failure occurs before candidate execution, restart only the exact
previous container if its policy and identity remain compatible. A Docker
command refused by the work budget before subprocess creation is also a
pre-execution failure; the distinct recovery budget may restore the exact
predecessor. If the predecessor stop was submitted but did not return
successfully, preserve its original reference and a `recovery-required`
record with `recovery_reason: predecessor-stop-unconfirmed`. Do not infer
completion from a running, healthy or stopped observation, do not restart
it automatically, and do not capture a backup or start the candidate.
Operator reconciliation must establish completion of the outstanding stop
before recovery. This deliberately favors correctness over automatic
availability when the daemon's operation is uncertain. A subprocess timeout
or other uncertain candidate submission failure is not proof that the
candidate did not execute. Restarting the predecessor
changes its start timestamp; a retry requires a fresh approval subject.
Once the candidate may have executed, stop it and retain the candidate
image reference, archive and `recovery-required` record. Never restart
the old binary on potentially migrated state, automatically restore data,
or revive revoked authority. An abrupt termination can leave `pending`
state and uncertain actual runtime; operator reconciliation is required.
The state is private at `/etc/hypercord/production/promotion.json`.
Changes to a previously recorded ready/aborted runtime also require
operator reconciliation before the next promotion. Do not bypass these
guards by deleting state files. A failed stop requires immediate operator
recovery. Backup retention/pruning and off-host encrypted recovery remain
explicit operational policy; no new automatic pruning is introduced.

The disposable `production-rollout-e2e.py` uses actual Docker and the
production server Compose definition with only synthetic bind mounts,
no published SFU ports, an internal network and no Caddy/coturn service.
It exercises separate real signatures (including same-key aliases),
stale/invalid approvals, both locks, pre-start backup failure and
mid-backup approval revocation, actual immutable replacement, isolated
restore and SQLite verification, then a candidate that succeeds on STAGE
but mutates synthetic PROD data and fails. It verifies stopped candidate,
retained archive and recovery state, no old binary restart, and unchanged
DEV/STAGE. The test uses local image IDs instead of live GHCR pulls and
synthetic acceptance reports; it is required in CI and candidate runtime
jobs. The SSH-only lab separately verifies actual OpenSSH/sudo boundaries
without a Docker socket. No end-to-end live Release-to-VPS promotion,
external TLS/media/browser acceptance, production-schema migration or
production authority-continuity result is claimed. The separate final
publication gate and provenance checks are described below.

## Shared ingress (prepared, not activated)

Use one Caddy on the production Compose project and the existing 80/443
bindings and TLS/config volumes. The overlay attaches only Caddy to the
external `hypercord-dev_edge` and `hypercord-stage_edge` networks. It
preserves the production application and coturn service definitions. The
nonproduction service is named `nonprod-app`, not `server`, to avoid
ambiguous production DNS resolution; distinct upstream aliases select DEV
and STAGE.

Before applying anything on the VPS:

1. Inventory the actual production Compose project, installed Caddyfile,
   network subnets, published ports and available capacity.
2. Provision and record two independent **internal** bridge networks with
   explicit, non-overlapping IPv4/IPv6 CIDRs, after verifying the proposed
   ranges do not conflict with existing host or container routes. Set
   `NONPROD_EDGE_NETWORK` to the intended network. Never attach a
   nonproduction application to the production or other contour network.
3. Render a new file using `render-ingress.py --help` and the installed
   Caddyfile, three approved hostnames, every actual edge CIDR, and explicit
   team source CIDRs for DEV and STAGE. The renderer refuses a modified
   production Caddyfile, duplicate hostnames, overlapping edge CIDRs,
   unrestricted allowlists and allowlists overlapping the edge networks.
   The exact previous stock template is also accepted for migration to the
   current response-header hardening policy. The exact live VPS Caddyfile
   baseline (LF SHA-256 `4a53188681caf1c33199f9d1bb76c30116f7e4499445c44f50d50bb97186323b`;
   exact CRLF equivalent `a9bb0252c600ebed4225405a48ec97d3eee200a8b8c337b2e130373fd8f7eff8`)
   with its existing `gazenwagen.nexxrt.com` and `orch.nexxrt.com` site blocks
   is now supported by a dedicated fail-closed adapter; the renderer extracts
   and preserves those two non-HyperCord site blocks, injects the header
   stripping import into each, applies the same direct-peer edge-network
   denial before their original handlers, and appends them to the generated
   configuration alongside the hardened production, DEV, and STAGE routes.
   Configured contour hostnames must not collide with preserved sites.
   The original static/SPA and upstream routing is retained for other peers. Any change to
   that live baseline causes fail-closed refusal and requires a new review.
   The renderer hashes the exact input bytes before normalizing CRLF to LF for
   block extraction. Both enumerated byte identities are supported; mixed
   endings and all other changes are refused. This does not establish that the
   current installed file still matches either identity. **This adapter has not been applied to the live VPS.**
   A customized
   installed Caddyfile outside the explicitly accepted baselines requires a separately
   reviewed adapter.
4. Verify the generated configuration with the pinned Caddy image, the
   resolved Compose overlay, actual subnet identities and team access.
   The policy matches direct TCP peer addresses, not forwarded headers.
   An external CDN, load balancer or other proxy in front of Caddy is
   unsupported until its trust and source-IP contract is explicitly reviewed.
5. Apply only as an approved infrastructure cutover, with the original
   production project name and the exact installed base Compose file.
   Preserve the old configuration and plan rollback. The overlay must
   remain part of every subsequent Caddy reconciliation; the normal
   application release must not recreate Caddy. Re-render and revalidate
   before any edge-network replacement or address-policy change.

All three configured hostnames inherit the same response-header
hardening: strip explicit server/framework/proxy identifiers, including
`Server`, `X-Server`, `X-Powered-By` and `X-Nextjs-*`, without
removing functional or security headers. Explicit HTTP redirects and
Caddy-generated errors also use the filter. Upstream status codes and
API bodies are unchanged; this is disclosure reduction, not anonymous
software or a substitute for patching.

The shared proxy denies requests originating from either nonproduction edge
network, including requests to the production hostname. The DEV and STAGE
hostnames additionally require their respective team source IP ranges.
This is application-level isolation on a shared host, not isolation from
host administrators or a compromised shared proxy. Public DNS, actual
peer-address behavior, certificate issuance, WebSocket and full browser
flows still require live acceptance before enabling traffic.

## Media inventory and private acceptance lab

`media_plan.py` validates an explicit, non-secret inventory of the three
contours. It checks distinct TURN hostnames and realms, valid port numbers,
inclusive TURN relay ranges, collisions with both other contours and
reserved host services, and rejects duplicate JSON keys. It conservatively
reserves port numbers across both protocols, except a same-contour SFU TCP
and UDP mux may intentionally share one port number.

`tests/fixtures/media-plan.json` is a synthetic test inventory, **not an
approved live port allocation**. The production values in the fixture are
repository defaults, not observations of the live VPS. Before assigning
ports, collect actual production configuration and host service reservations
and review the real firewall, NAT, IPv4/IPv6 behavior and address space.

`compose.media-lab.yml` is an internal-only acceptance overlay, not a
public deployment. It starts a separate read-only Coturn instance in each
disposable project, with separate runtime config, TLS files and a private
media network. The application binds the assigned SFU UDP/TCP sockets
without enabling external NAT discovery. No host ports, production
certificate volumes or host network mode are used. The smoke test generates
synthetic secrets and self-signed certificates, verifies health and actual
socket bindings, sends five packets through each TURN UDP/TCP/TLS transport,
checks that allocated relay ports are within their respective ranges, and
verifies the cross-contour media network cannot reach the other app.
No public listeners are enabled.

Run locally on a trusted disposable Docker test host with the pinned
Coturn image already available:

```sh
python3 deploy/nonproduction/media_plan.py deploy/nonproduction/tests/fixtures/media-plan.json
python3 -m unittest discover -s deploy/nonproduction/tests -v
bash deploy/nonproduction/media-lab-smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
```

Local acceptance used the previous application image
`sha256:112a1c10a525ae49e51fd01741d2ef6d070841f7606514b6eda023e9751afab8`
and the pinned Coturn image. Both contour UDP/TCP/TLS relays passed 5/5
packets without loss. Real browser calls, cross-contour credential rejection,
public TLS/NAT, egress isolation and VPS resource acceptance remain open.
The CI job must rerun the lab with the candidate image.

TURN/SFU are **not configured for external media** in this foundation.
Plan distinct listener and relay port allocations on the shared IP and
verify the existing production listeners/firewall first. Use separate
TURN realms, secrets and certificate custody; do not reuse host-network
TURN defaults. Validate real relay, SFU, TLS and client calls before calling
STAGE production-like.

## Release candidate and accepted publication (prepared, disabled)

Release Please reserves the immutable Git version tag and unpublished draft. The
manager pins its own policy checkout to the canonical workflow commit and
verifies the clean checkout before invoking Release Please. It uses the
versioned GitHub workflow dispatch API (`2026-03-10`) to obtain the exact
returned run ID. It passes both the reserved source SHA and the observed
main workflow SHA, and checks the returned run's repository, workflow path,
branch, workflow SHA and initial attempt before and after waiting for success.
It does not discover a release run by scanning recent runs. Before dispatch,
the manager checks the authenticated current main ref against the reserved
commit; a known mismatch stops without sending a candidate dispatch. The
returned run ID is recorded for diagnosis even if subsequent admission fails.
The preflight is not atomic with dispatch, so the exact run identity checks
remain mandatory. The release validates its actual checkout, canonical tag
and supplied reservations before running reusable CI/Security jobs. An
explicit workflow reservation requires a source reservation. Manual dispatch
without reservations, or with only the previous optional source reservation,
retains the existing same-SHA policy. Admission supplies the selected source
commit/tree and trusted workflow commit/tree separately. All 17 reusable
jobs explicitly select their assigned identity: the static workflow audit
and SARIF severity gate check out the workflow commit; the Gitleaks and
YARA-X jobs check out trusted policy and verify a separate selected source
checkout for releases; the other 13 jobs check out the source commit. The release runtime acceptance job checks out
the workflow commit and verifies the actual image against the selected
source. Both CI OCI builds bind the revision label to the selected source
(or the event SHA for ordinary CI), recheck HEAD and tracked file integrity
before building, and require that revision in each required platform config
and the loaded local image before further tests. This is a revision metadata
check, not proof that generated or ignored build-context files are absent.
Android and Windows unsigned build jobs check out the source and
have no signing environment or signing secrets; fresh signing runners check
out the trusted workflow identity. Publication preparation also checks out
the workflow; the source SBOM and build jobs check out the source. OCI
alias resolution and registry publication also use trusted workflow checkouts.
Signing consumes only the same-run unsigned
artifact ID and SHA-256 from the build job, checks the raw archive digest,
and extracts only expected regular files into a fresh temporary directory.
Android uses pinned build-tools 36.0.0 to sign and verify the aligned APK
without running Gradle on the signing runner. Windows preserves its optional
unsigned behavior when both signing secrets are absent, refuses partial
configuration and requires Authenticode verification after signing. The
final attempt-qualified client artifact names and notice files are preserved.
Android bridge protocol v3 requires a compatible server web bundle. The
new bundle continues to support installed v2 APKs; new APKs use only the
origin-scoped asynchronous WebView message listener, with no origin-blind
native fallback. Upgrade the server before installing the new APK, including
for self-hosted deployments; the old web bundle is not a supported native
v3 peer. Preserve the server-first promotion/publication order. A WebView
without the required message listener has no native v3 authorization or
native WebAuthn enablement. The isolated device fixture tests the exact
transport and web adapter, not production FCM, Keystore, MediaStore or
passkey operations. JavaScript itself remains necessary for the embedded
application and is not disabled or exempted from CodeQL by this change.
Every such job checks the canonical release context, workflow/event SHA,
assigned commit/tree and clean tracked/nonignored worktree immediately after
checkout. Normal CI/Security events retain their original checkout (empty
release-only ref inputs) and skip the additional release guard. Hosted
nonrelease reusable and ordinary-push fixtures on Linux and Windows
verified these checkout semantics (runs 49013989309 and 49013989376).
For release scans, Gitleaks uses the trusted configuration and reviewed
historical baseline, refuses a source-controlled root ignore file, and
ignores inline suppressions. The existing public RFC 6238 test vector is
allowed only by exact rule, value and path. YARA-X invokes the trusted
scanner script and rules on the selected source root, without running a
source-provided scanner script. The direct-event checkout and inline
suppression behavior are preserved. The historical baseline includes one
exact synthetic loopback OCI fixture finding, not a general credential
exception. Security additionally requires an independent clean-source Trivy
vulnerability and misconfiguration gate before any dependency build scripts
can modify its workspace. The existing resolved-dependency scan and license
inventory remain required, and all source filesystem Trivy commands use
explicit scanner flags with implicit source configuration and ignore-file
loading disabled. The clean scan and dependency SBOM run as the runner UID,
mount source read-only and keep generated reports outside the checkout;
license inventory retains access to its resolved read-only dependency caches.
The release SBOM also disables implicit source policy. This adds a separate
clean-source scan to preserve independent evidence, not a replacement for
resolved-dependency coverage. Dependency and licence inventory jobs install
locked npm dependencies with lifecycle scripts disabled and development
packages explicitly included; the Web build/test job retains normal npm
installation. Both inventory jobs verify the selected HEAD and tracked file
integrity again after dependency resolution, before their Trivy scans.
Other dependency resolution and CodeQL jobs still run source build tools;
these checks are not a sandbox and do not authenticate generated inputs.
Their remaining execution isolation and historical source attribution
require separate migration.
The CodeQL severity gate requires the exact four language artifacts, valid
successful analysis metadata, and consistent rule references. It resolves
both driver rules and query-pack extension rules; malformed or unresolved
security metadata fails closed. Release artifact names are qualified by the
current run attempt and the download action requires matching archive
digests. Each release report also carries an exact schema-1 source identity
record with the selected source SHA/tree, workflow SHA/tree, run ID, attempt,
language, filename and SHA-256 of the unchanged SARIF bytes. The workflow-owned
producer rechecks HEAD, tree and tracked source integrity after analysis;
the gate requires the exact four report/identity pairs and independently
matches every field against admitted inputs. Missing, stale or mismatched
identity records fail closed. Partial release reruns without all four
current-attempt results are refused. Ordinary artifact names and format
are unchanged. CI logs report aggregate finding counts; detailed results
remain in the original SARIF artifacts. This verifies report custody and
consistency, not independently authenticated execution: the observed raw
CodeQL reports lack source-revision provenance metadata, and source build
tools still execute on the analyzer runner. All newly recognized high-severity findings must be
reviewed and resolved before promotion; no severity exception is introduced.
The current admission and all job guards still require the selected source
and workflow identities, including trees, to be equal. Remaining mixed
source/security policy, historical source admission and original OCI signer
custody for historical reuse still require coordinated migration; do not
remove that refusal.
Release admission validates version metadata using the trusted workflow's
version checker and exact selected commit/tree Git blobs. It materializes
only the required metadata and supported optional mirrors in a disposable
directory, without executing the selected source's checker or switching the
trusted checkout. Missing required metadata, non-regular blobs and mismatched
commit/tree/tag identities are refused. Historical trees predating the current
required version metadata are not compatible with this checker.
If main advances beyond the reserved tag, the release still fails closed.
Historical source support remains a separate protocol migration; never move
the immutable version tag or weaken the source/signer identity checks to retry it.
Source SBOM generation uses a separate read-only source checkout, a pinned
non-root Trivy container and no release Environment or signing/attestation
privileges. Publication preparation uses the trusted workflow checkout and
receives only the exact same-attempt SBOM artifact ID; the downloaded archive
and the expected CycloneDX file are verified by digest, selected source and
attempt before custody. The publication resolver requires the successful
producer and transfer steps. Older bundles without this evidence are not
eligible for client publication; retain their historical records and obtain
fresh evidence. The existing server-only promotion policy is unchanged.
The candidate build does not publish that draft, change rolling client tags,
or create stable OCI version/commit aliases. Release management waits for the
candidate pipeline only, not long-lived STAGE acceptance or final publication.
The Release workflow requires the draft tag to resolve to the dispatch SHA
tested by reusable CI and Security. A source-keyed candidate OCI tag allows
reuse without a rebuild; existing candidate/version/commit aliases must agree.
The registry may expose candidate bytes and the public repository's Actions
artifacts to authorized readers before final publication. This is a release
promotion gate, not a confidentiality or prerelease distribution boundary.

OCI candidate custody uses three jobs. `container-resolve` uses read-only
registry credentials to agree on all immutable aliases. `container-build`
uses no registry write, attestation, OIDC or release-secret permissions; it
exports a multiarch OCI archive with BuildKit provenance and SBOM only when
no immutable alias exists. The trusted `container-publish` runner checks
source/attempt, exact artifact ID and raw ZIP SHA-256, accepts only the
expected archive, verifies its bounded OCI descriptor graph (every blob
size/hash, exact index, two platforms and source/version labels, both
embedded provenance/SBOM manifests), and reconstructs a clean layout without
extracting archive paths or metadata. It scans the pinned regctl v0.12.0
transport using the existing HIGH/CRITICAL, ignore-unfixed Trivy policy
before registry authentication. It then imports the exact validated index
with read-only layout/credential mounts, without running the source Dockerfile
or image. The final index digest must match the original build digest. The
attempt tag must not exist, and all immutable aliases are checked again
against the plan. On reuse, the build steps are skipped, no archive is
accepted, and the original provenance is required. All transport steps
require the same workflow run attempt; use Re-run all jobs rather than
re-running only failed jobs after a partial attempt. The unsigned archive
has one-day retention and is not final publication evidence. The public
repository's Actions artifacts remain potentially visible to authorized
readers. No changes to the immutable candidate/lease/bundle schema.

After verifying index/platform content and source metadata, the trusted
publication job issues GitHub SLSA provenance and a separate signed
source-binding predicate for a newly built OCI digest, before the candidate
security scan. Both bind
the exact subject and original certificate invocation. The custom predicate
`https://github.com/Forexpuk/hypercord/attestations/release-source/v1` contains
schema 1, selected source SHA, workflow SHA, run invocation and artifact kind
(`oci` or `client-manifest`). The trusted producer checks the admitted commit
and its tree, workflow context and unchanged tracked checkout before issuance.
The commit itself fixes its tree; the current protocol still requires source
SHA equal to workflow SHA and does not authorize historical checkout.
Reused images are never re-attested as fresh builds. Both fresh and reused
digests must verify against the canonical repository, exact release source
SHA, main ref, exact signer workflow and signer SHA, both predicates, and
GitHub-hosted runner policy using `gh attestation verify`. Missing or
conflicting source-binding results for the required invocation refuse; old
images with only SLSA provenance are not grandfathered or re-attested.
A pre-existing immutable alias lacking this evidence requires operator
reconciliation, not an overwrite or fallback. For a fresh build, the verified certificate must
also identify the exact current release run and attempt. A reused digest
must retain its original provenance; its build invocation is not replaced
with the current acceptance run. Resolve the invocation only from verified
certificate results, requiring one distinct canonical invocation in the
returned set (not proof that no other attestation exists outside the CLI
lookup limit). Missing, malformed or conflicting returned identities refuse
reuse. Once recorded, downstream checks require that exact invocation;
there is no two-argument digest-only provenance fallback. An absent or
invalid fresh/reuse disposition refuses verification. Fresh builds are pushed only under a distinct
`candidate-<source-sha>-<run-id>-<attempt>` tag. The reusable
`candidate-verified-<source-sha>` tag is created only after provenance
verification, both amd64/arm64 vulnerability scans and permanent-alias
conflict checks. If a fresh build fails attestation or either scan before
creating any permanent alias, the next attempt builds under a distinct tag;
it never adopts or re-attests the failed attempt. The legacy
`candidate-<source-sha>` namespace from older workflow versions is ignored
and never consumed or overwritten. Keep failed attempt tags for diagnosis
under the registry retention policy. When any verified-candidate, version
or commit alias already exists, all existing aliases must agree. Reruns
reverify provenance and rescan their exact digest, even after a failed scan;
they do not rebuild or overwrite that digest. Reuse first discovers a unique
original invocation among successfully verified canonical hosted-workflow
SLSA responses, then reads that exact historical Actions attempt and its
complete job list, not the latest attempt. Its original publisher must have
completed source/platform identity checks, fresh source binding and both
attestations, provenance verification, both platform scans and verified
alias publication. The original run may have failed or been cancelled
later, but every required custody step must have succeeded. The discovered
workflow SHA comes from authenticated run metadata, and the final verifier
pins both signed predicates to that SHA, selected source and exact original
invocation. Discovery alone exports no accepted evidence. Until historical
admission is migrated, the original workflow SHA must still equal the
selected source. Missing original Actions metadata or ambiguity fails closed
and requires reconciliation; a retry must not rebuild or overwrite aliases. A persistent failure requires
operator reconciliation without changing immutable release aliases.
Do not edit registry aliases concurrently with the serialized release/promotion
workflows. The runtime lab and protected
DEV/STAGE/PROD jobs reverify provenance before consuming the digest. The host
operator path still relies on authenticated import of the candidate record
and trusted private custody; it does not independently query GitHub.

The existing client/CLI builds, SBOM, checksums, YARA-X and configured
VirusTotal hash checks prepare an exact bundle. Every component artifact is
named by the release attempt. `release-manifest.json` binds source, version,
run/attempt, OCI index digest, verified `oci_build_invocation` and every
expected asset's SHA-256 and size, including notes and checksums.
Candidate and client-manifest records now use schema 3. They explicitly
carry `source_sha` (selected source), `workflow_sha` (acceptance and client
manifest workflow), and `oci_build_workflow_sha` (original OCI build
workflow), separately from the original build invocation and acceptance
run/attempt. Authenticated Actions run/job metadata binds `workflow_sha`;
OCI verification pins the original build workflow SHA and invocation,
while client verification pins the acceptance workflow SHA and invocation.
The verifier requires both explicit source and workflow SHA arguments. Its
certificate checks pin the workflow SHA, and its custom predicate binds
both identities. No implicit workflow SHA fallback is accepted. Current
admission and host validation still require all three SHAs equal; the
verifier's ability to validate distinct signed SHAs does not authorize a
historical checkout. The signed STAGE lease covers the complete candidate
record, and promotion and retained publication evidence preserve that
record. The host relies on authenticated operator custody and signed
approval, not a local GitHub query. The outer lease, promotion and receipt
schemas are unchanged. Schema 1 and 2 candidate/bundle records are
historical evidence only, not current promotion authorization. Before installing this coordinated contract,
reconcile any in-flight acceptance, promotion or publication under the old
contract; preserve all old records and archives. Upgrade the runner and
root-owned host validator together before enabling deployment; obtain a new
verified schema 3 candidate, client manifest where applicable, and new
independent acceptance/approval rather than editing legacy records. Do not
activate until real hosted provenance compatibility is verified. The manifest and files are attested and
uploaded as `release-bundle-<run-id>-<attempt>`, retained for 30 days.
No missing, extra, symlinked or mismatched file is accepted. Partial reruns
that cannot retrieve all same-attempt artifacts require a complete retry;
a superseded release attempt also requires refreshed STAGE acceptance.
For STAGE review, obtain the exact authenticated bundle and verify its
manifest and client acceptance. Its manifest-file SHA-256 (with sha256:
prefix) is the private stage-policy `client_artifacts_digest`. The signed
PROD subject binds that digest and the successful host receipt returns it.

Before contacting PROD, the protected promotion job verifies the original
release attempt, retains its authenticated `candidate.json` and, when the
original client bundle job succeeded, downloads and verifies the exact
bundle, including its manifest provenance and all file digests. It uploads
`retained-candidate-<promotion-run-id>-<attempt>` and, when applicable,
`retained-bundle-<promotion-run-id>-<attempt>` with 90-day retention.
The GitHub API readback must confirm exact attempt/artifact identities and
at least 31 days remaining for each retained copy; otherwise no host request
is sent. A successful original bundle job with an expired or unavailable
bundle fails preflight rather than silently discarding the accepted files.
An unsuccessful client-bundle job still permits the independent server-only
path. The retained manifest digest, when present, is included in the host
request and must match the independently signed PROD subject before mutation
and on receipt retry. Both retention and client publication also require a
successfully verified SLSA and exact source-binding attestations for the
client manifest whose GitHub-issued certificate `runInvocationURI` matches
the original candidate release run and attempt. The manifest is verified
against both predicates before initial artifact custody, again before
promotion retention, and again before publication. The current
promotion/publication run, or a run identifier claimed only in the signed
predicate, is not a substitute. Missing or unsupported certificate
metadata refuses the client path. OCI reuse remains separate: the current
acceptance run need not be the original OCI build run. Update the installed gateway and rollout implementation
together with the workflow before activation; older gateways reject the new
optional request field. The runner verifies the returned digest as well.

The successful production-promotion runner uploads a small build-only
`release-promotion-<run-id>-<attempt>` record with 30-day retention, candidate
and accepted manifest identities, not host, lease, approval or container
identifiers. The retained copies cover that bounded retry window; this is
not an indefinite or off-host backup. Original authenticated run/job metadata,
latest-attempt checks, and retained files must still be available. Do not delete
those run records or their retained copies while publication is pending.
If the response or artifact upload is lost, the exact approved request can
reissue its ready receipt without rebuilding, restarting or backing up,
only while the original signed acceptance/approval remain valid and the
recorded production instance is unchanged. Expired approval, restart,
changed custody or another deployment requires operator reconciliation.

A separate main-only `release-publication.yml` workflow takes the completed
production promotion run/attempt, not a caller-provided digest. It verifies
authenticated latest successful promotion job and steps, exact small ZIP
checksum, retained candidate copy, original release run and runtime job
identity, and required Environment policies. Expiration of the original
candidate ZIP alone no longer blocks publication; superseded attempts or
missing original run/job metadata still fail closed.
It shares the production workflow concurrency group and refuses historical
evidence when a newer main promotion run exists, even if it failed.
This is evidence of a completed promotion, not continuous live monitoring
of out-of-band root actions. It rechecks after protected approval, then
requires the separate observation-only host verification described below.

**Current-instance publication authorization.** `publication_authorization.py`
checks the authenticated public promotion record against the current private
production state and actual healthy immutable image. For `maintenance-ready`,
it requires the successful latest snapshot, retained prior observation and
same-container restart linkage. It never accepts a historical receipt as a
fresh observation. An interrupted or failed maintenance record requires
operator reconciliation. Under the existing STAGE-then-PROD lock order it
checks the local instance and public HTTPS health, then rechecks the exact
private state and custody. A separate publication reviewer signs the exact
current subject using a dedicated private `publication-allowed-signers`
policy and the `hypercord-release-publication` SSH signature namespace.
The signing key must not overlap either STAGE or PROD promotion reviewer
policy. Authorizations are scoped to one publication workflow SHA, run,
attempt and purpose (`image-aliases` or `clients`), and expire within 30
minutes of issuance. Verification checks the expected approval SHA-256,
signature, current observation and expiry again; it does not deploy, restart,
restore or change promotion state. Prior STAGE acceptance need not remain
active for this separate review of an already completed deployment.

Before activation, the operator must install the trusted publication modules,
verify the separate restricted account and signer policy, and accept the
new SSH and sudo boundaries. The root operator establishes a persistent
publication hold for the exact authenticated promotion evidence, publication
workflow SHA, run and attempt, before preparing the two independent review
subjects. The hold has its own unique identity; removal and recreation do
not revive old signatures. It blocks the supported PROD promotion and
periodic maintenance entry points under their existing locks. Malformed or
unresolved hold state fences mutations. The observation-only SSH account
cannot establish or remove holds, prepare approvals, promote or restore.
Both protected publication jobs require a matching active hold and their
own signed subject immediately before the publication operation. A missing
or mismatched approval, host receipt, hold or SSH configuration fails closed.
The two jobs share one hold but have distinct approval digests and purposes.

Use a private copy (0600) of the independently authenticated schema-1
publication record, not unverified caller-provided GitHub metadata. The
operator uses the `hold` action of `publication_authorization.py` with the
record and exact publication invocation, then `prepare` separately for
`image-aliases` and `clients`. The independent reviewer signs each exact
private subject under the dedicated publication policy and namespace.
Supply the corresponding approval digests through the protected publication
Environment. Keep the hold until both jobs have completed and the operator
has independently reconciled any partial remote writes. Only the root
operator may release it using the `release-hold` action with the matching
invocation and explicit confirmation that external writes have stopped.
A timeout, cancellation, lost receipt or expired signature is not sufficient
confirmation. Never remove the hold simply to unblock maintenance.

The persistent hold fences cooperating mutation paths, not arbitrary root
operations, runtime crashes or other external publishers. A successful host
verification is a point-in-time observation, not an atomic transaction
across GitHub/GHCR writes. The local labs use synthetic publication evidence
and keys. Do not activate publication until the new root-owned modules,
restricted account, policies, host verification and operator reconciliation
procedure are independently reviewed, installed and accepted. No live
credentials or new account have been provisioned.

Server aliases and client publication are independently gated jobs. The
server job reverifies the signed OCI provenance and reserved Git tag, then
writes the immutable version and commit aliases without a rebuild. A missing
client bundle does not prevent server alias publication. The client job
selects the exact successful original prepare-publication job and the
retained bundle from the same authenticated promotion attempt; the pinned
download action fails on archive digest mismatch. Expiration of the original
bundle ZIP alone no longer blocks publication. It verifies the complete signed manifest and its provenance
before publication. The final publisher refuses a newer published stable
version or conflicting/stale rolling refs, uploads only missing exact draft
assets without overwriting existing stable files, verifies their hashes and
sizes via GitHub API, and publishes the versioned release before updating
rolling channels. The stable manifest is included as a release asset. Rolling
Git tags move atomically with exact old-ref leases; mutable rolling assets
may be replaced only under their known names, with readback verification.
GitHub Release assets, Git refs and registry tags are not a single atomic
transaction; retry only the same accepted evidence after partial publication. A failed GitHub asset upload can leave an empty `starter` placeholder.
The publisher checks the release identity and exact placeholder again before
removing only that known empty record, then verifies the completed assets.
Unexpected, nonempty or changed placeholders and incomplete published stable
releases are refused. Do not edit release assets manually or run another
publisher concurrently with this serialized workflow; the GitHub DELETE
endpoint does not offer a conditional asset-state check.
Unexpected stable bytes, immutable rolling releases or ambiguous state
require operator reconciliation, not automatic deletion. GHCR alias safety
relies on exclusive trusted publication writers and registry policy; the
registry API does not provide an atomic compare-and-swap for these tags.

The protected main-only `release-publication` Environment is provisioned
with independent author approval, self-review disabled and no administrator
bypass. Add only its scoped `RELEASE_PUBLICATION_TOKEN` write credential
and dedicated observation-only `PUBLICATION_SSH_KEY` and
`PUBLICATION_SSH_KNOWN_HOSTS` secrets, with `PUBLICATION_SSH_HOST` and
separate `PUBLICATION_IMAGE_APPROVAL_SHA256` and
`PUBLICATION_CLIENT_APPROVAL_SHA256` variables. Keep deployment keys out. `release-management` and `release-candidate` are
also provisioned as main-only environments. Add `RELEASE_MANAGEMENT_TOKEN`
for Release Please and a separate `RELEASE_DRAFT_READ_TOKEN` restricted to
Contents:read on this repository under an authorized draft reader (draft
listings require push access for the identity). Verify actual draft visibility
with the scoped credential; do not substitute the write token. Move optional
VirusTotal configuration to release-candidate. Revoke the old
`RELEASE_PLEASE_TOKEN`, check historic workflow reruns, tag/package write
permissions and effective secret scope before activation; repository changes
alone cannot revoke an existing credential or external writer. Keep
`AUTO_DEPLOY_ENABLED` absent. `RELEASE_PUBLICATION_ENABLED=true` is a
separate owner-authorized switch, absent by default. None of these secrets
or activation variables is currently configured.

The local registry E2E verifies absence of stable aliases during candidate
build/retry, exact multiarch digest publication and conflict refusal; real
local Git verifies atomic rolling refs and stale/newer ref denial. The
publication API tests use synthetic state, not actual GitHub release writes.
The current local gh CLI lacks attestation support. Real GitHub-hosted
nonrelease fixtures verified distinct checkout/workflow identities and signed
custom predicates (run 49011412969), then verified the dual-predicate script
through ordinary online lookup with isolated test signer/ref/predicate
identities (run 49012123186, gh 2.106.0). The explicit split-SHA verifier
also passed real online verification with historical source and distinct
workflow SHA on run 49013195490. All three fixtures used synthetic file
subjects, not real OCI or client release artifacts. Actual release issuance and
cryptographic verification still require a trusted main candidate run after
cutover; no live final publication is claimed. Disposable runner acceptance is not deployed
STAGE or real VPS/media/browser acceptance. Do not activate the draft as a
completed operational release system until the remaining live gates pass.

## Operational readiness and TLS observation (prepared, not installed)

The root-only `operations_readiness.py` is a private local post-cutover
observation, not a production admission or recovery command. Use the reviewed
root-owned implementation and the existing trusted target/control files.
It opens the existing deployment locks in shared nonblocking mode; missing
locks or records are not created, contention is reported as busy, and
pending/recovery-required records never become healthy merely because a
container responds. The bootstrap production instance is unobserved until
a trusted production record exists; do not fabricate one.

The existing app observation checks the expected container/image, mount,
network, runtime policy and start identity. The local health endpoint checks
a database query and distinguishes initialized from uninitialized. This is
not a full SQLite integrity check or authentication/media/transport test.
A restart that changes the recorded instance requires reconciliation.
The report includes restart count and configured container CPU/memory limits,
guest memory availability, CPU affinity count, one-minute load average,
and free MiB/percentage/inodes for Docker storage, verified data volumes and
backup locations. These are measurements, not a capacity acceptance or
container usage time series. Separate observations may refer to the same
filesystem; never sum their free space. Observations across contours are
not an atomic global snapshot.

Provision the private root-owned directory `/etc/hypercord/operations`
(0700) and its owner-only `readiness.json` (0600) after owner approval.
Its schema requires exactly these fields. The values below are illustrative
lab thresholds, not accepted VPS budgets or recovery objectives:

```json
{
  "schema": 1,
  "min_memory_available_mib": 128,
  "min_disk_free_mib": 1024,
  "min_disk_free_percent": 10,
  "min_inode_free_percent": 10,
  "max_backup_age_seconds": {
    "development": 86400,
    "staging": 86400,
    "production": 86400
  },
  "require_initialized": {
    "development": false,
    "staging": true,
    "production": true
  }
}
```

PROD initialization must be required. Choose actual limits, cadence and
recovery objectives using measured host/load/storage and approved policy.
A successful local health query does not make an uninitialized required
contour ready. Backup freshness uses the trusted record's conservative
capture timestamp recorded at the start of the offline archive, not file
mtime. Older records without the capture timestamp are reported as
age_unverified; do not infer historical capture time. A new archive or
mtime change cannot by itself prove a consistent snapshot. The observer
checks the recorded local archive's name, private permissions and age;
`--verify-backups` additionally reads its bytes and compares SHA-256.
That optional operation holds shared locks while reading the archives
and may delay a deployment, so schedule it separately from frequent
metadata observations. A local archive is not an off-host backup or a
successful restore drill.

```sh
python3 /opt/hypercord/nonproduction/operations_readiness.py
python3 /opt/hypercord/nonproduction/operations_readiness.py --verify-backups
```

Exit 0 means the explicitly selected local checks passed; exit 1 means
attention (including busy, unknown, missing, stale or failed conditions);
exit 2 means invalid/unavailable trusted configuration. JSON contains
fixed contour names, safe numeric measurements and statuses, not raw
Docker diagnostics, paths, digests, secret values or health response
payloads. It explicitly enumerates checks not assessed, including off-site
backup, restore drill, full database integrity, external HTTPS/TLS,
WebSocket, TURN/SFU and alert delivery. No automatic remediation, backup
generation or deletion is performed.

Use the separate root-only `tls_readiness.py` from an authorized probe
location. Its private `tls.json` requires schema 1, three distinct
approved canonical DNS hostnames under `hostnames` (development,
staging, production), and a positive `min_remaining_seconds` expiry
threshold up to 365 days. The CLI connects only to those approved names
on port 443, with system CA/hostname validation, SNI and TLS 1.2 minimum.
It reports remaining certificate lifetime, expiry threshold violation,
invalid certificate or connection failure, not certificate contents.
It does not verify HTTP application routing, WSS or media. An operator
must approve the probe vantage point and schedule; no TLS probing of
actual production hosts is performed by tests. Use an overall execution
timeout in the scheduler, including DNS resolution.

```sh
python3 /opt/hypercord/nonproduction/tls_readiness.py
```

Provision monitoring outside the application deployment identities.
Choose a bounded, nonoverlapping schedule and private log retention;
route exit 1/2, absent observations and repeated busy results to the
approved operator alerting channel. Treat missing monitor runs as
unknown, not healthy. A monitor on the single VPS cannot alert when that
VPS itself is unavailable; an independent approved external probe and
notification receiver are required. No schedule or alert destination is
configured by this change. Exercise actual notification delivery and
TLS renewal, full transport acceptance, and off-host backup/restore
with independently approved credentials before claiming those gates.

The new offline archive format is supported by the existing PROD
[off-site copy helper](../offsite-backup.md), requiring the exact recorded
SHA-256 before upload. This does not schedule consistent snapshots or
assign a recovery objective. The disposable production transaction E2E
checks actual three-contour observations, initialization, missing backup,
lock contention, archive tampering and recovery-required fencing.
Additional tests observe actual filesystem/memory thresholds and real
loopback TLS handshakes with a disposable CA. These tests use no live
operator credentials or VPS data.

## Periodic offline snapshots and retained recovery evidence (prepared, disabled)

The root-only `periodic_backup.py` is separate from deployment and accepts
one of development, staging or production. It is an opt-in maintenance
operation with planned application downtime, not an online backup.
It requires the trusted post-cutover deployment record and a healthy,
exactly observed instance. It cannot initialize an unrecorded application.
Only the existing container may be stopped and restarted; no replacement,
image pull, schema change, automatic restoration or volume recreation is
performed. A currently leased STAGE instance cannot be backed up this way,
because restarting it would invalidate acceptance.

The owner-approved private `/etc/hypercord/operations/backup-policy.json`
(schema 1) must have exactly the following shape. This example is disabled
for every contour; times, intervals and free-space floors are illustrative,
not approved downtime, capacity or RPO values.

```json
{
  "schema": 1,
  "contours": {
    "development": {
      "enabled": false,
      "start_utc": "01:00",
      "end_utc": "02:00",
      "min_remaining_seconds": 900,
      "min_interval_seconds": 86400,
      "min_free_mib": 1024
    },
    "staging": {
      "enabled": false,
      "start_utc": "02:00",
      "end_utc": "03:00",
      "min_remaining_seconds": 900,
      "min_interval_seconds": 86400,
      "min_free_mib": 1024
    },
    "production": {
      "enabled": false,
      "start_utc": "03:00",
      "end_utc": "04:00",
      "min_remaining_seconds": 900,
      "min_interval_seconds": 86400,
      "min_free_mib": 1024
    }
  }
}
```

All files remain owner-only and the directory root-owned. The operation
uses the existing per-target exclusive deployment lock and a separate
single-host periodic-capture lock. It refuses disabled or outside-window
starts, insufficient time before the window ends, insufficient free
space, too-recent periodic capture, unavailable pinned local backup
utility or changed runtime identity. These are admission checks, not a
guaranteed maximum downtime or reservation of sufficient disk space for
a growing archive. Measure actual archive size, I/O and runtime before
approving a schedule; allow for command timeouts, compression, validation
and restart, including operations that may exceed the window. No scheduler
is installed. Do not schedule simultaneous maintenance/deployment of other
contours without a separately verified resource budget.

```sh
python3 /opt/hypercord/nonproduction/periodic_backup.py development
python3 /opt/hypercord/nonproduction/periodic_backup.py staging
python3 /opt/hypercord/nonproduction/periodic_backup.py production
```

Before stopping, the operation records a private pending maintenance fence.
It requires a graceful stop of the exact old container and uses the existing
offline archive utility with no network, read-only data mount, and no
image pull. It checks archive contents and gzip integrity, records the
conservative capture timestamp and SHA-256, then restarts only that same
container and verifies its health and identity. The private snapshot record
under `snapshots/<snapshot-id>.json` binds contour, project, volume, digest,
source, image ID, previous and resumed instance times, archive identity,
outcome and elapsed maintenance time. For nonproduction it is stored in
the target directory, for PROD in the production control directory.
The current deployment record links the last successful periodic snapshot
separately from its existing rollback archive. Readiness verifies that
link before observing the archive. The minimum-interval admission does not
rely on that replaceable deployment record: it scans the retained, private
`snapshots/<snapshot-id>.json` history for the newest captured archive in
the selected contour. It therefore continues to enforce the interval after a
successful DEV, STAGE or PROD rollout replaces `deployment.json` or
`promotion.json`. Legacy deployment-record metadata is used only when no
snapshot history exists. Malformed or cross-contour history fails closed;
any recorded archive capture counts toward the interval even if the later
same-container restart did not complete successfully.

A capture failure attempts same-container recovery, but never marks the
failed capture successful. An unsuccessful restart leaves recovery-required
state and retains any captured bytes; an abrupt termination may leave
pending state. Further mutation requires operator reconciliation. A
successful restart changes the instance identity. DEV/STAGE receive
fresh deployment identity when restarted, and PROD becomes maintenance-ready
with a new observed start time; historical promotion receipts are not
reissued as current deployment evidence. A subsequent PROD promotion
requires a new subject and signed approval.

Subsequent rollouts preserve superseded private deployment records in
`deployment-history/<record-id>.json` before replacing the current record.
Periodic maintenance also preserves the complete prior deployment record
before writing its pending fence or stopping the application. The snapshot
and resulting deployment state link that record through
`prior_maintenance_record_id`. A failed history write or parent directory
sync refuses maintenance before downtime. The archived observation remains
historical evidence, not a fresh receipt, and does not permit publication
or deployment without the existing authorization checks.
Periodic snapshots and previously captured rollback archive bytes are not
pruned by this implementation. Retention of a record is not an immutable
registry pin, protection against out-of-band Docker/registry pruning,
or authorization to restore old authority. No automatic deletion or
retention-policy enforcement has been added. Before enabling cleanup,
review the full current/history/snapshot/lease reference graph, off-host
copies, restore evidence and retention authorization.

The disposable three-contour E2E restores each actual periodic archive
to a separate synthetic volume, verifies the restored SQLite bytes and
integrity/foreign-key checks, and boots the exact saved image with no
network or live configuration. It checks that prior records and archive
bytes survive later deployment and failure; it also exercises failure
after stopping, restart failure fencing, and unaffected neighbor contours.
The measured local restore durations are lab observations only, not
deployed RTO evidence. The test does not restore production identities
or prove revocation continuity. Actual off-host copy and recovery,
approved RPO/RTO, signed recovery records, scheduled operation and
artifact deletion guards remain separate operational acceptance work.

## Local verification

```sh
bash deploy/nonproduction/smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
bash deploy/nonproduction/vps-smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
python3 -m unittest discover -s deploy/nonproduction/tests -v
bash deploy/nonproduction/ingress-smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
terraform -chdir=infra/terraform/inventory fmt -check -recursive
terraform -chdir=infra/terraform/inventory init -backend=false -input=false
terraform -chdir=infra/terraform/inventory validate
terraform -chdir=infra/terraform/inventory test
python3 -m unittest discover -s infra/terraform/tests -p 'test_*.py'
python3 infra/terraform/tests/import-plan-e2e.py
```

Both local two-project smoke tests succeeded on a previously built image,
not the current commit. The VPS test also verified CPU/memory/PID limits,
non-root execution, no published HTTP ports, denied cross-network HTTP in
both directions, and data persistence after recreation. ShellCheck and Bash
syntax checks passed. CI run 48782161754 passed the original VPS and Terraform checks. The new
external-network VPS regression and three-instance HTTPS smoke passed
locally using the same previously built image; seven ingress/Compose
unit and configuration tests passed. The new CI revision must pass before
merge. No public ingress, browser/media acceptance or live provisioning
has been verified.
