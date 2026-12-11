#!/usr/bin/env bash
# Real Docker Compose/Coturn integration test for TURN secret rotation.
set -euo pipefail
set +x
[[ $EUID -eq 0 ]] || { echo 'Run this test as root.' >&2; exit 1; }
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
qa=$(mktemp -d /tmp/hypercord-turn-rotation-e2e.XXXXXX)
install_dir="$qa/install"
project="hc-turn-rotation-e2e-$$"
stale_image_ref=''
config_file="$qa/hypercord-deploy.conf"
export HYPERCORD_DEPLOY_CONFIG="$config_file"
cleanup() {
  docker compose --env-file "$install_dir/.env" --env-file "$install_dir/deploy/image.env" \
    -p "$project" --project-directory "$install_dir/deploy" \
    -f "$install_dir/deploy/docker-compose.yml" down --remove-orphans >/dev/null 2>&1 || true
  if [[ -n "$stale_image_ref" ]]; then docker image rm "$stale_image_ref" >/dev/null 2>&1 || true; fi
  rm -rf -- "$qa"
}
trap cleanup EXIT

mkdir -p "$install_dir/deploy/coturn"
printf 'HYPERCORD_COMPOSE_PROJECT=%s\n' "$project" > "$config_file"
chown root:root "$config_file"
chmod 0600 "$config_file"
cp "$repo/deploy/render-coturn-config.sh" "$install_dir/deploy/render-coturn-config.sh"
cp "$repo/deploy/migrate-turn-secret.sh" "$install_dir/deploy/migrate-turn-secret.sh"
cp "$repo/deploy/rotate-turn-secret.sh" "$install_dir/deploy/rotate-turn-secret.sh"
cat > "$install_dir/.env" <<'ENV'
DOMAIN=turn-rotation-e2e.invalid
TURN_REALM=turn-rotation-e2e.invalid
TURN_SECRET=synthetic-e2e-secret-before-00000000000000000000
ENV
cat > "$install_dir/deploy/image.env" <<'ENV'
HYPERCORD_IMAGE=hypercord:ci
ENV
cat > "$install_dir/deploy/docker-compose.yml" <<'YAML'
services:
  server:
    image: ${HYPERCORD_IMAGE}
    env_file:
      - ../.env
    environment:
      HTTP_ADDR: ":8080"
      DATA_DIR: /data
    volumes:
      - type: bind
        source: ../data
        target: /data
    network_mode: none
    restart: "no"
    read_only: true
    cap_drop: ["ALL"]
    security_opt: ["no-new-privileges:true"]
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=32m
    healthcheck:
      test: ["CMD-SHELL", "sh /data/healthcheck.sh"]
      interval: 1s
      timeout: 1s
      retries: 10
      start_period: 2s
  coturn:
    image: coturn/coturn:4.19-alpine@sha256:974824bdefa8759b7aa4508daf5066fdd9f5411e925055b6132fb2904aecca01
    network_mode: none
    restart: "no"
    read_only: true
    cap_drop: ["ALL"]
    cap_add: ["NET_BIND_SERVICE"]
    security_opt: ["no-new-privileges:true"]
    user: "65533:65533"
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=16m
    volumes:
      - type: bind
        source: ./coturn/turnserver.conf
        target: /etc/coturn/turnserver.conf
        read_only: true
    command: ["-c", "/etc/coturn/turnserver.conf", "--pidfile=/tmp/turnserver.pid"]
YAML
cat > "$install_dir/deploy/coturn/turnserver.conf" <<'CONF'
listening-port=3478
listening-ip=127.0.0.1
relay-ip=127.0.0.1
fingerprint
use-auth-secret
no-tls
no-dtls
no-tcp-relay
no-multicast-peers
no-cli
stale-nonce=600
min-port=49160
max-port=49200
CONF
chown root:root "$install_dir" "$install_dir/deploy" "$install_dir/deploy/coturn"
chmod 0755 "$install_dir" "$install_dir/deploy" "$install_dir/deploy/coturn"
chown root:root "$install_dir/.env" "$install_dir/deploy/image.env" "$install_dir/deploy/docker-compose.yml" "$install_dir/deploy/render-coturn-config.sh" "$install_dir/deploy/migrate-turn-secret.sh" "$install_dir/deploy/rotate-turn-secret.sh"
chmod 0600 "$install_dir/.env"
chmod 0640 "$install_dir/deploy/image.env"
chmod 0644 "$install_dir/deploy/docker-compose.yml"
chmod 0755 "$install_dir/deploy/render-coturn-config.sh" "$install_dir/deploy/migrate-turn-secret.sh" "$install_dir/deploy/rotate-turn-secret.sh"
bash "$install_dir/deploy/render-coturn-config.sh" "$install_dir/.env" "$install_dir/deploy/coturn/turnserver.conf" >/dev/null
chown root:65533 "$install_dir/deploy/coturn/turnserver.conf"
chmod 0440 "$install_dir/deploy/coturn/turnserver.conf"

# Reuse the images built/pulled by the preceding container and Coturn runtime CI tests.
# The rotation itself is required to use --pull never and keep both image IDs stable.
docker image inspect hypercord:ci >/dev/null
docker image inspect coturn/coturn:4.19-alpine@sha256:974824bdefa8759b7aa4508daf5066fdd9f5411e925055b6132fb2904aecca01 >/dev/null
mkdir -p "$install_dir/data"
chown 10001:10001 "$install_dir/data"
cat > "$install_dir/data/healthcheck.sh" <<'HEALTH'
#!/bin/sh
set -eu
baseline_file=/data/fail-baseline
failing_file=/data/fail-container
if [ -f "$baseline_file" ] && [ -f "$failing_file" ]; then
  baseline=$(cat "$baseline_file")
  failing=$(cat "$failing_file")
  if [ "$HOSTNAME" != "$baseline" ]; then
    if [ -z "$failing" ]; then
      printf '%s' "$HOSTNAME" > "$failing_file"
      failing=$HOSTNAME
    fi
    [ "$HOSTNAME" != "$failing" ] || exit 1
  fi
