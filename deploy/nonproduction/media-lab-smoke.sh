#!/usr/bin/env bash
# Private disposable test: no public endpoints, host port binds, or production secrets.
set -euo pipefail
set +x
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image=${1:-}
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Expected a local immutable image ID" >&2; exit 2; }
docker image inspect "$image" >/dev/null
turn_image=$(sed -n 's/^    image: \(coturn\/coturn:.*\)$/\1/p' ../docker-compose.yml)
[[ $turn_image =~ ^coturn\/coturn:[^@]+@sha256:[0-9a-f]{64}$ ]]
docker image inspect "$turn_image" >/dev/null
inventory=tests/fixtures/media-plan.json
python3 media_plan.py "$inventory"
prefix="hc-media-lab-$(openssl rand -hex 8)"
work=$(mktemp -d)
chmod 0700 "$work"
umask 077
project() { printf '%s-%s' "$prefix" "$1"; }
field() { jq -er --arg env "$1" --arg field "$2" '.environments[$env][$field]' "$inventory"; }
compose() {
  local env=$1 name
  shift
  name=$(project "$env")
  NONPROD_EDGE_NETWORK="${name}_edge" NONPROD_IMAGE="$image" NONPROD_ENV_FILE="$work/$env/app.env" \
    NONPROD_UPSTREAM="hypercord-$env-upstream" NONPROD_CPU_LIMIT=0.5 NONPROD_MEMORY_LIMIT=256m \
    NONPROD_SFU_UDP_PORT="$(field "$env" sfu_udp_port)" NONPROD_SFU_TCP_PORT="$(field "$env" sfu_tcp_port)" \
    NONPROD_TURN_HOST="$(field "$env" turn_host)" NONPROD_TURN_PORT="$(field "$env" turn_port)" \
    NONPROD_TURN_TLS_PORT="$(field "$env" turn_tls_port)" NONPROD_TURN_CONFIG="$work/$env/turn.conf" \
    NONPROD_TURN_TLS_DIR="$work/$env/tls" docker compose --env-file /dev/null -p "$name" \
    -f compose.vps.yml -f compose.media-lab.yml "$@"
}
cleanup() {
  local status=$? env name container
  trap - EXIT
  for env in development staging; do
    name=$(project "$env")
    for container in "$name-peer" "$name-client"; do
      if docker container inspect "$container" >/dev/null 2>&1; then
        docker rm -fv "$container" >/dev/null || status=1
      fi
    done
    if [[ -f "$work/$env/app.env" && -f "$work/$env/turn.conf" ]]; then
      compose "$env" down --volumes >/dev/null || status=1
    fi
    if docker network inspect "${name}_edge" >/dev/null 2>&1; then
      docker network rm "${name}_edge" >/dev/null || status=1
    fi
    rm -f -- "$work/$env/app.env" "$work/$env/turn.conf" "$work/$env/tls/cert.pem" "$work/$env/tls/key.pem" "$work/$env/client.log"
    if [[ -d "$work/$env/tls" ]]; then rmdir "$work/$env/tls" || status=1; fi
    if [[ -d "$work/$env" ]]; then rmdir "$work/$env" || status=1; fi
  done
  rmdir "$work" || status=1
  exit "$status"
}
trap cleanup EXIT
for env in development staging; do
  mkdir -p "$work/$env/tls"
  secret=$(openssl rand -hex 32)
  host=$(field "$env" turn_host)
  realm=$(field "$env" turn_realm)
  printf 'SETUP_TOKEN=%s\nMCP_ENABLED=false\nTURN_SECRET=%s\nTURN_REALM=%s\n' \
    "$(openssl rand -hex 32)" "$secret" "$realm" >"$work/$env/app.env"
  # These credentials and keys are generated only for this disposable network.
  # Never copy a production configuration or certificate into this fixture.
  cat >"$work/$env/turn.conf" <<CONF
listening-port=$(field "$env" turn_port)
tls-listening-port=$(field "$env" turn_tls_port)
min-port=$(field "$env" relay_min)
max-port=$(field "$env" relay_max)
realm=$realm
static-auth-secret=$secret
fingerprint
use-auth-secret
no-multicast-peers
no-cli
no-tlsv1
no-tlsv1_1
no-dtls
stale-nonce=600
relay-threads=1
total-quota=8
user-quota=4
cert=/qa/tls/cert.pem
pkey=/qa/tls/key.pem
CONF
  unset secret
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$host" \
    -addext "subjectAltName=DNS:$host" -keyout "$work/$env/tls/key.pem" \
    -out "$work/$env/tls/cert.pem" 2>/dev/null
  openssl verify -CAfile "$work/$env/tls/cert.pem" -verify_hostname "$host" "$work/$env/tls/cert.pem" >/dev/null
  # The host parent is private; only disposable, non-production files are
  # readable by the image's non-root UID through its individual bind mounts.
  chmod 0755 "$work/$env/tls"
  chmod 0644 "$work/$env/turn.conf" "$work/$env/tls/"*.pem
  name=$(project "$env")
  docker network create --internal "${name}_edge" >/dev/null
  compose "$env" config --quiet
  compose "$env" up -d --wait --wait-timeout 90
