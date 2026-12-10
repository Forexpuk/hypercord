#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
[[ $EUID -eq 0 ]] || { echo 'Run this test as root.' >&2; exit 1; }
real_docker=$(command -v docker)
qa=$(mktemp -d)
cleanup() { rm -rf -- "$qa"; }
trap cleanup EXIT

install_dir="$qa/install"
mkdir -p "$install_dir/deploy/coturn" "$install_dir/deploy/coturn/certs" "$install_dir/deploy"
cp "$repo/deploy/docker-compose.yml" "$install_dir/deploy/docker-compose.yml"
cp "$repo/deploy/Caddyfile" "$install_dir/deploy/Caddyfile"
cp "$repo/deploy/coturn/turnserver.conf" "$install_dir/deploy/coturn/turnserver.conf"
cp "$repo/deploy/render-coturn-config.sh" "$install_dir/deploy/render-coturn-config.sh"
cp "$repo/deploy/migrate-turn-secret.sh" "$install_dir/deploy/migrate-turn-secret.sh"
cp "$repo/deploy/rotate-turn-secret.sh" "$install_dir/deploy/rotate-turn-secret.sh"
printf '{}\n' > "$install_dir/firebase-sa.json"
cat > "$install_dir/.env" <<'ENV'
DOMAIN=turn-qa.invalid
TURN_REALM=turn-qa.invalid
TURN_SECRET=synthetic-rotation-secret-before-00000000000000000000
SFU_UDP_PORT=50000
SFU_TCP_PORT=50000
SFU_NAT_1TO1_IP=auto
ENV
cat > "$install_dir/deploy/image.env" <<'ENV'
HYPERCORD_IMAGE=hypercord:qa-unused
ENV
bash "$install_dir/deploy/render-coturn-config.sh" "$install_dir/.env" "$install_dir/deploy/coturn/turnserver.conf" >/dev/null
chown root:root "$install_dir/.env"
chmod 0600 "$install_dir/.env"
chown root:65533 "$install_dir/deploy/coturn/turnserver.conf"
chmod 0440 "$install_dir/deploy/coturn/turnserver.conf"
chmod 0640 "$install_dir/deploy/image.env"

mock_bin="$qa/mock-bin"
mkdir -p "$mock_bin"
cat > "$mock_bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
state_file=${TEST_DOCKER_STATE:?}
log_file=${TEST_DOCKER_LOG:?}
if [[ ${1:-} == compose ]]; then
  shift
  printf 'compose %s\n' "$*" >> "$log_file"
  if [[ " $* " == *' config '* ]]; then
    exec "$TEST_REAL_DOCKER" compose "$@"
  fi
  if [[ " $* " == *' stop server coturn '* ]]; then
    : > "${state_file}-stopped"
    exit 0
  fi
  if [[ " $* " == *' up '* && " $* " == *' server '* && " $* " == *' coturn '* ]]; then
    : > "${state_file}-coturn"
    : > "${state_file}-server"
    exit 0
  fi
  if [[ " $* " == *' up '* && " $* " == *' coturn '* ]]; then
    count_file="${state_file}-coturn-count"
    count=$(cat "$count_file" 2>/dev/null || echo 0)
    count=$((count + 1))
    printf '%s\n' "$count" > "$count_file"
    : > "${state_file}-coturn"
    if (( count >= 2 )); then : > "${state_file}-coturn-rollback"; fi
    exit 0
  fi
  if [[ " $* " == *' up '* && " $* " == *' server '* ]]; then
    count_file="${state_file}-server-count"
    count=$(cat "$count_file" 2>/dev/null || echo 0)
    count=$((count + 1))
    printf '%s\n' "$count" > "$count_file"
    : > "${state_file}-server"
    if (( count >= 2 )); then : > "${state_file}-server-rollback"; fi
    exit 0
  fi
  if [[ " $* " == *' ps -q server '* ]]; then
    if [[ -e "${state_file}-server-rollback" ]]; then echo server-rollback
    elif [[ -e "${state_file}-server" ]]; then echo server-new
    else echo server-old; fi
    exit 0
  fi
  if [[ " $* " == *' ps -q coturn '* ]]; then
    if [[ -e "${state_file}-coturn-rollback" ]]; then echo coturn-rollback
    elif [[ -e "${state_file}-coturn" ]]; then echo coturn-new
    else echo coturn-old; fi
    exit 0
  fi
  echo "unexpected docker compose invocation: $*" >&2
  exit 90
