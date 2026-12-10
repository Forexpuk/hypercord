# HyperCord infrastructure as code

## Recommendation

Adopt Terraform incrementally for cloud infrastructure and DNS, but do not
rewrite the current VPS configuration into Terraform in one operation. The
current host contains manually maintained SSH hardening, nftables, auditd,
Fail2ban, Docker, persistent volumes, TLS state, TURN configuration, and a
restricted deployment account. An incomplete import or an inaccurate resource
model can replace firewall rules, recreate the host, or detach persistent data.

## Ownership boundaries

Terraform should own resources provided by the VPS/cloud provider and DNS:

- VPS instance, image, region, CPU/RAM, disks, and attached volumes;
- public IPv4/IPv6 addresses, firewall/security-group rules, and DNS records;
- provider-side snapshots and backup policies where supported;
- network objects and future load balancers, if introduced.

Configuration management should own the guest OS baseline:

- SSHD policy and authorized-key deployment;
- nftables rules, Docker Engine configuration, auditd, Fail2ban;
- service users, sudoers, systemd units, and file ownership/modes;
- host monitoring and backup agents.

Docker Compose should continue to own the application runtime:

- HyperCord, Caddy, Coturn, container networks, and named volumes;
- immutable image digests and application rollout/rollback.

Do not manage the same setting from multiple systems. For example, choose one
owner for provider firewall rules and a separate, explicit owner for nftables
inside the guest. Keep application secrets out of Terraform state and Git.

## Migration phases

1. **Inventory and recovery:** record provider identity, instance ID, region,
   disks, IPs, DNS, firewall, snapshots, Docker volumes, TLS paths, and recovery
   procedures. Take and verify an out-of-band backup. Preserve current SSH
   access and console recovery.
2. **Read-only provider discovery:** write provider data sources and import
   existing resources into a remote backend with state locking and versioning.
   Review every planned action. The first plan must be a no-op; do not apply a
   plan that proposes instance replacement, disk recreation, IP reassignment,
   firewall broadening, or volume deletion.
3. **Provider resources:** manage only low-risk metadata/DNS first, then firewall
   and networking after a second operator review and out-of-band console access
   are confirmed. Import existing resources instead of recreating them.
4. **Guest configuration:** introduce Ansible or cloud-init for repeatable host
   hardening. Keep SSH changes staged with `sshd -t`, an alternate session,
   timed rollback, and a tested console recovery path. Never let a first IaC
   rollout remove the current administrative key or firewall path.
5. **Drift and lifecycle:** run scheduled read-only plans, alert on drift, pin
   provider/plugin versions, protect state, and require reviewed plans before
   apply. Destructive changes require explicit approval and a tested backup.

## Terraform state and secrets

Use an encrypted remote backend with access control, state versioning, and
locking. Terraform state can contain provider credentials and other sensitive
attributes even when variables are marked `sensitive`; do not treat that flag as
encryption. Use workload identity or short-lived provider credentials where
possible. Do not put `.env`, Firebase service-account JSON, TURN secrets, SSH
private keys, or TLS private keys into Terraform variables/resources/state.

## CI policy

- `terraform fmt -check`, `terraform validate`, and provider lock-file checks
  on pull requests.
- Static IaC scanning with Checkov or Trivy config; fail on critical/high
  misconfigurations after triage and an explicit baseline.
- Generate a plan only with read-only credentials for untrusted PRs.
- Never run `terraform apply` from fork PRs. Production apply requires protected
  GitHub Environment approval, trusted main/release ref, and a saved plan whose
  digest is reviewed.
- Keep state backend configuration and credentials outside the repository.

## Initial scope

Do not create a Terraform provider configuration until the VPS provider and
resource identifiers are confirmed. The current audit establishes the guest
configuration but does not identify enough provider-side resource metadata to
import the VPS safely. Start with a provider inventory and a no-op import plan.