done
# Verify actual bound SFU TCP/UDP mux sockets, not only configured env vars.
socket_bound() {
  local cid=$1 protocol=$2 port=$3 state=$4 hex
  printf -v hex '%04X' "$port"
  docker exec "$cid" cat "/proc/net/$protocol" | awk -v p=":$hex" -v s="$state" '
    $2 ~ (p "$") && $4 == s {found=1}
    END {exit !found}'
}
turn_ip() {
  docker inspect --format "{{(index .NetworkSettings.Networks \"$2\").IPAddress}}" "$1"
}
for env in development staging; do
  name=$(project "$env")
  app=$(compose "$env" ps -q nonprod-app)
  turn=$(compose "$env" ps -q nonprod-turn)
  net="${name}_media_lab"
  [[ -n $app && -n $turn && $(docker network inspect --format '{{.Internal}}' "$net") == true ]]
  for cid in "$app" "$turn"; do
    [[ $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$cid") == 0 ]]
    [[ $(docker inspect --format '{{.HostConfig.Privileged}}' "$cid") == false ]]
  done
  [[ $(docker inspect --format '{{len .NetworkSettings.Networks}}' "$turn") == 1 ]]
  [[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$turn") == true ]]
  socket_bound "$app" udp "$(field "$env" sfu_udp_port)" 07
  socket_bound "$app" tcp "$(field "$env" sfu_tcp_port)" 0A
  docker exec "$app" wget -q -O /dev/null http://127.0.0.1:8080/healthz
  for ((i=0;i<20;i++)); do
    if socket_bound "$turn" udp "$(field "$env" turn_port)" 07 && socket_bound "$turn" tcp "$(field "$env" turn_tls_port)" 0A; then break; fi
    sleep 1
  done
  socket_bound "$turn" udp "$(field "$env" turn_port)" 07
  socket_bound "$turn" tcp "$(field "$env" turn_tls_port)" 0A
  echo "$env: SFU UDP/TCP and TURN UDP/TLS listeners present; no published ports"
  docker run -d --name "$name-peer" --network "$net" --entrypoint turnutils_peer "$turn_image" >/dev/null
  peer_ip=$(turn_ip "$name-peer" "$net")
  server_ip=$(turn_ip "$turn" "$net")
  [[ -n $peer_ip && -n $server_ip ]]
  for ((i=0;i<15;i++)); do
    if socket_bound "$name-peer" udp 3480 07; then break; fi
    sleep 1
  done
  socket_bound "$name-peer" udp 3480 07
  secret=$(sed -n 's/^TURN_SECRET=//p' "$work/$env/app.env")
  for transport in UDP TCP TLS; do
    flags=()
    port=$(field "$env" turn_port)
    case "$transport" in
      TCP) flags=(-t);;
      TLS) flags=(-t -S -E /qa/cert.pem); port=$(field "$env" turn_tls_port);;
    esac
    # The only target is our synthetic echo peer on the disposable bridge.
    # turnutils receives an ephemeral synthetic lab secret, never a production secret.
    if ! timeout --kill-after=3s 20s docker run --rm --name "$name-client" --network "$net" \
      --mount "type=bind,src=$work/$env/tls/cert.pem,dst=/qa/cert.pem,readonly" \
      --entrypoint turnutils_uclient "$turn_image" "${flags[@]}" -v -p "$port" -c -m 1 -n 5 \
      -e "$peer_ip" -r 3480 -W "$secret" -u qa "$server_ip" >"$work/$env/client.log" 2>&1; then
      echo "$env $transport: TURN client failed" >&2
      tail -15 "$work/$env/client.log" >&2
      exit 1
    fi
    grep -q 'tot_send_msgs=5, tot_recv_msgs=5' "$work/$env/client.log"
    grep -q 'Total lost packets 0 ' "$work/$env/client.log"
    # Check the real allocated relay endpoint, not merely the config file.
    python3 - "$work/$env/client.log" "$(field "$env" relay_min)" "$(field "$env" relay_max)" <<'PYTHON'
import re
import sys
from pathlib import Path

log = Path(sys.argv[1]).read_text(errors="replace")
ports = [int(value) for value in re.findall(
    r"(?im)received relay addr[^\n]*?:(\d+)\s*$", log)]
assert ports, "TURN client did not report a relay endpoint"
assert all(int(sys.argv[2]) <= port <= int(sys.argv[3]) for port in ports), ports
PYTHON
    echo "$env $transport: 5/5 packets received in assigned relay range"
  done
  unset secret
  other=development
  [[ $env != development ]] || other=staging
  other_name=$(project "$other")
  other_app=$(compose "$other" ps -q nonprod-app)
  other_ip=$(turn_ip "$other_app" "${other_name}_media_lab")
  [[ -n $other_ip && $other_ip != "$peer_ip" ]]
  if docker exec "$app" wget -T 2 -q -O /dev/null "http://$other_ip:8080/healthz"; then
    echo "$env: cross-contour application connection unexpectedly succeeded" >&2
    exit 1
  fi
  echo "$env: cross-contour media-network HTTP denied"
done
# Independent certificates and secrets are generated separately.
[[ $(sha256sum "$work/development/tls/cert.pem" | cut -d' ' -f1) != "$(sha256sum "$work/staging/tls/cert.pem" | cut -d' ' -f1)" ]]
[[ $(sed -n 's/^TURN_SECRET=//p' "$work/development/app.env") != "$(sed -n 's/^TURN_SECRET=//p' "$work/staging/app.env")" ]]
echo "PASS: two isolated media labs, independent SFU listeners and authenticated TURN UDP/TCP/TLS"