fi
if [[ ${1:-} == inspect ]]; then
  shift
  format=$2
  id=$3
  case "$format" in
    '{{.State.Running}}')
      if [[ -e "${state_file}-stopped" && ( "$id" == server-old || "$id" == coturn-old ) ]]; then echo false; else echo true; fi
      ;;
    '{{.Image}}')
      if [[ "$id" == server-* ]]; then echo sha256:server-image; else echo sha256:coturn-image; fi
      ;;
    '{{.State.Health.Status}}')
      if [[ ${TEST_FAIL_NEW_SERVER_HEALTH:-0} == 1 && "$id" == server-new ]]; then echo unhealthy; else echo healthy; fi
      ;;
    '{{json .Config.Cmd}}')
      if [[ ${TEST_LEGACY_COTURN_ARGS:-0} == 1 && "$id" == coturn-* ]]; then
        echo '["--static-auth-secret","synthetic-test-secret","--realm","turn-qa.invalid"]'
      else
        echo '["-c","/etc/coturn/turnserver.conf","--pidfile=/tmp/turnserver.pid"]'
      fi
      ;;
    '{{json .Config.Env}}')
      if [[ "$id" == coturn-* && ${TEST_LEGACY_COTURN_ARGS:-0} == 1 ]]; then
        echo '["TURN_SECRET=synthetic-test-secret","TURN_REALM=turn-qa.invalid"]'
      elif [[ "$id" == coturn-* ]]; then
        echo '[]'
      else
        python3 - "$TEST_INSTALL_DIR/.env" <<'PYENV'
import json, sys
values = []
for line in open(sys.argv[1], encoding="utf-8"):
    if line.startswith(("TURN_SECRET=", "TURN_REALM=")):
        values.append(line.rstrip("\n"))
print(json.dumps(values))
PYENV
      fi
      ;;
    *) echo "unexpected docker inspect format: $format" >&2; exit 91 ;;
  esac
  exit 0
