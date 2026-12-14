# HyperCord production deployment

## Design

Production images are built for `linux/amd64` and `linux/arm64`, then scanned separately for both platforms by `release.yml` only after the required CI and Security workflows pass. Images are published to the private GitHub Container Registry package `ghcr.io/nexxrt/hypercord` with a release tag and a commit tag. The server is deployed by the immutable multi-platform index digest (`ghcr.io/nexxrt/hypercord@sha256:...`), never by `latest`; Docker selects the matching platform on the production host. 32-bit ARM and other architectures are not currently supported.

The release workflow invokes a dedicated SSH forced command. A host-side `flock` lock prevents overlapping deployments. It sends the short-lived job `GITHUB_TOKEN` over SSH stdin; the server uses it to authenticate to GHCR, pulls the image, backs up the stopped `/data` volume, starts the new image, and waits for the container health check. If the new image does not become healthy, the script restores the previous image reference and restarts it. The token is not written to disk or passed in command-line arguments. The forced command accepts normal GitHub actors and the exact `[bot]` suffix used by `github-actions[bot]` on automated workflow dispatches.


Every target server image must declare two OCI capabilities before the current service can be stopped: `org.hypercord.bundle-revision-guard` with an integer value of at least `2`, and `org.hypercord.offline-migrations` with an integer value of at least `1`. The first declares generation-bound bundle CAS support; the second declares support for the offline `--migrate-only` command. The deploy script checks both labels on the new image before downtime. Automatic rollback requires only the bundle-guard capability on the previous image; a rollback image is not required to support offline migrations because it is restarted normally, not used for migration. If the previous image is too old to enforce generation-bound bundle CAS, the script removes the failed container and leaves the service stopped rather than exposing encrypted key-bundle writes to a rollback image that can bypass the guard. On the first upgrade from an older image, a failed rollout therefore requires operator recovery with a CAS-capable image; this is intentional fail-closed behavior.

This deliberately does not use Watchtower or an unauthenticated webhook listener. A container must not update merely because a mutable tag changed.

Only the HyperCord `server` image is rolled out automatically after a release. Caddy and coturn are infrastructure services: Dependabot creates reviewed PRs for their image-reference updates, but the production Compose file and those services are not silently replaced during an application release. Apply Caddy/coturn image updates as a separate reviewed infrastructure change, preserving TLS and TURN state. The one-time copied Compose file is not automatically overwritten by the deployment command.

## Required server layout

The default is `/opt/hypercord`; adjust `/etc/hypercord-deploy.conf` if the existing installation uses another path.

```text
/opt/hypercord/
  .env                         # application/runtime secrets; never in Git
  firebase-sa.json             # Firebase service account; never in Git
  deploy/
    docker-compose.yml         # copied from this repository during initial setup
    Caddyfile                  # server-specific TLS/reverse-proxy configuration
    coturn/turnserver.conf     # server-specific TURN configuration
    image.env                  # current GHCR image reference; generated, not committed
  backups/                     # offline data-volume backups, mode 0700
```

The Compose project name defaults to `deploy`, matching the existing README procedure (`cd deploy && docker compose ...`). **Before migration, inspect `docker compose ls`, the existing server container and its named volumes.** Set `HYPERCORD_COMPOSE_PROJECT` to the current project name. Changing it creates different named volumes and can make existing data appear to be missing.

The application directory, runtime secrets and Compose files remain root-owned. Keep `.env` owned by `root:root` with mode `0600`; keep `firebase-sa.json` owned by `root:10001` with mode `0440`, so only root and the server's supplementary application group can read it. The server process runs as UID/GID 10001. The hypercord-deploy account has a locked password, no writable home or SSH configuration, no Docker-group membership and no direct Docker socket access. Its only SSH key is root-owned and forces one exact sudo -n /usr/local/sbin/hypercord-deploy command. A sudoers rule permits only that root-owned script with no arguments and preserves only SSH_ORIGINAL_COMMAND; do not grant general sudo or add the account to docker.

Open the production firewall ports used by the stack: `80/tcp`, `443/tcp`, `3478/tcp+udp`, `5349/tcp`, and `49160-49200/udp`. Keep any existing host-specific firewall restrictions; do not expose the Docker API.

