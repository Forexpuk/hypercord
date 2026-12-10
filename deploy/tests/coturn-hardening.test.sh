#!/usr/bin/env bash
# Exercise the production coturn service profile without binding host ports.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
qa=$(mktemp -d)
project="hc-turn-qa-$$"
compose=(docker compose --project-name "$project" -f "$qa/isolated.json")
cleanup() {
  docker rm -fv "$project-client" "$project-peer" >/dev/null 2>&1 || true
  if [[ -f "$qa/isolated.json" ]]; then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf -- "$qa"
}
trap cleanup EXIT
mkdir -p "$qa/deploy/coturn" "$qa/tls"
chmod 0755 "$qa/tls"
cp "$repo/deploy/docker-compose.yml" "$qa/deploy/"
cp "$repo/deploy/coturn/turnserver.conf" "$qa/deploy/coturn/"
# Verbose mode is limited to the disposable test fixture so failures include
# Coturn's protocol-level rejection reason without changing production config.
printf 'verbose\n' >> "$qa/deploy/coturn/turnserver.conf"
cat > "$qa/.env" <<'ENV'
DOMAIN=turn-qa.invalid
HYPERCORD_IMAGE=hypercord:qa-unused
TURN_SECRET=synthetic-local-qa-only-0123456789abcdef
TURN_REALM=turn-qa.invalid
ENV
bash "$repo/deploy/render-coturn-config.sh" "$qa/.env" "$qa/deploy/coturn/turnserver.conf"
# Match the production root:65533 / 0440 secret-file contract. The pinned
# Coturn image runs as nobody:nogroup, so its primary group must read the file.
sudo chown root:65533 "$qa/deploy/coturn/turnserver.conf"
sudo chmod 0440 "$qa/deploy/coturn/turnserver.conf"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=turn-qa.invalid \
  -keyout "$qa/tls/key.pem" -out "$qa/tls/cert.pem" 2>/dev/null
# This disposable fixture is readable by the image's non-root UID only through
# the bind mount; its host parent is a private mktemp directory.
chmod 0644 "$qa/tls/key.pem" "$qa/tls/cert.pem"
chmod 0755 "$qa/deploy" "$qa/deploy/coturn"
docker compose --env-file "$qa/.env" -f "$qa/deploy/docker-compose.yml" config --format json > "$qa/resolved.json"
if ! jq -e '.services.coturn | .read_only == true and .cap_drop == ["ALL"] and .cap_add == ["NET_BIND_SERVICE"] and (.security_opt | index("no-new-privileges:true") != null) and (.command | index("--pidfile=/tmp/turnserver.pid") != null) and (all(.command[]; (startswith("--static-auth-secret=") | not) and (startswith("--realm=") | not)))' "$qa/resolved.json" >/dev/null; then
  echo 'coturn runtime hardening profile is missing or incomplete' >&2
  exit 1
fi
sudo grep -qx 'realm=turn-qa.invalid' "$qa/deploy/coturn/turnserver.conf"
sudo grep -qx 'static-auth-secret=synthetic-local-qa-only-0123456789abcdef' "$qa/deploy/coturn/turnserver.conf"
sudo grep -qx 'min-port=49160' "$qa/deploy/coturn/turnserver.conf"
sudo grep -qx 'max-port=49200' "$qa/deploy/coturn/turnserver.conf"
image=$(jq -er '.services.coturn.image' "$qa/resolved.json")
# Keep all runtime hardening options and the real TURN config. Change only
# network isolation, restart policy and the mounts/arguments for test TLS.
jq --arg config "$qa/deploy/coturn/turnserver.conf" --arg tls "$qa/tls" '
  {services:{coturn:(.services.coturn | del(.network_mode, .networks) | .restart="no" | .networks=["qa"] | .volumes=[{type:"bind",source:$config,target:"/etc/coturn/turnserver.conf",read_only:true},{type:"bind",source:$tls,target:"/qa",read_only:true}] | .command += ["--cert=/qa/cert.pem","--pkey=/qa/key.pem"])},networks:{qa:{internal:true}}}
