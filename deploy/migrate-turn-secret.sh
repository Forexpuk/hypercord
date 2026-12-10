#!/usr/bin/env bash
# Move an existing Coturn static secret from Compose argv into turnserver.conf.
# The default is read-only. --apply changes files; --restart also recreates Coturn.
set -euo pipefail
set +x

usage() {
  cat >&2 <<'USAGE'
Usage: migrate-turn-secret.sh [--check | --apply [--restart]] [INSTALL_DIR]

  --check     Inspect the existing installation without changing it (default).
  --apply     Back up and update docker-compose.yml and turnserver.conf.
  --restart   Recreate only the Coturn container after --apply. This interrupts
              active TURN relay sessions. The existing secret is not rotated.
USAGE
  exit 2
}
die() {
  echo "[hypercord-turn-migration] ERROR: $*" >&2
  exit 1
}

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
[[ $restart -eq 0 || "$mode" == apply ]] || die "--restart requires --apply."
[[ "$mode" == check || $EUID -eq 0 ]] || die "Run --apply as root: sudo bash $0 --apply [--restart] [INSTALL_DIR]."

command -v docker >/dev/null 2>&1 || die "docker is required."
command -v jq >/dev/null 2>&1 || die "jq is required."
command -v stat >/dev/null 2>&1 || die "stat is required."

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
install_dir=$(realpath -e -- "$install_dir")
env_file="$install_dir/.env"
image_env="$install_dir/deploy/image.env"
compose_file="$install_dir/deploy/docker-compose.yml"
config_file="$install_dir/deploy/coturn/turnserver.conf"
renderer="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/render-coturn-config.sh"
for path in "$env_file" "$image_env" "$compose_file" "$config_file" "$renderer"; do
  [[ -f "$path" && ! -L "$path" ]] || die "Required regular file is missing: $path"
done