## Quick one-line server bootstrap

For a fresh Ubuntu/Debian VPS with Docker Engine + Docker Compose v2 installed:

```bash
curl -fsSL https://raw.githubusercontent.com/Forexpuk/hypercord/main/scripts/install-server.sh | sudo HYPERCORD_DOMAIN=hc.example.com bash
```

The installer fetches Compose/Caddy/coturn configs over HTTPS, generates a random `TURN_SECRET` into mode `0600` `.env` (preserving any existing `.env`), renders the secret and realm into `deploy/coturn/turnserver.conf` as `root:65533` mode `0440`, pulls the release image, starts the stack, and verifies `/healthz`. Compose passes Coturn only the config path and PID-file path; the shared secret is never included in the Coturn process arguments or Docker `Config.Cmd`. The HyperCord server still receives `TURN_SECRET` through its protected `.env` because it must mint time-limited TURN credentials.

### Optional read-only SSH failure counter (Tamagotchi monitor)

To show failed host SSH authentication attempts (since boot / total) in the Tamagotchi Server Monitor without giving the container root privileges, `deploy/docker-compose.yml` mounts `${SSH_HOST_LOG_DIR:-/var/log}` read-only at `/host-log:ro` and adds supplementary group `${HOST_ADM_GID:-4}` (`adm` on Ubuntu/Debian, matching `0640 root:adm` on `/var/log/auth.log`). The server automatically probes `/host-log/auth.log`, `/host-log/secure`, and `/data/ssh-failed-count.json` (an optional JSON fallback `{"since_boot": N, "total": M}` for systemd-journald-only hosts), or an explicit `SSH_AUTH_LOG_PATH`. When unmounted or unreadable, the server reports `ssh_log_available: false` and `0` safely.

### Optional embedded Go-SFU UDP / NAT tuning

For multi-user voice channels over the embedded Pion Go-SFU, the server uses `BundlePolicyMaxBundle`, IPv4 UDP/TCP transport, and dynamic coturn TURN (UDP/TCP/TLS) relay automatically. For direct single-port UDP media without TURN relay, you may optionally set `SFU_UDP_PORT` (single-port `ICEUDPMux`) or `SFU_UDP_MIN_PORT` / `SFU_UDP_MAX_PORT` and `SFU_NAT_1TO1_IP` (or `SFU_TURN_HOST` to override the TURN hostname used by the server container) in `.env`.

### TLS 1.3 PQC & strict CSP

`deploy/Caddyfile` enforces TLS 1.2–1.3 with `x25519mlkem768` post-quantum hybrid key exchange, HSTS, `Referrer-Policy`, `Permissions-Policy`, and strict `Content-Security-Policy` headers matching the Go backend.

### Existing Coturn installations: remove the command-line secret

The production Compose file is intentionally copied once and is not overwritten by normal application deployments. Existing installations must therefore migrate separately after updating to this release. Run the following from a trusted checkout of this repository, or copy the renderer, migration, and rotation scripts into the same directory on the VPS; each script resolves its companion scripts relative to its own location. First inspect without changing anything:

```bash
sudo bash deploy/migrate-turn-secret.sh --check /opt/hypercord
```

Then, during a maintenance window, apply the file migration and recreate only Coturn:

```bash
sudo bash deploy/migrate-turn-secret.sh --apply --restart /opt/hypercord
```

The script creates a root-only backup of the current Compose and Coturn config, preserves the existing TURN secret, writes it into `turnserver.conf`, normalizes the relay range to the host firewall allowlist (`49160-49200/udp`), removes both the secret and redundant realm from Compose arguments, validates the resolved Compose config, and optionally recreates Coturn. Recreating Coturn interrupts active TURN relay sessions. The migration does **not** rotate the existing secret. After migration succeeds, run the separate rotation preflight and schedule a maintenance window:

```bash
sudo bash deploy/rotate-turn-secret.sh --check /opt/hypercord
sudo bash deploy/rotate-turn-secret.sh --apply --restart /opt/hypercord
```