fi
wget -q -O /dev/null http://127.0.0.1:8080/healthz
HEALTH
chown 10001:10001 "$install_dir/data/healthcheck.sh"
chmod 0444 "$install_dir/data/healthcheck.sh"
compose() {
  docker compose --env-file "$install_dir/.env" --env-file "$install_dir/deploy/image.env" \
    -p "$project" --project-directory "$install_dir/deploy" \
    -f "$install_dir/deploy/docker-compose.yml" "$@"
}
compose up -d server coturn >/dev/null
server_id=$(compose ps -q server)
healthy=false
for _ in $(seq 1 30); do
  if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$server_id")" == healthy ]]; then healthy=true; break; fi
  sleep 2
done
[[ "$healthy" == true ]] || { compose logs --no-color server >&2; exit 1; }

# A stale image.env must be rejected before rotation can recreate either service.
# Point the server at the already-present Coturn image to create a deterministic mismatch.
stale_image_ref="hypercord:turn-rotation-stale-$$"
docker image tag coturn/coturn:4.19-alpine@sha256:974824bdefa8759b7aa4508daf5066fdd9f5411e925055b6132fb2904aecca01 "$stale_image_ref"
cp "$install_dir/deploy/image.env" "$qa/image.env.original"
printf 'HYPERCORD_IMAGE=%s\n' "$stale_image_ref" > "$install_dir/deploy/image.env"
chown root:root "$install_dir/deploy/image.env"
chmod 0640 "$install_dir/deploy/image.env"
pre_mismatch_server_id=$(compose ps -q server)
pre_mismatch_coturn_id=$(compose ps -q coturn)
pre_mismatch_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
pre_mismatch_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
if bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'rotation preflight accepted a stale Compose server image reference' >&2
  exit 1
fi
[[ "$(compose ps -q server)" == "$pre_mismatch_server_id" ]]
[[ "$(compose ps -q coturn)" == "$pre_mismatch_coturn_id" ]]
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$pre_mismatch_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$pre_mismatch_config_hash" ]]
mv -f "$qa/image.env.original" "$install_dir/deploy/image.env"
chown root:root "$install_dir/deploy/image.env"
chmod 0640 "$install_dir/deploy/image.env"

bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null
old_server_id=$(compose ps -q server)
old_coturn_id=$(compose ps -q coturn)
old_server_image=$(docker inspect --format '{{.Image}}' "$old_server_id")
old_coturn_image=$(docker inspect --format '{{.Image}}' "$old_coturn_id")
bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >/dev/null
new_server_id=$(compose ps -q server)
new_coturn_id=$(compose ps -q coturn)
[[ "$new_server_id" != "$old_server_id" && "$new_coturn_id" != "$old_coturn_id" ]]
[[ "$(docker inspect --format '{{.Image}}' "$new_server_id")" == "$old_server_image" ]]
[[ "$(docker inspect --format '{{.Image}}' "$new_coturn_id")" == "$old_coturn_image" ]]
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$new_server_id")" == healthy ]]
[[ "$(docker inspect --format '{{.State.Running}}' "$new_coturn_id")" == true ]]

# Force the next replacement server (but not the current one) unhealthy. The
# healthcheck records that container ID, so the subsequent rollback container
# has a different ID and can prove the restored service becomes healthy.
old_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
old_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
old_server_id=$new_server_id
old_coturn_id=$new_coturn_id
old_server_image=$(docker inspect --format '{{.Image}}' "$old_server_id")
old_coturn_image=$(docker inspect --format '{{.Image}}' "$old_coturn_id")
docker exec "$old_server_id" hostname > "$install_dir/data/fail-baseline"
: > "$install_dir/data/fail-container"
chown 10001:10001 "$install_dir/data/fail-baseline" "$install_dir/data/fail-container"
chmod 0600 "$install_dir/data/fail-baseline" "$install_dir/data/fail-container"
rollback_log="$qa/rollback.log"
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >"$rollback_log" 2>&1; then
  echo 'rotation unexpectedly succeeded after the replacement server was forced unhealthy' >&2
  exit 1
fi
grep -q 'Rollback verified: previous images restored, Coturn is running, and HyperCord is healthy' "$rollback_log"
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$old_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$old_config_hash" ]]
rollback_server_id=$(compose ps -q server)
rollback_coturn_id=$(compose ps -q coturn)
[[ "$rollback_server_id" != "$old_server_id" && "$rollback_coturn_id" != "$old_coturn_id" ]]
[[ "$(docker inspect --format '{{.Image}}' "$rollback_server_id")" == "$old_server_image" ]]
[[ "$(docker inspect --format '{{.Image}}' "$rollback_coturn_id")" == "$old_coturn_image" ]]
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$rollback_server_id")" == healthy ]]
[[ "$(docker inspect --format '{{.State.Running}}' "$rollback_coturn_id")" == true ]]
bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null

printf 'TURN rotation Docker E2E: PASS (real Compose rotation and failed-health rollback, Coturn-first recovery, restored credentials, server health, image invariants).\n'
