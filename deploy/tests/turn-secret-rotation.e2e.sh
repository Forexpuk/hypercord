#!/usr/bin/env bash
# Real Docker Compose/Coturn integration test for TURN secret rotation.
set -euo pipefail
set +x
[[ $EUID -eq 0 ]] || { echo 'Run this test as root.' >&2; exit 1; }
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
qa=$(mktemp -d /tmp/hypercord-turn-rotation-e2e.XXXXXX)
install_dir="$qa/install"
project="hc-turn-rotation-e2e-$$"
config_file="$qa/hypercord-deploy.conf"
export HYPERCORD_DEPLOY_CONFIG="$config_file"
cleanup() {
  docker compose --env-file "$install_dir/.env" --env-file "$install_dir/deploy/image.env" \
    -p "$project" --project-directory "$install_dir/deploy" \
    -f "$install_dir/deploy/docker-compose.yml" down --remove-orphans >/dev/null 2>&1 || true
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
      test: ["CMD-SHELL", "wget -q -O /dev/null http://127.0.0.1:8080/healthz"]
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

printf 'TURN rotation Docker E2E: PASS (real Compose lifecycle, Coturn runtime, server env/health, image invariants).\n'