The rotation script generates a fresh 256-bit secret internally, updates `.env` and `turnserver.conf` without putting the value in argv or logs, creates a root-only rollback backup, and recreates only the HyperCord server and Coturn containers without pulling a new image. Both scripts read the same optional root-owned `/etc/hypercord-deploy.conf` as `remote-deploy.sh`, including `HYPERCORD_DEPLOY_DIR` and `HYPERCORD_COMPOSE_PROJECT`; an explicit `INSTALL_DIR` argument overrides the configured directory. They acquire the production `.deploy.lock` before the shared `.turn-secret-operation.lock`, serializing credential changes against image deployments and against each other. Before changing files, rotation resolves both configured Compose image references and refuses to proceed unless they still resolve to the exact image IDs of the running server and Coturn containers. It verifies server health, the new server environment, Coturn's running state, and the absence of TURN credentials from Coturn argv/environment. If the replacement server fails its health check, it restores the previous files, recreates Coturn before HyperCord, and verifies the original image IDs, Coturn runtime, server environment, and server health. Failures before service restart do not bounce the still-running production containers. If rollback verification itself fails, the script emits an explicit warning requiring manual inspection. Rotation invalidates existing TURN credentials and interrupts active TURN relay sessions. Do not paste secrets into shell commands or tickets.

The relay allocation range is `49160-49200/udp`, matching the host firewall allowlist. Coturn must not allocate ports outside that range. The `max-port` setting is tested against this documented firewall range.

### coturn runtime hardening

The pinned coturn image runs as its existing non-root user with a read-only root filesystem and `no-new-privileges`. All capabilities are dropped except `NET_BIND_SERVICE` in the bounding set: dropping that capability as well prevents the pinned binary from starting. The running process has no effective capabilities. `/tmp` is a restricted tmpfs used for its PID file; the image-provided `/var/lib/coturn` volume, host networking, TURN ports and read-only certificate mount are unchanged.

`bash deploy/tests/coturn-hardening.test.sh` verifies the resolved Compose profile and actual authenticated UDP, TCP and TLS TURN relay traffic with disposable credentials and certificates on an internal Docker network. DTLS is not enabled by the existing configuration. The test does not validate production certificate permissions, public network routing or client calls; check these before and after a separately reviewed infrastructure rollout.

### Caddy runtime hardening

Caddy uses a read-only root filesystem, `no-new-privileges`, and only `NET_BIND_SERVICE` for privileged HTTP/HTTPS ports. A restricted `/tmp` tmpfs is available; `/data` and `/config` remain writable named volumes. The existing image UID is deliberately unchanged to preserve access to existing TLS keys and configuration; migration to a non-root UID requires separate ownership and certificate-access checks.

`bash deploy/tests/caddy-hardening.test.sh` verifies the resolved Compose profile, local-CA HTTPS, TLS 1.2/1.3, HTTP/2 reverse proxying, security headers, HTTP redirect, certificate persistence across container recreation, and configuration reload in an isolated Docker network. Public ACME issuance/renewal, external routing and application WebSocket/voice flows require separate rollout checks.

## Database restore and revision invalidation

A restored database can roll `bundle_revision` backwards even when its SQLite CAS triggers are present. After restoring the `/data` volume, keep the application service stopped and run the maintenance command with a CAS-aware image before starting the service. Use the same Compose project and named `app_data` volume as the deployment; do not start an older image against a restored pre-CAS database.

```bash
cd /path/to/hypercord/deploy
# Use the currently approved CAS-aware image and the existing Compose project name.
: "${COMPOSE_PROJECT_NAME:?set the existing Compose project name}"
docker compose --project-name "$COMPOSE_PROJECT_NAME" --env-file image.env --file docker-compose.yml \
  run --rm --no-deps --entrypoint /app/hypercord-server server \
  --invalidate-bundle-revisions-after-restore
```

The command refuses to create or initialize a missing or empty `hypercord.db`. It runs the normal schema migration first (which repairs a missing/altered CAS guard, advances pre-guard revisions, rotates the restore generation, and installs the TOTP reset-code format guard), then performs an additional revision increment and generation rotation for every account. It exits before starting HTTP listeners. Only after it succeeds may the normal server service be started. Keep the restored backup and pre-restore volume until application-level recovery checks pass.

## One-time server setup

