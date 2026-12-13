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

## Observed production inventory (2026-12-10)

The guest and public network can be identified, but the provider account and
resource IDs cannot yet be imported safely:

- Guest reports KVM/QEMU, Ubuntu 24.04, one vCPU (Intel Xeon Gold 6240R), 2 GiB
  RAM, a 25 GiB virtual disk, and no swap. Cloud-init reports `DataSourceNoCloud`
  seeded from `/dev/sr0`; there is no provider-specific instance metadata to
  identify an API endpoint or instance ID.
- Public RDAP identifies the address range as Hosting-VDS / SEBEK sp. z o.o.;
  routing currently originates from AS50340 (Selectel). The PTR/forward DNS
  hostname is `orch.nexxrt.com`. This is consistent with a Hosting-VDS VDS on
  Selectel infrastructure, but BGP transit and RDAP ownership do not prove that
  the customer has a direct Selectel Cloud Platform project.
- The observed guest size and CPU model are consistent with Hosting-VDS's
  published standard KVM VDS class. The exact product, service ID, account
  contract, region, snapshot IDs, and management API access still require
  confirmation in the Hosting-VDS customer panel or from support.
- `nexxrt.com` is delegated to NIC.RU nameservers. NIC.RU documents a DNS-hosting
  REST/XML API over HTTPS that requires an OAuth application registered under
  the relevant contract. No maintained native Terraform provider for NIC.RU
  DNS hosting was identified. HashiCorp's `dns` provider targets RFC 2136 / TSIG
  updates, so it is not a direct substitute for the documented NIC.RU REST API
  unless RFC 2136 support is separately confirmed for this zone.

Public references:

- [Hosting-VDS VDS catalog](https://my.hosting-vds.com/)
- [Hosting-VDS panel migration announcement](https://my.hosting-vds.com/announcements/)
- [RIPEstat network information](https://stat.ripe.net/data/network-info/data.json?resource=202.49.176.31)
- [NIC.RU DNS-hosting API](https://www.nic.ru/help/api-dns-hostinga_3643.html)
- [HashiCorp DNS provider](https://registry.terraform.io/providers/hashicorp/dns/latest/docs)

**Current decision:** do not configure the Selectel Terraform provider or create
an OpenStack/libvirt resource for this VM yet. First obtain the Hosting-VDS
service ID and confirm whether its new VDS panel exposes a supported API or
Terraform provider. If no provider API exists, keep VPS lifecycle management
in the provider panel and use Ansible for guest configuration; Terraform can
still manage only resources exposed by a separately confirmed provider API.

## Live read-only confirmation — 2026-12-12

A read-only SSH session to the existing production VPS succeeded after the server's ED25519 host key matched the previously pinned fingerprint. No secret values were read, no deployment was run and no production files, services, containers or data were changed.

- The guest confirms Ubuntu 24.04.3 LTS, 1 vCPU (Intel Xeon Gold 6240R), approximately 1.9 GiB RAM, a 25 GB root disk with limited free space, and no swap. This matches the published Hosting-VDS HVDS-2G profile. The provider publishes HVDS-8G at 4 vCPU / 8 GB RAM / 90 GB NVMe as a larger tier; this is a contingency tier, not an approved purchase or resize. The owner chose to retain the current tier and establish capacity through measured resource budgets and bounded acceptance tests. The provider states that plan scaling is available through its customer panel. See the [official VDS catalog](https://hosting-vds.com/) and [standard VDS plans](https://hosting-vds.com/vds-standart).
- The public RDAP name and hardware/resource match support Hosting-VDS as the service brand. The BGP origin ASN is not sufficient evidence of a direct Selectel customer account; do not select a Selectel Terraform provider based on ASN alone. Hosting-VDS announced a new VDS panel in September 2026, but no supported public Terraform provider or customer-facing infrastructure API was identified in the available official documentation. Confirm the service ID and API with the provider before writing provider resources. See the [panel migration announcement](https://my.hosting-vds.com/announcements/).
- The existing production services are active. Privileged container and host-state inventory is not yet complete; retain the current restricted deployment identity/forced-command design rather than granting general Docker access to an administrative login (Docker API access is effectively root).
- The existing production deployment state and the current STAGE deployment have not yet been fully reconciled against the new three-contour model. Preserve the existing production checkout, local configuration and persistent data until a privileged operator completes the inventory and a reviewed migration plan.
- Production backup verification and isolated restore acceptance remain unverified. Obtain the privileged service journal and root-only archive inventory before any deployment or promotion.

The observed host is not yet capacity-accepted for three contours. The inventory module must include the actual measured host capacity, current PROD/shared-service allocation, backup/log growth and explicit reserved headroom; passing static schema tests is not a capacity test. Detailed operational diagnostics and access-control state are intentionally kept out of this public repository.

## Initial scope

Do not create a Terraform provider configuration until the VPS provider and
resource identifiers are confirmed. The current audit establishes the guest
configuration but does not identify enough provider-side resource metadata to
import the VPS safely. Start with a provider inventory and a no-op import plan.

### Prepared single-VPS inventory and import admission

The existing provider-free `infra/terraform/inventory` module now requires
measured host capacity and explicit budgets for development, staging,
production, shared services and reserved headroom. It rejects CPU, memory
and disk over-allocation, missing contour/headroom budgets and malformed
values. CPU units are integer millicores and memory/disk units are MiB.
RAM budgets account for the full resident allocation (no swap assumption);
disk budgets are incremental data growth, backup and log allocations on
one observed storage filesystem. Existing bytes, including existing PROD
data, already reduce measured free space. Do not compare incremental disk
budgets with total disk size or add free space from different filesystems.
If Docker data and backup storage reside on separate filesystems, the
single-filesystem model is not sufficient: budget each filesystem
separately before proceeding. The returned DEV/STAGE limits are ceilings
for the entire contour, not automatic container limits; reserve the
contour's media and supporting-service share before assigning app limits.
Measure actual concurrent workload and enforce runtime limits separately.
Passing inventory validation is not capacity or performance acceptance.

The provider-free inventory is not a backend and does not create resources.
Logical state keys identify separate contour configuration; the one
existing VPS must be imported exactly once into the approved provider
state, not once per contour. Do not mix provider state with guest service
state or duplicate ownership across workspaces. Do not treat Docker
isolation as separate host failure domains.

Before an actual provider import, obtain owner-authorized read-only
provider account/project and resource identity evidence; check exact
resource addresses, import IDs and provider-observed state IDs, including
the existing host, disk, network and applicable DNS resources. Pin
the provider and commit its dependency lock file. Confirm backend
encryption in transit and at rest, separate read/write authorization,
versioning, locking and isolated recovery. Keep backend config and
credential material outside the repository. No actual provider or
remote backend is selected by this implementation.

The read-only `infra/terraform/check_import_plan.py` admission guard
requires Terraform 1.13.5 and its plan JSON format 1.2. It inspects a saved
plan with the actual Terraform CLI, without printing JSON or applying it.
A separately reviewed private manifest has this schema (synthetic example;
not a cloud resource configuration):

```json
{
  "schema": 1,
  "resources": [
    {
      "address": "terraform_data.existing",
      "provider": "terraform.io/builtin/terraform",
      "import_id": "synthetic-existing-id",
      "state_id": "synthetic-existing-id"
    }
  ]
}
```

The initial import phase permits only exact approved managed resources
whose before/after values and provider-observed ID agree, with no-op
actions and at least one exact approved import ID. Already-imported
approved resources may be present as no-ops. The verification phase
requires a complete non-applyable no-op with the same inventory and no
imports. Both phases reject resource mutations, address moves, deferred
operations, drift, data sources, unreviewed output changes, unresolved
checks, unknown values and a mismatched planned resource tree. Structured
provider import identities require explicit support before use; they are
not silently accepted. The initial import configuration should be narrow
and contain no unrelated data sources or outputs.

Generate a full, normally refreshed saved plan under an authorized
read-only provider identity, using the reviewed config, pinned provider
and approved initialized backend. Do not use targeted, refresh-only,
refresh-disabled, lock-disabled or overridden CLI arguments. Use a
private directory and restrictive umask; Terraform plans and state may
contain sensitive attributes. For example, from the approved Terraform
root, with the reviewed manifest already in private custody:

```sh
umask 077
terraform plan -input=false -out="$PRIVATE_DIR/baseline.tfplan"
python3 "$PRODUCT_ROOT/infra/terraform/check_import_plan.py" import \
  "$PRIVATE_DIR/baseline.tfplan" "$PRIVATE_DIR/baseline.review.json"
```

The result contains only counts and SHA-256 digests of the saved plan and
review manifest. It does not prove provider account ownership, backend
configuration, plan generation options, provider read-only behavior,
configuration/provisioner safety or actual resource identity beyond the
reviewed input. It is not a signature, approval or apply authorization.
The independently authorized operator must verify source/configuration,
provider/account/backend and actual recovery readiness; review the plan
digest and manifest digest in private custody, verify the exact saved
plan bytes again immediately before an authorized import, retain locking
and never substitute a fresh unreviewed plan. Do not save or publish
`terraform show -json` output. After authorized import, require a new
normally refreshed plan and run the guard in `verify` mode. Any proposed
change or drift requires separate review, not auto-apply or state editing.

CI exercises capacity validation and the admission guard with actual
Terraform 1.13.5 plans using the built-in terraform_data resource, an
isolated local backend and synthetic identifiers only. It applies the
disposable import, verifies the exact state and no-op, rejects actual
create/update/replace/delete/move/targeted/output changes, wrong IDs
and insecure review-file permissions, and checks real local state-lock
contention and stale saved-plan rejection. This does not test remote
backend locking, provider operations, real VPS import or recovery. Never
run Terraform apply on production or from an untrusted PR; the only
apply in this CI lab targets its own temporary built-in fixture.
