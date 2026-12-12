#!/usr/bin/env bash
# Run only against the local Docker daemon using synthetic data and a local image ID.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image=${1:-}
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Expected a local immutable image ID" >&2; exit 2; }
docker image inspect "$image" >/dev/null
suffix=$(openssl rand -hex 8)
dev="hc-lab-dev-$suffix"
stage="hc-lab-stage-$suffix"
dev_token=$(openssl rand -hex 32)
stage_token=$(openssl rand -hex 32)
compose() {
  local project=$1 token=$2
  shift 2
  # Explicit environment file and arguments: never load the repository .env.
  LAB_IMAGE="$image" LAB_SETUP_TOKEN="$token" docker compose --env-file /dev/null -f compose.yml -p "$project" "$@"
}
cleanup() {
  local status=$?
  trap - EXIT
  compose "$dev" "$dev_token" down --volumes >/dev/null || status=1
  compose "$stage" "$stage_token" down --volumes >/dev/null || status=1
  exit "$status"
}
trap cleanup EXIT
compose "$dev" "$dev_token" up -d --wait --wait-timeout 90
compose "$stage" "$stage_token" up -d --wait --wait-timeout 90
dev_id=$(compose "$dev" "$dev_token" ps -q server)
stage_id=$(compose "$stage" "$stage_token" ps -q server)
[[ -n $dev_id && -n $stage_id && $dev_id != "$stage_id" ]]
for id in "$dev_id" "$stage_id"; do
  [[ $(docker inspect --format '{{.Image}}' "$id") == "$image" ]]
  [[ $(docker inspect --format '{{.State.Health.Status}}' "$id") == healthy ]]
  [[ $(docker inspect --format '{{len .Mounts}}' "$id") == 1 ]]
  [[ $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$id") == 0 ]]
  [[ $(docker inspect --format '{{.HostConfig.Privileged}}' "$id") == false ]]
  [[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$id") == true ]]
done
dev_vol=$(docker inspect --format '{{range .Mounts}}{{.Name}}{{end}}' "$dev_id")
stage_vol=$(docker inspect --format '{{range .Mounts}}{{.Name}}{{end}}' "$stage_id")
[[ $dev_vol == "${dev}_app_data" && $stage_vol == "${stage}_app_data" ]]
[[ $(docker network inspect --format '{{.Internal}}' "${dev}_lab") == true ]]
[[ $(docker network inspect --format '{{.Internal}}' "${stage}_lab") == true ]]
# Real HTTP requests inside the running server containers; verify separate durable storage.
docker exec "$dev_id" wget -q -O /dev/null http://127.0.0.1:8080/healthz
docker exec "$stage_id" wget -q -O /dev/null http://127.0.0.1:8080/healthz
docker exec "$dev_id" sh -ec 'printf dev > /data/lab-marker'
docker exec "$stage_id" sh -ec 'test ! -e /data/lab-marker; printf stage > /data/lab-marker'
compose "$dev" "$dev_token" up -d --force-recreate --wait --wait-timeout 90
dev_id=$(compose "$dev" "$dev_token" ps -q server)
[[ $(docker exec "$dev_id" cat /data/lab-marker) == dev ]]
[[ $(docker exec "$stage_id" cat /data/lab-marker) == stage ]]
echo "PASS: independent lab containers, private networks, data volumes, health and persistence"