1. Install Docker Engine, the Docker Compose v2 plugin and `flock` (provided by `util-linux`). Confirm `docker compose version` and `flock --version` work.
2. Create the deployment directory and copy the production Compose/Caddy/coturn files plus `render-coturn-config.sh`, `migrate-turn-secret.sh`, and `rotate-turn-secret.sh` from the approved release. Preserve the current `.env`, `firebase-sa.json`, Docker Compose project name and named volumes. Before starting the updated server, enforce the runtime-file ownership contract (the container runs as UID/GID 10001):

   ```bash
   sudo chown root:root /opt/hypercord/.env
   sudo chmod 0600 /opt/hypercord/.env
   sudo chown root:10001 /opt/hypercord/firebase-sa.json
   sudo chmod 0440 /opt/hypercord/firebase-sa.json
   sudo bash deploy/render-coturn-config.sh /opt/hypercord/.env /opt/hypercord/deploy/coturn/turnserver.conf
   sudo chown root:65533 /opt/hypercord/deploy/coturn/turnserver.conf
   sudo chmod 0440 /opt/hypercord/deploy/coturn/turnserver.conf
   ```
3. Do not create image.env manually for the first deployment. The root-owned deployment script writes a pending image environment file for validation and pull, leaving the active rollback reference untouched until the offline data backup has been created and verified. Existing image.env values must be either an immutable ghcr.io/nexxrt/hypercord@sha256:<64 lowercase hex> digest or the exact local bootstrap rollback tag.
4. The first automated deployment can migrate the existing locally built server without a manual container recreation. Before stopping it, the script reads the running container immutable image config ID, creates hypercord-local:rollback-<full 64-hex image ID>, and verifies that the tag resolves to the same ID. It then stops only server, backs up and validates the existing /data volume archive, switches to the scanned GHCR digest, and health-checks the new container. If rollout fails, it restores the local image tag and restarts the previous server. Caddy, coturn, the Compose project, and the existing named volume are not recreated. Verify /healthz, login, messaging, uploads and calls after the first rollout.

For every deployment that finds an existing `/data` volume, `remote-deploy.sh` now runs `/app/hypercord-server --migrate-only` in a one-off container after the verified offline backup and before starting the new server. This applies startup schema migrations without opening HTTP, WebSocket, push or MCP listeners. Before stopping the old server, the script verifies through a read-only volume mount that `hypercord.db` is a non-empty regular file; a missing, empty, or symlinked database aborts deployment without downtime. The migration-only command independently refuses to create a missing or empty database. The target image must declare offline migration capability `org.hypercord.offline-migrations >= 1`; the deploy script rejects unsupported target images before downtime. This label is not required on the previous image used for rollback. The TOTP migration clears active legacy reset codes that are not exactly eight decimal digits and installs persistent SQLite write guards; those guards survive application-only rollback, so an older image cannot issue new six-digit reset codes. Older login handlers can still consume an eight-digit reset code issued by the new image. If any database backup is restored, do not use `--migrate-only` as the restore step; run `--invalidate-bundle-revisions-after-restore` with a current CAS-aware image before restarting the service. The existing `--invalidate-bundle-revisions-after-restore` maintenance command also refuses a missing or empty database, runs the startup migrations, and only then invalidates bundle snapshots.
5. Install the deployment command and the exact sudoers rule as root.

   Install the script and validate the sudoers file:

   ```bash
   sudo install -o root -g root -m 0755 deploy/remote-deploy.sh /usr/local/sbin/hypercord-deploy
   sudo visudo -cf deploy/hypercord-deploy.sudoers
   sudo install -o root -g root -m 0440 deploy/hypercord-deploy.sudoers /etc/sudoers.d/hypercord-deploy
   sudo visudo -cf /etc/sudoers.d/hypercord-deploy
   ```

   The sudoers rule must remain exact: no wildcard arguments, shell, editor, Docker binary or general root command. The script and optional /etc/hypercord-deploy.conf must be root-owned and not writable by hypercord-deploy. The config file is optional; defaults are /opt/hypercord, Compose project deploy and 14-day backup retention.