fi
if [[ ${1:-} == image && ${2:-} == inspect ]]; then
  image_ref=${@: -1}
  case "$image_ref" in
    hypercord:qa-unused)
      if [[ ${TEST_IMAGE_MISMATCH:-0} == 1 ]]; then echo sha256:wrong-server-image; else echo sha256:server-image; fi
      ;;
    coturn/*) echo sha256:coturn-image ;;
    *) echo "unexpected image inspect reference: $image_ref" >&2; exit 93 ;;
  esac
  exit 0
fi
if [[ ${1:-} == top ]]; then
  echo 'PID COMMAND'
  if [[ ${TEST_LEGACY_COTURN_ARGS:-0} == 1 ]]; then
    echo '1 turnserver --static-auth-secret synthetic-test-secret --realm turn-qa.invalid'
  else
    echo '1 turnserver -c /etc/coturn/turnserver.conf --pidfile=/tmp/turnserver.pid'
  fi
  exit 0
fi
echo "unexpected docker invocation: $*" >&2
exit 92
MOCK
chmod 0755 "$mock_bin/docker"
export TEST_REAL_DOCKER="$real_docker"
export TEST_DOCKER_STATE="$qa/recreated"
export TEST_DOCKER_LOG="$qa/docker.log"
export TEST_INSTALL_DIR="$install_dir"
export PATH="$mock_bin:$PATH"

# Refuse to rotate while the currently running Coturn still exposes legacy argv/env.
export TEST_LEGACY_COTURN_ARGS=1
if bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'rotation preflight accepted a Coturn process with legacy secret arguments' >&2
  exit 1
fi
unset TEST_LEGACY_COTURN_ARGS

# Refuse to rotate if image.env resolves to a different local image than the
# containers currently serving production. No credential or service mutation is allowed.
mismatch_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
mismatch_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
: > "$TEST_DOCKER_LOG"
export TEST_IMAGE_MISMATCH=1
if bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'rotation preflight accepted a Compose image reference that differs from the running server image' >&2
  exit 1
fi
unset TEST_IMAGE_MISMATCH
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$mismatch_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$mismatch_config_hash" ]]
if grep -Eq 'compose .* (stop|up) ' "$TEST_DOCKER_LOG"; then
  echo 'image mismatch preflight attempted to stop or recreate production services' >&2
  exit 1
fi

# Read-only preflight must not alter either credential file.
env_hash_before=$(sha256sum "$install_dir/.env" | awk '{print $1}')
config_hash_before=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
bash "$install_dir/deploy/rotate-turn-secret.sh" --check "$install_dir" >/dev/null
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$env_hash_before" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$config_hash_before" ]]

# A file-only rotation must be rejected; the operation always recreates both consumers.
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply "$install_dir" >/dev/null 2>&1; then
  echo 'rotation accepted --apply without --restart' >&2
  exit 1
fi

# Rotation and migration must also serialize against the production deploy lock.
deploy_lock_file="$install_dir/deploy/.deploy.lock"
deploy_lock_ready="$qa/deploy-lock.ready"
: > "$deploy_lock_file"
chmod 0600 "$deploy_lock_file"
# shellcheck disable=SC2016
flock -n "$deploy_lock_file" bash -c 'printf ready > "$1"; sleep 2' _ "$deploy_lock_ready" &
deploy_lock_pid=$!
for _ in $(seq 1 100); do
  [[ -e "$deploy_lock_ready" ]] && break
  sleep 0.02
done
[[ -e "$deploy_lock_ready" ]] || { echo 'failed to acquire production deploy lock' >&2; exit 1; }
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >/dev/null 2>&1; then
  echo 'rotation proceeded while a production deployment held .deploy.lock' >&2
  exit 1
fi
if bash "$install_dir/deploy/migrate-turn-secret.sh" --apply "$install_dir" >/dev/null 2>&1; then
  echo 'migration proceeded while a production deployment held .deploy.lock' >&2
  exit 1
fi
wait "$deploy_lock_pid"
rm -f -- "$deploy_lock_file"

# Migration and rotation must serialize on one lock before either can read/write credentials.
lock_file="$install_dir/.turn-secret-operation.lock"
lock_ready="$qa/turn-operation-lock.ready"
: > "$lock_file"
chmod 0600 "$lock_file"
# The child shell must expand $1 after flock starts it, not in this parent shell.
# shellcheck disable=SC2016
flock -n "$lock_file" bash -c 'printf ready > "$1"; sleep 2' _ "$lock_ready" &
lock_pid=$!
for _ in $(seq 1 100); do
  [[ -e "$lock_ready" ]] && break
  sleep 0.02
done
[[ -e "$lock_ready" ]] || { echo 'failed to acquire shared TURN operation lock' >&2; exit 1; }
locked_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
locked_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >/dev/null 2>&1; then
  echo 'rotation proceeded while another TURN operation held the shared lock' >&2
  exit 1
fi
if bash "$install_dir/deploy/migrate-turn-secret.sh" --apply "$install_dir" >/dev/null 2>&1; then
  echo 'migration proceeded while another TURN operation held the shared lock' >&2
  exit 1
fi
wait "$lock_pid"
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$locked_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$locked_config_hash" ]]

# A renderer failure after the .env replacement but before service stop must
# restore files without disrupting the still-running old containers.
renderer_original="$qa/render-coturn-config.original.sh"
renderer_fail_marker="$qa/render-coturn-config.first-call"
cp "$install_dir/deploy/render-coturn-config.sh" "$renderer_original"
cat > "$install_dir/deploy/render-coturn-config.sh" <<'FAIL_RENDERER'
#!/usr/bin/env bash
set -euo pipefail
if [[ ! -e "${TEST_RENDER_FAIL_MARKER:?}" ]]; then
  : > "$TEST_RENDER_FAIL_MARKER"
  exec bash "$TEST_RENDER_ORIGINAL" "$@"
fi
exit 88
FAIL_RENDERER
chown root:root "$install_dir/deploy/render-coturn-config.sh"
chmod 0755 "$install_dir/deploy/render-coturn-config.sh"
export TEST_RENDER_ORIGINAL="$renderer_original"
export TEST_RENDER_FAIL_MARKER="$renderer_fail_marker"
: > "$TEST_DOCKER_LOG"
pre_stop_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
pre_stop_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >/dev/null 2>&1; then
  echo 'rotation unexpectedly succeeded when the second renderer invocation failed' >&2
  exit 1
fi
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$pre_stop_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$pre_stop_config_hash" ]]
if grep -Eq '(stop server coturn$|up -d --no-deps --force-recreate --pull never (coturn|server)$)' "$TEST_DOCKER_LOG"; then
  echo 'pre-stop validation failure unnecessarily restarted live services' >&2
  exit 1
fi
cp "$renderer_original" "$install_dir/deploy/render-coturn-config.sh"
chown root:root "$install_dir/deploy/render-coturn-config.sh"
chmod 0755 "$install_dir/deploy/render-coturn-config.sh"
unset TEST_RENDER_ORIGINAL TEST_RENDER_FAIL_MARKER

# Successful rotation must replace the secret, update Coturn config, and recreate both services.
bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >/dev/null
new_secret=$(sed -n 's/^TURN_SECRET=//p' "$install_dir/.env")
[[ "$new_secret" =~ ^[a-f0-9]{64}$ ]]
[[ "$new_secret" != synthetic-rotation-secret-before-00000000000000000000 ]]
grep -qx "static-auth-secret=$new_secret" "$install_dir/deploy/coturn/turnserver.conf"
if grep -Fq "$new_secret" "$TEST_DOCKER_LOG"; then
  echo 'new TURN secret leaked into Docker command log' >&2
  exit 1
fi
coturn_up_line=$(grep -n -- 'up -d --no-deps --force-recreate --pull never coturn$' "$TEST_DOCKER_LOG" | tail -1 | cut -d: -f1)
server_up_line=$(grep -n -- 'up -d --no-deps --force-recreate --pull never server$' "$TEST_DOCKER_LOG" | tail -1 | cut -d: -f1)
[[ -n "$coturn_up_line" && -n "$server_up_line" && $coturn_up_line -lt $server_up_line ]]
[[ -d "$install_dir/backups" ]]
backup=$(find "$install_dir/backups" -mindepth 1 -maxdepth 1 -type d -name 'turn-secret-rotation.*' -print -quit)
[[ -n "$backup" ]]
[[ "$(stat -c '%u:%g:%a' "$backup")" == '0:0:700' ]]
[[ "$(stat -c '%u:%g:%a' "$backup/.env")" == '0:0:600' ]]
[[ "$(stat -c '%u:%g:%a' "$backup/turnserver.conf")" == '0:65533:440' ]]

# A failed new server health check must restore the previous secret and config.
old_env_hash=$(sha256sum "$install_dir/.env" | awk '{print $1}')
old_config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
rm -f "$TEST_DOCKER_STATE-server" "$TEST_DOCKER_STATE-coturn" "$TEST_DOCKER_STATE-stopped" \
  "$TEST_DOCKER_STATE-server-count" "$TEST_DOCKER_STATE-coturn-count" \
  "$TEST_DOCKER_STATE-server-rollback" "$TEST_DOCKER_STATE-coturn-rollback"
export TEST_FAIL_NEW_SERVER_HEALTH=1
rollback_log="$qa/rollback.log"
if bash "$install_dir/deploy/rotate-turn-secret.sh" --apply --restart "$install_dir" >"$rollback_log" 2>&1; then
  echo 'rotation unexpectedly succeeded with an unhealthy replacement server' >&2
  exit 1
fi
unset TEST_FAIL_NEW_SERVER_HEALTH
grep -q 'Rollback verified: previous images restored, Coturn is running, and HyperCord is healthy' "$rollback_log"
[[ "$(sha256sum "$install_dir/.env" | awk '{print $1}')" == "$old_env_hash" ]]
[[ "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" == "$old_config_hash" ]]
rollback_coturn_line=$(grep -n -- 'up -d --no-deps --force-recreate --pull never coturn$' "$TEST_DOCKER_LOG" | tail -1 | cut -d: -f1)
rollback_server_line=$(grep -n -- 'up -d --no-deps --force-recreate --pull never server$' "$TEST_DOCKER_LOG" | tail -1 | cut -d: -f1)
[[ -n "$rollback_coturn_line" && -n "$rollback_server_line" && $rollback_coturn_line -lt $rollback_server_line ]]

printf 'TURN rotation tests: PASS (legacy-process refusal, read-only check, pre-stop failure isolation, successful rotation, Coturn-first restart, verified service/image/health rollback, secret redaction).\n'
