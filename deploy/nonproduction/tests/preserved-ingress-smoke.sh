#!/usr/bin/env bash
# Exercise the exact reviewed adapter with synthetic sites on isolated networks.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
image=$(sed -n 's/^    image: \(caddy:.*\)$/\1/p' ../docker-compose.yml)
[[ $image =~ ^caddy:[^@]+@sha256:[0-9a-f]{64}$ ]]
docker image inspect "$image" >/dev/null
prefix="hc-preserved-ingress-$(openssl rand -hex 8)"
backend="$prefix-backend"
dev="$prefix-dev"
stage="$prefix-stage"
public="$prefix-public"
proxy="$prefix-proxy"
legacy="$prefix-legacy"
orch="$prefix-orch"
work=$(mktemp -d)
cleanup() {
  local status=$? item
  trap - EXIT
  for item in "$proxy" "$legacy" "$orch"; do
    if docker container inspect "$item" >/dev/null 2>&1; then
      docker rm -fv "$item" >/dev/null || status=1
    fi
  done
  for item in "$backend" "$dev" "$stage" "$public"; do
    if docker network inspect "$item" >/dev/null 2>&1; then
      docker network rm "$item" >/dev/null || status=1
    fi
  done
  rm -f -- "$work/Caddyfile" "$work/legacy.conf" "$work/orch.conf" "$work/ca.crt" "$work/headers" "$work/web/index.html"
  rmdir -- "$work/web" "$work" || status=1
  exit "$status"
}
mkdir "$work/web"
trap cleanup EXIT
printf '%s' 'legacy-static' > "$work/web/index.html"
cat > "$work/legacy.conf" <<'CADDY'
http://:8080 {
    respond "legacy-backend"
}
CADDY
cat > "$work/orch.conf" <<'CADDY'
http://:8080 {
    respond "orchestrator-api"
}
http://:80 {
    respond "orchestrator-web"
}
CADDY
for net in "$backend" "$dev" "$stage" "$public"; do
  docker network create --internal "$net" >/dev/null
done
cidr() { docker network inspect --format '{{(index .IPAM.Config 0).Subnet}}' "$1"; }
python3 render-ingress.py --production-config tests/fixtures/live_vps_baseline.Caddyfile \
  --production-host prod.localhost --dev-host dev.localhost --stage-host stage.localhost \
  --dev-edge "$(cidr "$dev")" --stage-edge "$(cidr "$stage")" \
  --dev-allow "$(cidr "$public")" --stage-allow "$(cidr "$public")" \
  --output "$work/Caddyfile"
# Only replace test-site addresses to obtain local Caddy certificates. Preserve
# the generated handler bodies and actual edge networks. No live DNS or TLS.
sed -i -e 's/^gazenwagen\.nexxrt\.com {/legacy.localhost {/' \
       -e 's/^orch\.nexxrt\.com {/orchestrator.localhost {/' "$work/Caddyfile"
chmod 0644 "$work/Caddyfile" "$work/legacy.conf" "$work/orch.conf" "$work/web/index.html"
start_backend() {
  local name=$1 config=$2
  shift 2
  docker run -d --pull=never --name "$name" --network "$backend" "$@" \
    --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m -v /data -v /config \
    -v "$config:/etc/caddy/Caddyfile:ro" "$image" >/dev/null
}
start_backend "$legacy" "$work/legacy.conf" --network-alias server
start_backend "$orch" "$work/orch.conf" --network-alias hyper-orch-api --network-alias hyper-orch-web
docker create --pull=never --name "$proxy" --network "$backend" --read-only --cap-drop ALL \
  --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m -v /data -v /config \
  -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -v "$work/web:/srv/gazenwagen-staging/web:ro" "$image" >/dev/null
for net in "$dev" "$stage" "$public"; do docker network connect "$net" "$proxy"; done
docker start "$proxy" >/dev/null
proxy_ip() { docker inspect --format "{{(index .NetworkSettings.Networks \"$1\").IPAddress}}" "$proxy"; }
request() {
  local net=$1 host=$2 path=$3
  shift 3
  docker run --rm --pull=never --network "$net" --entrypoint curl \
    -v "$work/ca.crt:/ca.crt:ro" "$image" --noproxy '*' -sS --max-time 4 \
    --cacert /ca.crt --resolve "$host:443:$(proxy_ip "$net")" "$@" "https://$host$path"
}
ready=0
for ((i=0;i<30;i++)); do
  if docker cp "$proxy:/data/caddy/pki/authorities/local/root.crt" "$work/ca.crt" 2>/dev/null; then
    chmod 0644 "$work/ca.crt"
    if [[ $(request "$public" legacy.localhost / --fail 2>/dev/null) == legacy-static ]]; then ready=1; break; fi
  fi
  sleep 1
done
[[ $ready == 1 ]] || { docker logs "$proxy" >&2; exit 1; }
check_headers() {
  grep -qi '^strict-transport-security:' "$work/headers"
  if grep -Eiq '^(server|x-server|x-powered-by|via|x-nextjs-[^:]+|proxy-status):' "$work/headers"; then
    echo 'Unexpected software-identifying response header' >&2; return 1
  fi
}
allow() {
  local host=$1 path=$2 expected=$3
  [[ $(request "$public" "$host" "$path" --fail -D /dev/stderr 2>"$work/headers") == "$expected" ]]
  check_headers
}
allow legacy.localhost / legacy-static
allow legacy.localhost /client-route legacy-static
allow legacy.localhost /api/fixture legacy-backend
allow orchestrator.localhost / orchestrator-web
allow orchestrator.localhost /api/fixture orchestrator-api
for net in "$dev" "$stage"; do
  for host in legacy.localhost orchestrator.localhost; do
    for path in / /api/fixture; do
      [[ $(request "$net" "$host" "$path" -o /dev/null -w '%{http_code}' -D /dev/stderr 2>"$work/headers") == 403 ]]
      check_headers
    done
  done
done
printf 'PASS: preserved static/SPA/API/web routes and both application-edge denials; isolated fixture %s\n' "$prefix"
