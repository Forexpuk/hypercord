#!/usr/bin/env bash
# Test the production Caddy profile and persistence using isolated TLS/proxy traffic.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
qa=$(mktemp -d)
project="hc-caddy-qa-$$"
compose=(docker compose --project-name "$project" -f "$qa/isolated.json")
cleanup() {
  if [[ -f "$qa/isolated.json" ]]; then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf -- "$qa"
}
trap cleanup EXIT
mkdir -p "$qa/deploy"
# Exercise the generated DEV/STAGE ingress Caddyfile with the exact pinned
# production Caddy image. The synthetic fixture mirrors the reviewed live
# baseline; patch only its expected hash inside this isolated test process.
python3 - "$repo" "$qa/ingress.Caddyfile" <<'PYTHON'
import hashlib
import importlib.util
import sys
from pathlib import Path

repo = Path(sys.argv[1])
fixture = repo / "deploy/nonproduction/tests/fixtures/live_vps_baseline.Caddyfile"
module = repo / "deploy/nonproduction/render-ingress.py"
spec = importlib.util.spec_from_file_location("render_ingress", module)
ingress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ingress)
ingress.LIVE_VPS_CADDYFILE_SHA256 = hashlib.sha256(fixture.read_bytes()).hexdigest()
config = ingress.render(
    ingress.TEMPLATE.read_text(), ingress.read_production_config(fixture),
    "prod.example.test", "dev.example.test", "stage.example.test",
    ["198.51.100.10/32"], ["198.51.100.20/32"],
    ["192.0.2.0/25"], ["192.0.2.128/25"],
)
Path(sys.argv[2]).write_text(config, encoding="utf-8")
PYTHON
caddy_image=$(sed -n 's/^    image: \(caddy:.*\)$/\1/p' "$repo/deploy/docker-compose.yml")
[[ $caddy_image =~ ^caddy:[^@]+@sha256:[0-9a-f]{64}$ ]]
docker run --rm --network none --read-only \
  --mount "type=bind,src=$qa/ingress.Caddyfile,dst=/etc/caddy/Caddyfile,readonly" \
  "$caddy_image" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
printf 'Generated DEV/STAGE ingress Caddyfile syntax: PASS\n'
cp "$repo/deploy/docker-compose.yml" "$repo/deploy/Caddyfile" "$qa/deploy/"
cat > "$qa/.env" <<'ENV'
DOMAIN=hc-qa.localhost
HYPERCORD_IMAGE=hypercord:qa-unused
TURN_SECRET=synthetic-local-qa-only
TURN_REALM=turn-qa.invalid
ENV
# A dependency-free, deliberately fingerprinted upstream with a real
# WebSocket upgrade. Build for the local Docker runner architecture.
CGO_ENABLED=0 GOTOOLCHAIN=local GO111MODULE=off GOOS=linux go build -o "$qa/upstream" "$repo/deploy/tests/fixtures/caddy-upstream/main.go"
chmod 0755 "$qa/upstream"
chmod 0644 "$qa/deploy/Caddyfile"
docker compose --project-name "$project" --env-file "$qa/.env" -f "$qa/deploy/docker-compose.yml" config --format json > "$qa/resolved.json"
if ! jq -e '.services.caddy | .read_only == true and .cap_drop == ["ALL"] and .cap_add == ["NET_BIND_SERVICE"] and (.security_opt | index("no-new-privileges:true") != null)' "$qa/resolved.json" >/dev/null; then
  echo 'Caddy runtime hardening profile is missing or incomplete' >&2
  exit 1
fi
# Retain the actual image, config, environment, named volumes and hardening.
# Publish no host ports, and use an isolated deterministic HTTP backend.
jq --arg upstream "$qa/upstream" '
  .services.caddy as $c | {services:{caddy:($c | del(.ports,.depends_on,.networks) | .restart="no" | .networks=["qa"] | .sysctls={"net.ipv4.ip_unprivileged_port_start":"1024"}),server:{image:$c.image,entrypoint:["/qa-upstream"],command:[],networks:["qa"],volumes:[{type:"bind",source:$upstream,target:"/qa-upstream",read_only:true}]}},networks:{qa:{internal:true}},volumes:{caddy_data:.volumes.caddy_data,caddy_config:.volumes.caddy_config}}