' "$qa/resolved.json" > "$qa/isolated.json"
"${compose[@]}" up -d --no-deps coturn
cid=$("${compose[@]}" ps -q coturn)
# Verify the image's configured non-root user can read the production-mode config.
docker exec "$cid" sh -ec 'test "$(id -g)" -eq 65533; test -r /etc/coturn/turnserver.conf'
docker inspect "$cid" | jq -e '
  .[0].Config.Cmd
  | all(.[]; (contains("static-auth-secret") | not) and (startswith("--realm=") | not))
' >/dev/null
docker inspect "$cid" | jq -e '
  .[0].Config.Env
  | all(.[]; (startswith("TURN_SECRET=") | not) and (startswith("TURN_REALM=") | not))
' >/dev/null
process_args=$(docker top "$cid" -eo pid,args)
if grep -Eq -- '--static-auth-secret=|--realm=' <<<"$process_args"; then
  echo 'coturn process arguments expose TURN credentials or realm' >&2
  exit 1
fi
for ((i=0;i<30;i++)); do
  if docker exec "$cid" test -s /tmp/turnserver.pid 2>/dev/null; then break; fi
  sleep 1
done
if ! docker exec "$cid" sh -ec 'test -s /tmp/turnserver.pid; test -w /tmp; test -w /var/lib/coturn; grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/1/status; grep -Eq "^CapEff:[[:space:]]+0+$" /proc/1/status; grep -Eq "^CapBnd:[[:space:]]+0000000000000400$" /proc/1/status'; then
  "${compose[@]}" logs coturn >&2
  exit 1
fi
docker inspect "$cid" | jq -e '.[0].HostConfig | .ReadonlyRootfs == true and .CapDrop == ["ALL"] and (.CapAdd | length == 1) and (.CapAdd[0] | test("^(CAP_)?NET_BIND_SERVICE$"))' >/dev/null
if docker exec --user 0 "$cid" touch /etc/hc-turn-qa 2>/dev/null; then
  echo 'coturn root filesystem is writable' >&2
  exit 1
fi
network=$(docker inspect "$cid" | jq -er '.[0].NetworkSettings.Networks | keys | .[0]')
ip=$(docker inspect "$cid" | jq -er '.[0].NetworkSettings.Networks | to_entries | .[0].value.IPAddress')
# Use an independently ready echo peer, not two allocations racing to bind
# channels and permissions inside turnutils_uclient's client-to-client mode.
docker run -d --name "$project-peer" --network "$network" --entrypoint turnutils_peer "$image" -v >/dev/null
peer_ip=$(docker inspect "$project-peer" | jq -er '.[0].NetworkSettings.Networks | to_entries | .[0].value.IPAddress')
for ((i=0;i<15;i++)); do
  if docker exec "$project-peer" sh -c 'grep -qi ":0D98 " /proc/net/udp /proc/net/udp6'; then break; fi
  sleep 1
done
docker exec "$project-peer" sh -c 'grep -qi ":0D98 " /proc/net/udp /proc/net/udp6'
show_transport_diagnostics() {
  echo '=== turnutils_uclient output ===' >&2
  cat "$qa/client.log" >&2 || true
  echo '=== Coturn server logs ===' >&2
  "${compose[@]}" logs --no-color coturn >&2 || true
  echo '=== TURN peer logs ===' >&2
  docker logs "$project-peer" >&2 || true
}
for transport in UDP TCP TLS; do
  flags=()
  case "$transport" in
    TCP) flags=(-t);;
    TLS) flags=(-t -S -E /qa/cert.pem);;
  esac
  if ! timeout --kill-after=3s 20s docker run --rm --name "$project-client" --network "$network" \
    --mount "type=bind,src=$qa/tls/cert.pem,dst=/qa/cert.pem,readonly" --entrypoint turnutils_uclient "$image" \
    "${flags[@]}" -v -c -m 1 -n 5 -e "$peer_ip" -r 3480 -W synthetic-local-qa-only-0123456789abcdef -u qa "$ip" > "$qa/client.log" 2>&1; then
    show_transport_diagnostics
    exit 1
  fi
  if ! grep -q 'tot_send_msgs=5, tot_recv_msgs=5' "$qa/client.log" || ! grep -q 'Total lost packets 0 ' "$qa/client.log"; then
    show_transport_diagnostics
    exit 1
  fi
  printf '%s: 5/5 packets received, no packet loss\n' "$transport"
done
