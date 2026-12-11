#!/usr/bin/env bash
# Rotate HyperCord's TURN shared secret and recreate only server + Coturn.
# Default is read-only. A production rotation requires explicit --apply --restart.
set -Eeuo pipefail
set +x
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: rotate-turn-secret.sh [--check | --apply --restart] [INSTALL_DIR]

  --check     Verify the current migrated TURN configuration without changing it.
  --apply     Generate a new 256-bit TURN secret, update .env and Coturn config.
  --restart   Required with --apply; recreate only server and Coturn, then verify.
              This invalidates existing TURN credentials and interrupts active
              TURN relay sessions.
USAGE
  exit 2
}
die() { printf '[hypercord-turn-rotation] ERROR: %s\n' "$*" >&2; exit 1; }

mode=check
restart=0
install_dir_arg=''
while (($#)); do
  case "$1" in
    --check) mode=check ;;
    --apply) mode=apply ;;
    --restart) restart=1 ;;
    --help|-h) usage ;;
    --*) usage ;;
    *)
      [[ -z "$install_dir_arg" ]] || usage
      install_dir_arg=$1
      ;;
  esac
  shift
done
[[ "$mode" == apply && $restart -eq 1 || "$mode" == check && $restart -eq 0 ]] \
  || die 'Use --check alone or --apply --restart. A file-only rotation is not supported.'
[[ $EUID -eq 0 ]] || die 'Run this script as root; the TURN environment and Docker socket are root-only.'