' "$qa/resolved.json" > "$qa/hardened.json"
# First populate the volumes using the old privileges, then recreate Caddy
# with the new profile while retaining its certificates and configuration.
jq 'del(.services.caddy.read_only,.services.caddy.cap_drop,.services.caddy.cap_add,.services.caddy.security_opt,.services.caddy.tmpfs)' "$qa/hardened.json" > "$qa/isolated.json"
"${compose[@]}" up -d
cid=$("${compose[@]}" ps -q caddy)
https_check() {
  local id=$1
  docker exec "$id" curl -fsS --max-time 3 --resolve hc-qa.localhost:443:127.0.0.1 --cacert /data/caddy/pki/authorities/local/root.crt https://hc-qa.localhost/ | grep -Fx hypercord-qa-ok
}
wait_https() {
  local id=$1
  for ((i=0;i<30;i++)); do
    if https_check "$id" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  "${compose[@]}" logs caddy server >&2
  return 1
}
wait_https "$cid"
old_ca=$(docker exec "$cid" sha256sum /data/caddy/pki/authorities/local/root.crt)
docker exec "$cid" test -s /config/caddy/autosave.json
cp "$qa/hardened.json" "$qa/isolated.json"
"${compose[@]}" up -d --no-deps --force-recreate caddy
cid=$("${compose[@]}" ps -q caddy)
wait_https "$cid"
docker inspect "$cid" | jq -e '.[0].HostConfig | .ReadonlyRootfs == true and .CapDrop == ["ALL"] and (.CapAdd | length == 1) and (.CapAdd[0] | test("^(CAP_)?NET_BIND_SERVICE$"))' >/dev/null
docker exec "$cid" sh -ec 'grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/1/status; grep -Eq "^CapEff:[[:space:]]+0000000000000400$" /proc/1/status; grep -Eq "^CapBnd:[[:space:]]+0000000000000400$" /proc/1/status; test -s /config/caddy/autosave.json; test -w /tmp; test -w /data; test -w /config'
if docker exec "$cid" touch /etc/hc-caddy-qa 2>/dev/null; then
  echo 'Caddy root filesystem is writable' >&2
  exit 1
fi
[[ "$old_ca" == "$(docker exec "$cid" sha256sum /data/caddy/pki/authorities/local/root.crt)" ]]
docker exec "$cid" curl -fsSI --resolve hc-qa.localhost:80:127.0.0.1 http://hc-qa.localhost/ > "$qa/redirect"
grep -Eq '^HTTP/1\.1 308 ' "$qa/redirect"
grep -qi '^location: https://hc-qa.localhost/' "$qa/redirect"
assert_no_fingerprint() {
  if grep -Ei '^(server|x-server|x-powered-by|x-aspnet-version|x-aspnetmvc-version|x-generator|x-runtime|via|x-backend-server|x-served-by|x-nextjs-[^:]+|x-upstream-server|proxy-status):' "$1"; then
    echo "Unexpected server fingerprint in response" >&2
    return 1
  fi
}
assert_no_fingerprint "$qa/redirect"

for tls in 1.2 1.3; do
  docker exec "$cid" curl -fsS --http2 --tlsv"$tls" --tls-max "$tls" --resolve hc-qa.localhost:443:127.0.0.1 --cacert /data/caddy/pki/authorities/local/root.crt -D /dev/stderr https://hc-qa.localhost/ > "$qa/body" 2> "$qa/headers"
  grep -Fx hypercord-qa-ok "$qa/body"
  grep -Eq '^HTTP/2 200' "$qa/headers"
  grep -qi '^strict-transport-security:' "$qa/headers"
  grep -qi '^content-security-policy:' "$qa/headers"
  assert_no_fingerprint "$qa/headers"
  grep -qi '^x-request-id: fixture-request' "$qa/headers"
  grep -qi '^cache-control: no-store' "$qa/headers"
  grep -qi '^set-cookie: fixture=1;' "$qa/headers"

  printf 'TLS %s, HTTP/2 reverse proxy and security headers: PASS\n' "$tls"
done
docker exec "$cid" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
https_check "$cid"
printf 'Privileged ports, read-only rootfs, capabilities, CA persistence and reload: PASS\n'

https_headers() {
  docker exec "$cid" curl -sS --max-time 5 --resolve hc-qa.localhost:443:127.0.0.1 \
    --cacert /data/caddy/pki/authorities/local/root.crt -D /dev/stderr "$@" > "$qa/body" 2> "$qa/headers"
  assert_no_fingerprint "$qa/headers"
}
for spec in redirect:307 missing:404 failure:500; do
  path=${spec%:*}
  status=${spec#*:}
  https_headers "https://hc-qa.localhost/$path"
  grep -Eq "^HTTP/2 $status" "$qa/headers"
  grep -qi '^x-request-id: fixture-request' "$qa/headers"
done
nonce=$(openssl rand -base64 16)
expected_accept=$(printf '%s' "${nonce}258EAFA5-E914-47DA-95CA-C5AB0DC85B11" | openssl dgst -sha1 -binary | openssl base64 -A)
https_headers --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H "Sec-WebSocket-Key: $nonce" \
  https://hc-qa.localhost/ws
grep -Eq '^HTTP/1.1 101 ' "$qa/headers"
actual_accept=$(awk 'tolower($1)=="sec-websocket-accept:" {sub(/\r$/, "", $2); print $2}' "$qa/headers")
[[ "$actual_accept" == "$expected_accept" ]]
python3 - "$qa/body" <<'PYTHON'
import sys
from pathlib import Path
assert Path(sys.argv[1]).read_bytes() == b"\x81\x02ok"
PYTHON
"${compose[@]}" stop server
https_headers https://hc-qa.localhost/
grep -Eq '^HTTP/2 502' "$qa/headers"
echo 'Upstream redirects/errors, WebSocket upgrade and proxy-generated 502: PASS'
