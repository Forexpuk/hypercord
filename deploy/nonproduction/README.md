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

The two nonproduction projects have independent bridge networks, persistent
data and runtime environment files. No host HTTP ports or host directories
are published by the application-only Compose file. The existing public
reverse proxy is the intended sole HTTP/TLS ingress; it must eventually join
both nonproduction edge networks, with distinct hostnames and upstream
aliases. DEV and STAGE access must be team-restricted before enabling ingress.
This change does not install routes, expose DNS, or open host ports.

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
  alias and CPU/memory limits. No production config is copied or loaded by
  default. Do not use this as a complete public deployment.
- `../../infra/terraform/inventory`: provider-free inventory validation,
  not resource provisioning. One host identity is required; logical network,
  state keys and hostnames must be distinct.

For actual deployment, keep separate root-owned config directories and
deployment identities. Provision independent setup/TURN/session/provider
credentials and synthetic data; do not copy production data or secrets.
Use a trusted workflow and environment-specific authorization. The current
production forced-command deployment must not be reused unchanged for DEV
or STAGE: image authorization, locks, paths, backup and rollback scopes
require explicit separation.

Before activating public ingress, review the existing Caddy installation
and TLS/cookie origins. Attach the proxy only to each intended edge network,
without connecting applications directly to the other project's network.
Verify TLS, WebSocket, denied cross-environment access and persistence.

TURN/SFU are **not configured for external media** in this foundation.
Plan distinct listener and relay port allocations on the shared IP and
verify the existing production listeners/firewall first. Use separate
TURN realms, secrets and certificate custody; do not reuse host-network
TURN defaults. Validate real relay, SFU, TLS and client calls before calling
STAGE production-like.

## Local verification

```sh
bash deploy/nonproduction/smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
bash deploy/nonproduction/vps-smoke.sh "$(docker image inspect hypercord:ci --format '{{.Id}}')"
cd infra/terraform/inventory
terraform fmt -check -recursive
terraform init -backend=false -input=false
terraform validate
terraform test
```

Both local two-project smoke tests succeeded on a previously built image,
not the current commit. The VPS test also verified CPU/memory/PID limits,
non-root execution, no published HTTP ports, denied cross-network HTTP in
both directions, and data persistence after recreation. ShellCheck and Bash
syntax checks passed. CI reruns the VPS test against its own built image.
Terraform execution remains unverified locally: no binary was available and
the release download timed out. The CI job must pass before merge. Neither
public ingress nor browser/media acceptance has been verified.