config_file=${HYPERCORD_DEPLOY_CONFIG:-/etc/hypercord-deploy.conf}
[[ ! -L "$config_file" ]] || die 'Deployment config must not be a symlink.'
if [[ -e "$config_file" ]]; then
  [[ -f "$config_file" && -r "$config_file" ]] || die 'Deployment config must be a readable regular file.'
  [[ "$(stat -c '%u' "$config_file")" == 0 ]] || die 'Deployment config must be root-owned.'
  config_mode=$(stat -c '%a' "$config_file")
  (( (8#$config_mode & 022) == 0 )) || die 'Deployment config must not be group/world writable.'
  # This file is trusted root-owned deployment configuration, matching remote-deploy.sh.
  # shellcheck source=/dev/null
  source "$config_file"
fi
install_dir=${install_dir_arg:-${HYPERCORD_DEPLOY_DIR:-/opt/hypercord}}
[[ "$install_dir" == /* ]] || die 'Deployment directory must be an absolute path.'
compose_project=${HYPERCORD_COMPOSE_PROJECT:-deploy}
[[ "$compose_project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die 'Invalid Docker Compose project name.'

for cmd in docker jq openssl flock realpath stat mktemp cp mv chown chmod python3; do
  command -v "$cmd" >/dev/null 2>&1 || die "Required command is missing: $cmd"
done
install_dir=$(realpath -e -- "$install_dir")
env_file="$install_dir/.env"
image_env="$install_dir/deploy/image.env"
compose_file="$install_dir/deploy/docker-compose.yml"
config_file="$install_dir/deploy/coturn/turnserver.conf"
[[ ! -L "${BASH_SOURCE[0]}" ]] || die 'The rotation script must not be a symlink.'
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
rotation_script=$(realpath -e -- "${BASH_SOURCE[0]}")
renderer="$script_dir/render-coturn-config.sh"
migration="$script_dir/migrate-turn-secret.sh"
for path in "$env_file" "$image_env" "$compose_file" "$config_file" "$renderer" "$migration"; do
  [[ -f "$path" && ! -L "$path" ]] || die "Required regular file is missing: $path"
done
for dir in "$install_dir" "$install_dir/deploy" "$install_dir/deploy/coturn"; do
  [[ -d "$dir" && ! -L "$dir" ]] || die "Deployment directory must not be a symlink: $dir"
  [[ "$(stat -c '%u' "$dir")" == 0 ]] || die "Deployment directory must be root-owned: $dir"
  dir_mode=$(stat -c '%a' "$dir")
  (( (8#$dir_mode & 022) == 0 )) || die "Deployment directory must not be group/world writable: $dir"
done
for path in "$image_env" "$compose_file" "$renderer" "$migration" "$rotation_script"; do
  [[ "$(stat -c '%u' "$path")" == 0 ]] || die "Deployment file must be root-owned: $path"
  file_mode=$(stat -c '%a' "$path")
  (( (8#$file_mode & 022) == 0 )) || die "Deployment file must not be group/world writable: $path"
done

[[ "$(stat -c '%u:%g:%a' "$env_file")" == '0:0:600' ]] \
  || die '.env must be owned by root:root with mode 0600.'
[[ "$(stat -c '%u:%g:%a' "$config_file")" == '0:65533:440' ]] \
  || die 'Coturn config must be owned by root:65533 with mode 0440.'

compose() {
  docker compose \
    --env-file "$env_file" \
    --env-file "$image_env" \
    -p "$compose_project" \
    --project-directory "$install_dir/deploy" \
    -f "$compose_file" "$@"
}

container_id() {
  local service=$1 ids
  ids=$(compose ps -q "$service") || die "Unable to inspect the $service Compose service."
  [[ -n "$ids" && "$ids" != *$'\n'* ]] || die "Expected exactly one $service container."
  printf '%s' "$ids"
}

verify_coturn_runtime() {
  local coturn_id=$1 process_args
  docker inspect --format '{{json .Config.Cmd}}' "$coturn_id" \
    | jq -e 'all(.[]; ((. == "--static-auth-secret" or startswith("--static-auth-secret=") or . == "--realm" or startswith("--realm=")) | not))' >/dev/null || return 1
  docker inspect --format '{{json .Config.Env}}' "$coturn_id" \
    | jq -e 'all(.[]; (startswith("TURN_SECRET=") | not) and (startswith("TURN_REALM=") | not))' >/dev/null || return 1
  process_args=$(docker top "$coturn_id" -eo pid,args) || return 1
  ! grep -Eq -- '--static-auth-secret($|=|[[:space:]])|--realm($|=|[[:space:]])' <<<"$process_args"
}

verify_server_environment() {
  local server_id=$1
  python3 - "$env_file" "$server_id" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

env_path, container_id = sys.argv[1:]
values = {}
for line in Path(env_path).read_text(encoding="utf-8").splitlines():
    if not line or line.lstrip().startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    if key in {"TURN_SECRET", "TURN_REALM"}:
        if key in values:
            raise SystemExit(f"duplicate {key} entry in .env")
        values[key] = value
if set(values) != {"TURN_SECRET", "TURN_REALM"}:
    raise SystemExit(".env must contain exactly one TURN_SECRET and TURN_REALM")
result = subprocess.run(
    ["docker", "inspect", "--format", "{{json .Config.Env}}", container_id],
    check=True,
    capture_output=True,
    text=True,
)
container_env = json.loads(result.stdout)
for key, value in values.items():
    if container_env.count(f"{key}={value}") != 1:
        raise SystemExit(f"server container does not have the expected {key}")
PY
}

verify_rollback_services() {
  local rollback_coturn_id rollback_server_id state healthy=false

  compose up -d --no-deps --force-recreate --pull never coturn >/dev/null 2>&1 || return 1
  rollback_coturn_id=$(compose ps -q coturn 2>/dev/null) || return 1
  [[ -n "$rollback_coturn_id" && "$rollback_coturn_id" != *$'\n'* ]] || return 1
  [[ "$(docker inspect --format '{{.Image}}' "$rollback_coturn_id" 2>/dev/null)" == "$old_coturn_image" ]] || return 1
  [[ "$(docker inspect --format '{{.State.Running}}' "$rollback_coturn_id" 2>/dev/null)" == true ]] || return 1
  verify_coturn_runtime "$rollback_coturn_id" || return 1

  compose up -d --no-deps --force-recreate --pull never server >/dev/null 2>&1 || return 1
  rollback_server_id=$(compose ps -q server 2>/dev/null) || return 1
  [[ -n "$rollback_server_id" && "$rollback_server_id" != *$'\n'* ]] || return 1
  [[ "$(docker inspect --format '{{.Image}}' "$rollback_server_id" 2>/dev/null)" == "$old_server_image" ]] || return 1

  for _ in $(seq 1 30); do
    state=$(docker inspect --format '{{.State.Health.Status}}' "$rollback_server_id" 2>/dev/null || echo missing)
    if [[ "$state" == healthy ]]; then healthy=true; break; fi
    [[ "$state" != unhealthy && "$state" != missing ]] || return 1
    sleep 2
  done
  [[ "$healthy" == true ]] || return 1
  [[ "$(docker inspect --format '{{.State.Running}}' "$rollback_coturn_id" 2>/dev/null)" == true ]] || return 1
  verify_coturn_runtime "$rollback_coturn_id" || return 1
  verify_server_environment "$rollback_server_id" || return 1
  bash "$migration" --check "$install_dir" >/dev/null 2>&1 || return 1
}

# Serialize against production image deployments as well as other TURN
# operations. remote-deploy.sh uses this exact .deploy.lock path.
if [[ "$mode" == apply ]]; then
  deploy_lock_file="$install_dir/deploy/.deploy.lock"
  [[ ! -L "$deploy_lock_file" ]] || die 'The deployment lock must not be a symlink.'
  if [[ -e "$deploy_lock_file" ]]; then
    [[ -f "$deploy_lock_file" && "$(stat -c '%u' "$deploy_lock_file")" == 0 ]] \
      || die 'The deployment lock must be a root-owned regular file.'
  fi
  exec 8>>"$deploy_lock_file"
  chmod 0600 "$deploy_lock_file"
  flock -n 8 || die 'Another production deployment is in progress.'

  # Migration and rotation must hold the same lock before reading or changing
  # credential state. Otherwise they could rewrite Coturn config concurrently.
  command -v flock >/dev/null 2>&1 || die 'flock is required.'
  lock_file="$install_dir/.turn-secret-operation.lock"
  [[ ! -L "$lock_file" ]] || die 'The TURN operation lock must not be a symlink.'
  if [[ -e "$lock_file" ]]; then
    [[ -f "$lock_file" && "$(stat -c '%u' "$lock_file")" == 0 ]] \
      || die 'The TURN operation lock must be a root-owned regular file.'
  fi
  exec 9>>"$lock_file"
  chmod 0600 "$lock_file"
  flock -n 9 || die 'Another TURN migration or rotation is already running.'
fi

# This shared preflight verifies that the Coturn file matches .env, the Compose
# command/environment does not expose TURN credentials, and file ownership is safe.
bash "$migration" --check "$install_dir" >/dev/null || die 'Coturn migration preflight failed; migrate argv/environment exposure before rotating.'
compose config --quiet || die 'Resolved Docker Compose configuration is invalid.'
server_id=$(container_id server)
coturn_id=$(container_id coturn)
for id in "$server_id" "$coturn_id"; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$id")" == true ]] \
    || die 'Both server and Coturn must be running before rotation.'
done
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$server_id")" == healthy ]] \
  || die 'HyperCord server must be healthy before rotation.'
verify_coturn_runtime "$coturn_id" \
  || die 'Running Coturn container/process still exposes TURN credentials; apply the Coturn migration first.'
old_server_id=$server_id
old_coturn_id=$coturn_id
old_server_image=$(docker inspect --format '{{.Image}}' "$server_id")
old_coturn_image=$(docker inspect --format '{{.Image}}' "$coturn_id")

# Refuse to recreate a running service if the Compose image reference has drifted
# from the image currently serving production. This is checked before any file or
# service mutation so rollback never depends on an already-mismatched image.env.
server_image_ref=$(compose config --format json | jq -er '.services.server.image') \
  || die 'Unable to resolve the configured HyperCord server image.'
coturn_image_ref=$(compose config --format json | jq -er '.services.coturn.image') \
  || die 'Unable to resolve the configured Coturn image.'
configured_server_image=$(docker image inspect --format '{{.Id}}' "$server_image_ref") \
  || die 'Configured HyperCord server image is not available locally; refusing to rotate.'
configured_coturn_image=$(docker image inspect --format '{{.Id}}' "$coturn_image_ref") \
  || die 'Configured Coturn image is not available locally; refusing to rotate.'
[[ "$configured_server_image" == "$old_server_image" ]] \
  || die 'Configured HyperCord server image differs from the running container; reconcile image.env before rotating.'
[[ "$configured_coturn_image" == "$old_coturn_image" ]] \
  || die 'Configured Coturn image differs from the running container; reconcile the Compose image before rotating.'

if [[ "$mode" == check ]]; then
  echo 'TURN rotation preflight passed. No files or services were changed.'
  exit 0
fi

backup_root="$install_dir/backups"
[[ ! -L "$backup_root" ]] || die 'The backups path must not be a symlink.'
mkdir -p -- "$backup_root"
chown root:root "$backup_root"
chmod 0700 "$backup_root"
backup_dir=$(mktemp -d "$backup_root/turn-secret-rotation.XXXXXX")
chmod 0700 "$backup_dir"
cp -p -- "$env_file" "$backup_dir/.env"
cp -p -- "$config_file" "$backup_dir/turnserver.conf"

new_secret=''
env_tmp=''
changed=0
restart_attempted=0
rollback() {
  local status=$?
  trap - EXIT
  if [[ $status -ne 0 && $changed -eq 1 ]]; then
    echo '[hypercord-turn-rotation] Restoring the previous TURN credentials.' >&2
    if cp -p -- "$backup_dir/.env" "$env_file" \
      && chown root:root "$env_file" && chmod 0600 "$env_file" \
      && cp -p -- "$backup_dir/turnserver.conf" "$config_file" \
      && chown root:65533 "$config_file" && chmod 0440 "$config_file"; then
      if [[ $restart_attempted -eq 1 ]]; then
        if verify_rollback_services; then
          echo '[hypercord-turn-rotation] Rollback verified: previous images restored, Coturn is running, and HyperCord is healthy with the previous credentials.' >&2
        else
          echo '[hypercord-turn-rotation] WARNING: automatic service rollback could not be verified; inspect Docker Compose and TURN connectivity manually.' >&2
        fi
      fi
    else
      echo '[hypercord-turn-rotation] WARNING: file rollback failed; do not assume the previous credentials are active.' >&2
    fi
  fi
  [[ -z "$env_tmp" ]] || rm -f -- "$env_tmp"
  unset new_secret
  exit "$status"
}
trap rollback EXIT

new_secret=$(openssl rand -hex 32)
[[ "$new_secret" =~ ^[a-f0-9]{64}$ ]] || die 'OpenSSL returned an invalid TURN secret.'
env_tmp=$(mktemp "$install_dir/.env.rotate.XXXXXX")
secret_count=0
while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" == TURN_SECRET=* ]]; then
    secret_count=$((secret_count + 1))
    printf 'TURN_SECRET=%s\n' "$new_secret" >> "$env_tmp"
  else
    printf '%s\n' "$line" >> "$env_tmp"
  fi
done < "$env_file"
[[ $secret_count -eq 1 ]] || die 'Expected exactly one TURN_SECRET entry in .env.'
chown root:root "$env_tmp"
chmod 0600 "$env_tmp"
mv -f -- "$env_tmp" "$env_file"
env_tmp=''
changed=1

bash "$renderer" "$env_file" "$config_file" >/dev/null
chown root:65533 "$config_file"
chmod 0440 "$config_file"
bash "$migration" --check "$install_dir" >/dev/null \
  || die 'Post-rotation file validation failed.'

# Do not pull a new release as a side effect of credential rotation. Stop both
# consumers, start Coturn with the new secret first, then bring the API back.
# This prevents the server from issuing new credentials while Coturn still has
# the previous shared secret. Mark the attempt first so a partial stop is also
# recovered, but failures during file validation do not restart live services.
restart_attempted=1
compose stop server coturn >/dev/null
for old_id in "$old_server_id" "$old_coturn_id"; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$old_id")" == false ]] \
    || die 'Both TURN credential consumers must stop before Coturn is started with the new secret.'
done
compose up -d --no-deps --force-recreate --pull never coturn >/dev/null
coturn_id=$(container_id coturn)
[[ "$coturn_id" != "$old_coturn_id" ]] || die 'Compose did not recreate Coturn.'
[[ "$(docker inspect --format '{{.Image}}' "$coturn_id")" == "$old_coturn_image" ]] \
  || die 'Coturn image changed during secret rotation; refusing an unrelated image rollout.'
[[ "$(docker inspect --format '{{.State.Running}}' "$coturn_id")" == true ]] \
  || die 'Coturn did not start with the rotated secret.'
verify_coturn_runtime "$coturn_id" \
  || die 'New Coturn process exposes TURN credentials in argv or environment.'

compose up -d --no-deps --force-recreate --pull never server >/dev/null
server_id=$(container_id server)
[[ "$server_id" != "$old_server_id" ]] || die 'Compose did not recreate the HyperCord server.'
[[ "$(docker inspect --format '{{.Image}}' "$server_id")" == "$old_server_image" ]] \
  || die 'HyperCord server image changed during secret rotation; refusing an unrelated image rollout.'

healthy=false
for _ in $(seq 1 30); do
  state=$(docker inspect --format '{{.State.Health.Status}}' "$server_id" 2>/dev/null || echo missing)
  if [[ "$state" == healthy ]]; then healthy=true; break; fi
  [[ "$state" != unhealthy && "$state" != missing ]] || die "HyperCord server health check failed after rotation (state: $state)."
  sleep 2
done
[[ "$healthy" == true ]] || die 'HyperCord server did not become healthy within 60 seconds.'
[[ "$(docker inspect --format '{{.State.Running}}' "$coturn_id")" == true ]] \
  || die 'Coturn is not running after rotation.'

verify_coturn_runtime "$coturn_id" \
  || die 'Coturn container/process still exposes TURN credentials in argv or environment.'
verify_server_environment "$server_id" || die 'Server container did not receive the rotated TURN credentials.'
bash "$migration" --check "$install_dir" >/dev/null \
  || die 'Final TURN credential/configuration validation failed.'

changed=0
trap - EXIT
unset new_secret
printf 'TURN secret rotated successfully. HyperCord is healthy, Coturn is running, and Coturn argv/environment are clean.\n'
printf 'Root-only rollback backup: %s\n' "$backup_dir"
