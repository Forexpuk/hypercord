#!/usr/bin/env bash
# Disposable same-host ingress regression. Never uses the live production project.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image=${1:-}
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Expected a local immutable image ID" >&2; exit 2; }
docker image inspect "$image" >/dev/null
caddy_image=$(sed -n 's/^    image: \(caddy:.*\)$/\1/p' ../docker-compose.yml)
[[ $caddy_image =~ ^caddy:[^@]+@sha256:[0-9a-f]{64}$ ]]
suffix=$(openssl rand -hex 8)
prefix="hc-ingress-$suffix"
dev="$prefix-dev"
stage="$prefix-stage"
prod="$prefix-prod"
proxy="$prefix-caddy"
team_dev="$prefix-team-dev"
team_stage="$prefix-team-stage"
public="$prefix-public"
work=$(mktemp -d)
chmod 700 "$work"
umask 077
for env in dev stage; do
  max_users=7
  [[ $env != stage ]] || max_users=8
  printf 'SETUP_TOKEN=%s\nMCP_ENABLED=false\nMAX_USERS=%s\n' "$(openssl rand -hex 32)" "$max_users" > "$work/$env.env"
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
  for container in "$proxy" "$prod"; do
    if docker container inspect "$container" >/dev/null 2>&1; then
      docker rm -fv "$container" >/dev/null || status=1
    fi
  done
  compose dev "$dev" down --volumes >/dev/null || status=1
  compose stage "$stage" down --volumes >/dev/null || status=1
  for project in "$dev" "$stage"; do
    if docker network inspect "${project}_edge" >/dev/null 2>&1; then
      docker network rm "${project}_edge" >/dev/null || status=1
    fi
  done
  for net in "$prod" "$team_dev" "$team_stage" "$public"; do
    if docker network inspect "$net" >/dev/null 2>&1; then
      docker network rm "$net" >/dev/null || status=1
    fi
  done
  rm -f -- "$work/dev.env" "$work/stage.env" "$work/Caddyfile" "$work/ca.crt" "$work/headers"
  rmdir -- "$work" || status=1
  exit "$status"
}
trap cleanup EXIT
for project in "$dev" "$stage"; do
  docker network create --internal "${project}_edge" >/dev/null
done
compose dev "$dev" up -d --wait --wait-timeout 90
compose stage "$stage" up -d --wait --wait-timeout 90
for net in "$prod" "$team_dev" "$team_stage" "$public"; do
  docker network create --internal "$net" >/dev/null
done
cidr() {
  docker network inspect --format '{{(index .IPAM.Config 0).Subnet}}' "$1"
}
docker run -d --name "$prod" --network "$prod" --network-alias server \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m --user 10001:10001 -v /data \
  -e HTTP_ADDR=:8080 -e DATA_DIR=/data -e MAX_USERS=9 -e MCP_ENABLED=false \
  -e SFU_NAT_1TO1_IP= -e SFU_UDP_PORT=0 -e SFU_TCP_PORT=0 \
  "$image" >/dev/null
python3 render-ingress.py --production-config ../Caddyfile \
  --production-host prod.localhost --dev-host dev.localhost --stage-host stage.localhost \
  --dev-edge "$(cidr "${dev}_edge")" --stage-edge "$(cidr "${stage}_edge")" \
  --dev-allow "$(cidr "$team_dev")" --stage-allow "$(cidr "$team_stage")" \
  --output "$work/Caddyfile"
chmod 0644 "$work/Caddyfile"
docker create --name "$proxy" --network "$prod" --read-only --cap-drop ALL \
  --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
  -v /data -v /config -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" "$caddy_image" >/dev/null
for net in "${dev}_edge" "${stage}_edge" "$team_dev" "$team_stage" "$public"; do
  docker network connect "$net" "$proxy"
done
docker start "$proxy" >/dev/null
# Wait for certificate creation and a real successful production response.
proxy_ip() {
  docker inspect --format "{{(index .NetworkSettings.Networks \"$1\").IPAddress}}" "$proxy"
}
request() {
  local net=$1 host=$2
  shift 2
  docker run --rm --network "$net" --entrypoint curl \
    -v "$work/ca.crt:/ca.crt:ro" "$caddy_image" \
    --noproxy '*' --silent --show-error --max-time 4 --cacert /ca.crt \
    --resolve "$host:443:$(proxy_ip "$net")" "$@" "https://$host/healthz"
}
ready=0
for ((i=0;i<30;i++)); do
  if docker cp "$proxy:/data/caddy/pki/authorities/local/root.crt" "$work/ca.crt" 2>/dev/null; then
    chmod 0644 "$work/ca.crt"
    if request "$public" prod.localhost --fail >/dev/null 2>&1; then
      ready=1
      break
    fi
  fi
  sleep 1
done
[[ $ready == 1 ]] || { docker logs "$proxy" >&2; exit 1; }
assert_no_fingerprint() {
  if grep -Ei '^(server|x-server|x-powered-by|x-aspnet-version|x-aspnetmvc-version|x-generator|x-runtime|via|x-backend-server|x-served-by|x-nextjs-[^:]+|x-upstream-server|proxy-status):' "$work/headers"; then
    echo 'Unexpected server fingerprint in response' >&2
    return 1
  fi
}
route() {
  local net=$1 host=$2 expected=$3
  request "$net" "$host" --fail -D /dev/stderr 2>"$work/headers" | python3 -c \
    'import json,sys; d=json.load(sys.stdin); assert d["ok"] is True and d["max_users"] == int(sys.argv[1]), d' "$expected"
  assert_no_fingerprint
  grep -qi '^strict-transport-security:' "$work/headers"
  grep -qi '^content-security-policy:' "$work/headers"
}
deny() {
  local net=$1 host=$2
  shift 2
  [[ $(request "$net" "$host" -o /dev/null -w '%{http_code}' -D /dev/stderr "$@" 2>"$work/headers") == 403 ]]
  assert_no_fingerprint
}
redirect() {
  local net=$1 host=$2
  docker run --rm --network "$net" --entrypoint curl "$caddy_image" \
    --noproxy '*' -sS --max-time 4 --resolve "$host:80:$(proxy_ip "$net")" \
    -D - -o /dev/null "http://$host/test?sample=1" >"$work/headers"
  grep -Eq '^HTTP/1.1 308 ' "$work/headers"
  grep -Fqi "location: https://$host/test?sample=1" "$work/headers"
  assert_no_fingerprint
}
route "$team_dev" dev.localhost 7
route "$team_stage" stage.localhost 8
route "$public" prod.localhost 9
for host in dev.localhost stage.localhost prod.localhost; do
  redirect "$public" "$host"
done
route "$team_dev" prod.localhost 9
route "$team_stage" prod.localhost 9
deny "$team_dev" stage.localhost
deny "$team_stage" dev.localhost
deny "$public" dev.localhost
deny "$public" stage.localhost
# The shared proxy must not be a route from an application network to another.
for net in "${dev}_edge" "${stage}_edge"; do
  for host in prod.localhost dev.localhost stage.localhost; do
    deny "$net" "$host"
  done
done
# Verify that a nonproduction restart cannot cause an ambiguous production upstream.
compose dev "$dev" up -d --force-recreate --wait --wait-timeout 90
route "$team_dev" dev.localhost 7
route "$public" prod.localhost 9
echo "PASS: three HTTPS upstreams, separate team access, denied internal ingress, production routing after DEV recreation"