6. Create a dedicated ED25519 SSH key only for GitHub Actions. Disable password and keyboard-interactive SSH authentication and require public-key authentication. Keep the account password unusable: if the host's PAM/sshd refuses public-key login for a locked shadow entry, set a generated high-entropy password hash that is never retained; never assign a human-known password. Make /home/hypercord-deploy and .ssh root-owned and not writable by the account; keep shell startup files root-owned as well. On hosts where sshd reads authorized_keys with the target account's group permissions, use /home/hypercord-deploy as root:root 0755, .ssh as root:hypercord-deploy 0710, and authorized_keys as root:hypercord-deploy 0640. Verify the account can read the key but cannot write it; root:root 0700/0600 can prevent sshd from opening the file on such hosts. Install exactly one public key in the root-owned authorized_keys file using the restriction in deploy/authorized_keys.example:

   ```text
   command="/usr/bin/sudo -n /usr/local/sbin/hypercord-deploy",restrict ssh-ed25519 AAAA... hypercord-github-actions
   ```

   Do not reuse a personal SSH key. Do not add hypercord-deploy to the docker group. The Defaults:hypercord-deploy env_keep rule passes sshd original command to the root script; the forced command itself cannot be overridden by the client. Do not permit shell, PTY, agent forwarding, X11 forwarding or port forwarding. Verify that shell requests are rejected, invalid deploy commands fail before reading stdin, and a valid command reaches the script but fails safely when no ephemeral GHCR token is provided.

7. Record the server's SSH host public key out-of-band. Do not use `ssh-keyscan` as the trust source in CI. Put the verified known-hosts line into the GitHub Environment secret.

## GitHub configuration

The existing `production` Environment is restricted to `v*` tags. Keep the following four secrets in that Environment only; do not add them at repository scope. GitHub currently lists all four secret names. The manually dispatched `Production SSH smoke` workflow can validate them against a valid release tag while automatic deployment is disabled. The release workflow repeats the same no-token SSH check as a prerequisite whenever automatic deployment is enabled:

- `PRODUCTION_HOST` — DNS name or IPv4 address, without a port.
- `PRODUCTION_USER` — restricted deployment account.
- `PRODUCTION_SSH_PRIVATE_KEY` — dedicated private key corresponding to the forced-command public key; no passphrase.
- `PRODUCTION_SSH_KNOWN_HOSTS` — previously verified host key line(s), not output blindly copied from `ssh-keyscan`.

Keep the repository-level Actions variable `AUTO_DEPLOY_ENABLED` absent until the restricted SSH smoke test has passed on a valid Release Please `v*` tag and the owner explicitly authorizes the first production rollout. After a valid tag exists, run `gh workflow run production-smoke.yml --ref vX.Y.Z` (replace the ref with the exact existing release tag). The smoke test sends no GHCR token and requires the forced command to reject before creating a deployment lock, calling Docker, backing up data or changing the image. The first eligible deployment performs the one-time local-image rollback bootstrap and offline volume backup automatically. The deployment job remains skipped by default. Keep this switch at repository level because GitHub evaluates a job-level `if` before the runner declares its Environment; Environment-level variables are not available at that point.

The deployment job uses the short-lived `GITHUB_TOKEN` with `packages: read` to pull the private GHCR package. The package must grant access to this repository. No long-lived GHCR PAT is stored on the server.

## Release flow

Release Please automation is opt-in and runs only in the canonical upstream repository `Forexpuk/hypercord`; forks never run this publisher. The workflow checks the repository-tracked marker `.github/release-management.enabled` on `main`. If the file is absent, release management is disabled. To enable it, add a regular file containing exactly `true` and merge that change to `main`. To disable it, remove the file or change its content to exactly `false`. Uppercase, mixed-case, whitespace-padded, malformed, or symlinked markers fail closed.

The lightweight policy job checks the tracked marker on canonical pushes and manual `workflow_dispatch` runs. It deliberately does not use Actions `vars`: organization-level variables can be inherited by repositories, so they are not a repository-local authorization boundary. This small policy job intentionally uses a read-only runner on each canonical run; it does not hold the release concurrency lock or receive write permissions. After acquiring the release concurrency lock, the manager fetches `main` again and revalidates the marker immediately before invoking Release Please. A queued job therefore does not publish after the marker has been removed or disabled.