umask 077
if [[ "$mode" == apply ]]; then
  command -v flock >/dev/null 2>&1 || die "flock is required for --apply."
  for dir in "$install_dir" "$install_dir/deploy"; do
    [[ -d "$dir" && ! -L "$dir" ]] || die "Deployment directory must not be a symlink: $dir"
    [[ "$(stat -c '%u' "$dir")" == 0 ]] || die "Deployment directory must be root-owned: $dir"
    dir_mode=$(stat -c '%a' "$dir")
    (( (8#$dir_mode & 022) == 0 )) || die "Deployment directory must not be group/world writable: $dir"
  done
  deploy_lock_file="$install_dir/deploy/.deploy.lock"
  [[ ! -L "$deploy_lock_file" ]] || die 'The deployment lock must not be a symlink.'
  if [[ -e "$deploy_lock_file" ]]; then
    [[ -f "$deploy_lock_file" && "$(stat -c '%u' "$deploy_lock_file")" == 0 ]] \
      || die 'The deployment lock must be a root-owned regular file.'
  fi
  exec 8>>"$deploy_lock_file"
  chmod 0600 "$deploy_lock_file"
  flock -n 8 || die 'Another production deployment is in progress.'

  lock_file="$install_dir/.turn-secret-operation.lock"
  [[ ! -L "$lock_file" ]] || die "The TURN operation lock must not be a symlink."
  if [[ -e "$lock_file" ]]; then
    [[ -f "$lock_file" && "$(stat -c '%u' "$lock_file")" == 0 ]] \
      || die 'The TURN operation lock must be a root-owned regular file.'
  fi
  exec 9>>"$lock_file"
  chmod 0600 "$lock_file"
  flock -n 9 || die "Another TURN migration or rotation is already running."
fi

compose() {
  docker compose \
    --env-file "$env_file" \
    --env-file "$image_env" \
    -p "$compose_project" \
    --project-directory "$install_dir/deploy" \
    -f "$compose_file" "$@"
}

validate_files() {
  local tmp_dir rendered current_credentials rendered_credentials compose_json
  tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/hypercord-turn-check.XXXXXX")
  rendered="$tmp_dir/turnserver.conf"
  current_credentials="$tmp_dir/current-credentials"
  rendered_credentials="$tmp_dir/rendered-credentials"
  compose_json="$tmp_dir/compose.json"
  trap 'rm -rf -- "$tmp_dir"' RETURN

  cp -- "$config_file" "$rendered"
  bash "$renderer" "$env_file" "$rendered" >/dev/null
  grep -E '^(realm|static-auth-secret|min-port|max-port)=' "$config_file" | sort > "$current_credentials" || true
  grep -E '^(realm|static-auth-secret|min-port|max-port)=' "$rendered" | sort > "$rendered_credentials" || true
  cmp -s "$current_credentials" "$rendered_credentials" || return 10

  compose config --format json > "$compose_json"
  jq -e '
    (.services.coturn.command | type == "array") and
    any(.services.coturn.command[]; . == "--pidfile=/tmp/turnserver.pid") and
    all(.services.coturn.command[]; ((. == "--static-auth-secret" or startswith("--static-auth-secret=") or . == "--realm" or startswith("--realm=")) | not)) and
    ((.services.coturn.environment // {}) | type == "object") and
    all(((.services.coturn.environment // {}) | keys[]); . != "TURN_SECRET" and . != "TURN_REALM")
  ' "$compose_json" >/dev/null || return 11
  [[ "$(stat -c '%u:%g:%a' "$config_file")" == "0:65533:440" ]] || return 12
  [[ "$(stat -c '%u:%g:%a' "$env_file")" == "0:0:600" ]] || return 13
}

if [[ "$mode" == check ]]; then
  if validate_files; then
    echo "Coturn config credentials match .env and Compose does not pass them as process arguments or environment."
  else
    rc=$?
    case "$rc" in
      10) echo "Coturn config credentials do not match .env; migration is required."; exit 1 ;;
      11) echo "Compose still passes TURN credentials or realm through process arguments or environment; migration is required."; exit 1 ;;
      12) echo "Coturn config must be owned by root:65533 with mode 0440."; exit 1 ;;
      13) echo ".env must be owned by root:root with mode 0600."; exit 1 ;;
      *) die "Unable to validate the current Coturn configuration (exit $rc)." ;;
    esac
  fi
  exit 0
fi

[[ ! -L "$install_dir/backups" ]] || die "The backups path must not be a symlink."
mkdir -p -- "$install_dir/backups"
chmod 0700 -- "$install_dir/backups"
backup_dir=$(mktemp -d "$install_dir/backups/turn-secret-migration.XXXXXX")
chmod 0700 "$backup_dir"
cp -p -- "$compose_file" "$backup_dir/docker-compose.yml"
cp -p -- "$config_file" "$backup_dir/turnserver.conf"
changed=0
rollback() {
  local status=$?
  if [[ $status -ne 0 && $changed -eq 1 ]]; then
    echo "[hypercord-turn-migration] Restoring the pre-migration files." >&2
    cp -p -- "$backup_dir/docker-compose.yml" "$compose_file"
    cp -p -- "$backup_dir/turnserver.conf" "$config_file"
    if [[ $restart -eq 1 ]]; then
      compose up -d --no-deps --force-recreate --pull never coturn >/dev/null 2>&1 || \
        echo "[hypercord-turn-migration] WARNING: automatic Coturn rollback restart failed; inspect Docker Compose manually." >&2
    fi
  fi
  exit "$status"
}
trap rollback EXIT

chown root:root "$env_file"
chmod 0600 "$env_file"
bash "$renderer" "$env_file" "$config_file" >/dev/null
changed=1
chown root:65533 "$config_file"
chmod 0440 "$config_file"

compose_tmp=$(mktemp "$install_dir/deploy/.docker-compose.yml.XXXXXX")
sed -E \
  '/^[[:space:]]*-[[:space:]]*--static-auth-secret=/d; /^[[:space:]]*-[[:space:]]*--realm=/d' \
  "$compose_file" > "$compose_tmp"
chmod --reference="$compose_file" "$compose_tmp"
chown --reference="$compose_file" "$compose_tmp"
mv -f -- "$compose_tmp" "$compose_file"
changed=1

validate_files || die "Post-migration validation failed; the original files will be restored."
if [[ $restart -eq 1 ]]; then
  compose up -d --no-deps --force-recreate --pull never coturn >/dev/null
  container_id=$(compose ps -q coturn)
  [[ -n "$container_id" ]] || die "Coturn container was not created."
  running=false
  for _ in $(seq 1 30); do
    running=$(docker inspect --format '{{.State.Running}}' "$container_id" 2>/dev/null || echo false)
    [[ "$running" == true ]] && break
    sleep 1
  done
  [[ "$running" == true ]] || die "Coturn did not reach the running state."
  docker inspect --format '{{json .Config.Cmd}}' "$container_id" \
    | jq -e 'all(.[]; ((. == "--static-auth-secret" or startswith("--static-auth-secret=") or . == "--realm" or startswith("--realm=")) | not))' >/dev/null \
    || die "Coturn container still exposes a credential argument."
  docker inspect --format '{{json .Config.Env}}' "$container_id" \
    | jq -e 'all(.[]; (startswith("TURN_SECRET=") | not) and (startswith("TURN_REALM=") | not))' >/dev/null \
    || die "Coturn container environment still exposes TURN credentials or realm."
  process_args=$(docker top "$container_id" -eo pid,args) || die "Unable to inspect the running Coturn process arguments."
  if grep -Eq -- '--static-auth-secret($|=|[[:space:]])|--realm($|=|[[:space:]])' <<<"$process_args"; then
    die "The running Coturn process still exposes a credential argument."
  fi
  echo "Coturn was recreated and no TURN secret or realm is present in its configured or running process arguments."
else
  echo "Files migrated. Coturn has not been restarted; its current process arguments remain unchanged until you recreate the Coturn service."
fi

echo "Backup: $backup_dir"
echo "The existing TURN secret was preserved, not rotated."
changed=0
trap - EXIT
