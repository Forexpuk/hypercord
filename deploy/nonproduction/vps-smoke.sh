#!/usr/bin/env bash
# Test only disposable, randomly named projects on a local Docker daemon.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image=${1:-}
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Expected a local immutable image ID" >&2; exit 2; }
docker image inspect "$image" >/dev/null
suffix=$(openssl rand -hex 8)
dev="hc-vps-test-dev-$suffix"
stage="hc-vps-test-stage-$suffix"
work=$(mktemp -d)
chmod 700 "$work"
umask 077
for env in dev stage; do
  printf 'SETUP_TOKEN=%s\nMCP_ENABLED=false\n' "$(openssl rand -hex 32)" > "$work/$env.env"
done
compose() {
  local env=$1 project=$2
  shift 2
  NONPROD_EDGE_NETWORK="${project}_edge" NONPROD_IMAGE="$image" NONPROD_ENV_FILE="$work/$env.env" NONPROD_UPSTREAM="hypercord-$env-upstream" NONPROD_CPU_LIMIT=0.5 NONPROD_MEMORY_LIMIT=256m \
    docker compose --env-file /dev/null -f compose.vps.yml -p "$project" "$@"
}
cleanup() {
  local status=$? project
  trap - EXIT
  compose dev "$dev" down --volumes >/dev/null || status=1
  compose stage "$stage" down --volumes >/dev/null || status=1
  for project in "$dev" "$stage"; do
    if docker network inspect "${project}_edge" >/dev/null 2>&1; then
      docker network rm "${project}_edge" >/dev/null || status=1
    fi
  done
  rm -f -- "$work/dev.env" "$work/stage.env"
  rmdir -- "$work" || status=1
  exit "$status"
}
trap cleanup EXIT
for project in "$dev" "$stage"; do
  docker network create --internal "${project}_edge" >/dev/null
done
compose dev "$dev" config --quiet
compose stage "$stage" config --quiet
compose dev "$dev" up -d --wait --wait-timeout 90
compose stage "$stage" up -d --wait --wait-timeout 90
dev_id=$(compose dev "$dev" ps -q nonprod-app)
stage_id=$(compose stage "$stage" ps -q nonprod-app)
[[ -n $dev_id && -n $stage_id && $dev_id != "$stage_id" ]]
for id in "$dev_id" "$stage_id"; do
  [[ $(docker inspect --format '{{.Image}}' "$id") == "$image" ]]
  [[ $(docker inspect --format '{{.State.Health.Status}}' "$id") == healthy ]]
  [[ $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$id") == 0 ]]
  [[ $(docker inspect --format '{{.HostConfig.Privileged}}' "$id") == false ]]
  [[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$id") == true ]]
  [[ $(docker inspect --format '{{.Config.User}}' "$id") == 10001:10001 ]]
  [[ $(docker inspect --format '{{.HostConfig.Memory}}' "$id") == 268435456 ]]
  [[ $(docker inspect --format '{{.HostConfig.NanoCpus}}' "$id") == 500000000 ]]
  [[ $(docker inspect --format '{{.HostConfig.PidsLimit}}' "$id") == 128 ]]
  [[ $(docker inspect --format '{{len .Mounts}}' "$id") == 1 ]]
  [[ $(docker inspect --format '{{range .Mounts}}{{.Type}}{{end}}' "$id") == volume ]]
  docker exec "$id" wget -q -O /dev/null http://127.0.0.1:8080/healthz
done
[[ $(docker inspect --format '{{range .Mounts}}{{.Name}}{{end}}' "$dev_id") == "${dev}_app_data" ]]
[[ $(docker inspect --format '{{range .Mounts}}{{.Name}}{{end}}' "$stage_id") == "${stage}_app_data" ]]
for project in "$dev" "$stage"; do
  [[ $(docker network inspect --format '{{.Internal}}' "${project}_edge") == true ]]
done
# Verify expected connectivity on each network and negative access to the other.
docker exec "$dev_id" wget -q -O /dev/null http://hypercord-dev-upstream:8080/healthz
docker exec "$stage_id" wget -q -O /dev/null http://hypercord-stage-upstream:8080/healthz
dev_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$dev_id")
stage_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$stage_id")
[[ -n $dev_ip && -n $stage_ip && $dev_ip != "$stage_ip" ]]
if docker exec "$dev_id" wget -T 2 -q -O /dev/null "http://$stage_ip:8080/healthz"; then
  echo 'DEV unexpectedly reached STAGE' >&2
  exit 1
fi
if docker exec "$stage_id" wget -T 2 -q -O /dev/null "http://$dev_ip:8080/healthz"; then
  echo 'STAGE unexpectedly reached DEV' >&2
  exit 1
fi
docker exec "$dev_id" sh -ec 'printf dev > /data/lab-marker'
docker exec "$stage_id" sh -ec 'test ! -e /data/lab-marker; printf stage > /data/lab-marker'
compose dev "$dev" up -d --force-recreate --wait --wait-timeout 90
dev_id=$(compose dev "$dev" ps -q nonprod-app)
[[ $(docker exec "$dev_id" cat /data/lab-marker) == dev ]]
[[ $(docker exec "$stage_id" cat /data/lab-marker) == stage ]]
echo "PASS: same-host DEV/STAGE limits, health, independent storage and blocked cross-network HTTP"