When enabled, configure `RELEASE_PLEASE_TOKEN` as a secret in the `release-management` GitHub Environment. The workflow fails closed if the credential is missing. Do not substitute the default `GITHUB_TOKEN`: events created with it generally do not trigger follow-on workflow runs. See [GitHub's GITHUB_TOKEN documentation](https://docs.github.com/en/actions/concepts/security/github_token).

1. A stable vMAJOR.MINOR.PATCH tag must point to a commit already merged into main and match the pending Release Please draft.
2. CI and Security must pass for the exact release commit. The server image build does not depend on Android signing or Windows packaging jobs.
3. The image is pushed to GHCR with BuildKit SBOM/provenance metadata and scanned for both supported platforms. The workflow passes the immutable digest to the production job.
4. Before enabling automatic deployment, manually run `production-smoke.yml` against an existing valid `v*` tag. It validates the release ref and runs the no-token SSH probe in the `production` Environment without publishing artifacts or changing production data.
5. If `AUTO_DEPLOY_ENABLED=true`, `release.yml` repeats the same SSH smoke test after CI/Security and before the production job; the deployment job depends on that successful result and then invokes the forced SSH command with the short-lived GHCR token after the image scan. Otherwise the image is published but the server is not touched. Android/Windows artifact publication remains a separate release result; missing Android signing material must not block a validated server rollout.



The health check currently validates the server and SQLite query path. It does not prove that external Firebase, TURN, Caddy TLS, push delivery, WebRTC or end-to-end user flows work. Perform those checks after the first migration and after infrastructure changes. The new image is staged through a separate pending env file; a failed registry pull does not alter the active image reference or stop the running service.

## Recovery

For separately provisioned encrypted off-site copies of completed deployment archives, see [Encrypted off-site backups](offsite-backup.md). This is an opt-in procedure; it does not run during deployment or replace a scheduled consistent snapshot policy.

- Backups are stored in `/opt/hypercord/backups` (or the configured app directory) with directory mode `0700` and archive mode `0600`; files older than the configured retention are pruned only after the new server passes its health check. Failed rollouts retain both the previous and current pre-deployment backups.
- Do not automatically restore a database backup merely because the previous binary failed to start. First inspect migration compatibility and application logs. Restore the data archive only under an explicit recovery procedure, with the server stopped and a second copy of the current volume preserved.
- Keep the previous image in GHCR for rollback. Do not run `docker image prune -a` as part of deployment.
- A change to the Caddyfile, coturn configuration, ports, project name or volume topology is an infrastructure change and requires separate review; this image rollout does not overwrite those server-specific files.


## CI/CD security scanning

The Security workflow runs the repository's first-party YARA-X rules; the
container CI job scans the extracted Linux server image filesystem; and the
release workflow scans the extracted Android APK, Windows executable, and
Linux package before publishing. The current rules are a small,
conservative starter set, not a complete malware feed; keep rules under review,
add provenance and fixtures, and triage matches before expanding the blocking
policy. YARA-X is pinned by release version and SHA-256.

The container smoke test also runs an OWASP ZAP Baseline scan against the
ephemeral local server. This is spidering plus passive analysis, not an active
exploit scan. CI fails on High-risk alerts and stores the JSON/HTML report for
review; Medium/Low findings remain reportable and should be triaged. Run
authenticated active DAST separately against a disposable staging deployment,
with test accounts and synthetic data. Never point an active scan at production.

An optional VirusTotal hash-reputation check can be enabled for the three main
release binaries by setting the `release-management` Environment secret
`VT_API_KEY` and the Environment variable `VT_REPUTATION_SCAN_ENABLED=true`.
The workflow only queries existing SHA-256 records; it never uploads binaries.
A malicious detection blocks publication, a suspicious result produces a
warning, and an unknown hash is reported as unknown rather than treated as
clean. Enable this only with an API plan whose terms and quota permit CI use;
the public API is rate-limited and is not intended for commercial CI/CD use.
Do not upload private builds or customer data to public scanning services.

## Infrastructure as code

Terraform adoption guidance and migration phases are in
[`security/infrastructure-as-code.md`](../security/infrastructure-as-code.md).
Terraform should initially import provider-side resources in a no-op plan;
Ansible/cloud-init should own guest OS hardening, and Docker Compose should
continue to own application services. Do not put runtime secrets or TLS private
keys in Terraform state.
