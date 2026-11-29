# HyperCord production deployment

## Design

Production images are built for `linux/amd64` and `linux/arm64`, then scanned separately for both platforms by `release.yml` only after the required CI and Security workflows pass. Images are published to the private GitHub Container Registry package `ghcr.io/nexxrt/hypercord` with a release tag and a commit tag. The server is deployed by the immutable multi-platform index digest (`ghcr.io/nexxrt/hypercord@sha256:...`), never by `latest`; Docker selects the matching platform on the production host. 32-bit ARM and other architectures are not currently supported.

The release workflow invokes a dedicated SSH forced command. A host-side `flock` lock prevents overlapping deployments. It sends the short-lived job `GITHUB_TOKEN` over SSH stdin; the server uses it to authenticate to GHCR, pulls the image, backs up the stopped `/data` volume, starts the new image, and waits for the container health check. If the new image does not become healthy, the script restores the previous image reference and restarts it. The token is not written to disk or passed in command-line arguments. The forced command accepts normal GitHub actors and the exact `[bot]` suffix used by `github-actions[bot]` on automated workflow dispatches.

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

The deploy user must own the application directory and be able to read `.env` and `firebase-sa.json`. Keep those files mode `0600`. The server process itself runs as UID/GID `10001`; the deployment account's Docker access is privileged and is restricted to the forced command for this reason. The deploy user needs Docker access; membership in the `docker` group is effectively root access, so the SSH key must be restricted to the forced command below.

Open the production firewall ports used by the stack: `80/tcp`, `443/tcp`, `3478/tcp+udp`, `5349/tcp`, and `49160-49200/udp`. Keep any existing host-specific firewall restrictions; do not expose the Docker API.

## One-time server setup

1. Install Docker Engine, the Docker Compose v2 plugin and `flock` (provided by `util-linux`). Confirm `docker compose version` and `flock --version` work.
2. Create the deployment directory and copy the production Compose/Caddy/coturn files from the approved release. Preserve the current `.env`, `firebase-sa.json`, Docker Compose project name and named volumes.
3. Create `/opt/hypercord/deploy/image.env` from `image.env.example`, replacing the all-zero placeholder with the exact digest of the first image to deploy. The deployment script rejects mutable tags and requires `ghcr.io/nexxrt/hypercord@sha256:<64 lowercase hex>` so rollback cannot silently resolve to a different image.
4. Perform the initial build-to-GHCR migration manually: log in with a read-only GHCR credential, pull the chosen release digest, verify the current data volume backup, then recreate only the `server` service. Verify `/healthz`, login, messaging, uploads and calls before enabling automation. The automatic rollback script intentionally refuses to replace an existing server that has no previous GHCR image reference.
5. Install the deployment command and config as root:

   ```bash
   sudo install -o root -g root -m 0755 deploy/remote-deploy.sh /usr/local/sbin/hypercord-deploy
   sudo install -o root -g root -m 0644 deploy/remote-deploy.conf.example /etc/hypercord-deploy.conf
   sudoedit /etc/hypercord-deploy.conf
   ```

   Keep `/etc/hypercord-deploy.conf` root-owned and not writable by the deploy user. Set the actual application directory, Compose project name and backup retention.

6. Create a dedicated SSH account/key for deployment. Add only the public key to that account's `authorized_keys`, using the forced-command restriction in `authorized_keys.example` and replacing the placeholder with the real public key:

   ```text
   command="/usr/local/sbin/hypercord-deploy",restrict ssh-ed25519 AAAA... hypercord-github-actions
   ```

   Do not reuse a personal SSH key. The deployment account must have no password login and no other authorized keys; this dedicated key is its only SSH authentication path. Do not permit shell, PTY, agent forwarding, X11 forwarding or port forwarding for this key. Verify manually that `ssh deploy@host` cannot obtain a shell and that `ssh deploy@host 'deploy actor sha256:<digest>'` invokes only the deployment command.

7. Record the server's SSH host public key out-of-band. Do not use `ssh-keyscan` as the trust source in CI. Put the verified known-hosts line into the GitHub Environment secret.

## GitHub configuration

After the private repository is on a plan that supports protected environments, create a `production` Environment and restrict deployments to `v*` tags. Optionally require a reviewer for production deployment. Add these Environment secrets:

- `PRODUCTION_HOST` — DNS name or IPv4 address, without a port.
- `PRODUCTION_USER` — restricted deployment account.
- `PRODUCTION_SSH_PRIVATE_KEY` — dedicated private key corresponding to the forced-command public key; no passphrase.
- `PRODUCTION_SSH_KNOWN_HOSTS` — previously verified host key line(s), not output blindly copied from `ssh-keyscan`.

Set the repository-level Actions variable `AUTO_DEPLOY_ENABLED=true` only after the server bootstrap and manual test deployment are complete. The workflow job is skipped by default. Keep this switch at repository level because GitHub evaluates a job-level `if` before the runner declares its Environment; Environment-level variables are not available at that point. Keep the deployment credentials in the protected `production` Environment.

The deployment job uses the short-lived `GITHUB_TOKEN` with `packages: read` to pull the private GHCR package. The package must grant access to this repository. No long-lived GHCR PAT is stored on the server.

## Release flow

1. A stable `vMAJOR.MINOR.PATCH` tag must point to a commit already merged into `main`.
2. CI and Security must pass.
3. Android and Windows release artifacts are built and published; the container is built and scanned before deployment.
4. The image is pushed to GHCR with BuildKit SBOM/provenance metadata. The workflow passes the immutable digest to the production job.
5. If `AUTO_DEPLOY_ENABLED=true`, the production job invokes the forced SSH command. Otherwise the image is published but the server is not touched.
6. The server takes a data-volume backup before stopping the server container, checks the new container health, and rolls back to the previous digest if startup/readiness fails.

The health check currently validates the server and SQLite query path. It does not prove that external Firebase, TURN, Caddy TLS, push delivery, WebRTC or end-to-end user flows work. Perform those checks after the first migration and after infrastructure changes.

## Recovery

- Backups are stored in `/opt/hypercord/backups` (or the configured app directory) with mode `0700`; files older than the configured retention are pruned only after the new server passes its health check. Failed rollouts retain both the previous and current pre-deployment backups.
- Do not automatically restore a database backup merely because the previous binary failed to start. First inspect migration compatibility and application logs. Restore the data archive only under an explicit recovery procedure, with the server stopped and a second copy of the current volume preserved.
- Keep the previous image in GHCR for rollback. Do not run `docker image prune -a` as part of deployment.
- A change to the Caddyfile, coturn configuration, ports, project name or volume topology is an infrastructure change and requires separate review; this image rollout does not overwrite those server-specific files.
