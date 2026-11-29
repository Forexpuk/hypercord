# Production deployment bootstrap corrections

## Problem

The production rollout path was not executable end to end. The release workflow coupled GHCR publication and server deployment to Android signing and Windows packaging, while the VPS deployment account had no Docker access. The installed VPS deployment script also used a stale container namespace.

## Changes

- Decouple immutable GHCR image build/scan from Android signing and Windows artifact packaging. Production deployment now depends only on tag validation, CI, Security and the scanned container image.
- Force the deployment SSH key through a single root-owned script using an exact passwordless sudoers rule. Keep the deployment account password-locked, its home and SSH files root-owned, and it outside the Docker group.
- Document the separation between server deployment and mobile artifact publication, including the fact that a mobile release failure can still leave the overall release workflow red.

## Security and compatibility

- No general sudo, Docker-group membership, shell, PTY, port forwarding or agent forwarding is granted to the deployment account.
- The root deployment script validates the original SSH command, actor and immutable image digest and reads the short-lived GHCR token from stdin.
- The first rollout pins the running local image by its full immutable config ID as a rollback target. The active image reference is preserved while a pending image env is validated and pulled; the active reference switches only after the offline data-volume backup has been created and verified.
- Existing Compose project, data volume, Caddy, coturn, application environment and Firebase credentials are preserved; this change does not overwrite infrastructure configuration.

## Verification

- Regression tests assert the server image and production jobs do not depend on client-signing jobs.
- Regression tests assert the forced SSH command and exact sudoers rule.
- Deployment-script fake-Docker tests cover successful rollout, health failure, rollback, backup integrity, volume identity, first-time local-image bootstrap, invalid image IDs, and pull failures that must leave the running service and active rollback reference untouched.

## Remaining manual actions

- Install the dedicated SSH public key and exact sudoers rule on the VPS.
- Configure the four production Environment secrets and validate the forced SSH command end to end.
- Enable AUTO_DEPLOY_ENABLED only after the first GHCR image is built/scanned and the SSH path is verified. The deployment script performs the local-image bootstrap and offline backup during that first rollout.
- Configure the existing Android signing identity separately before publishing signed Android releases.
