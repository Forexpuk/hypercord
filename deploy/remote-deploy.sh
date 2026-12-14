#!/usr/bin/env bash
# Restricted SSH forced command for rolling out one immutable HyperCord image digest.
# GHCR token is read from stdin, never argv or the environment.
set -Eeuo pipefail
umask 077

readonly IMAGE_NAME='ghcr.io/nexxrt/hypercord'
readonly CONFIG_FILE="${HYPERCORD_DEPLOY_CONFIG:-/etc/hypercord-deploy.conf}"
readonly DOCKER_BIN="${DOCKER_BIN:-docker}"

log() { printf '[hypercord-deploy] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

if [[ -e "$CONFIG_FILE" ]]; then
  [[ -f "$CONFIG_FILE" && -r "$CONFIG_FILE" && ! -L "$CONFIG_FILE" ]] || die 'Deployment config must be a readable regular file, not a symlink.'
  config_owner="$(stat -c %u "$CONFIG_FILE")"
  config_mode="$(stat -c %a "$CONFIG_FILE")"
  [[ "$config_owner" == 0 ]] || die 'Deployment config must be owned by root.'
  (( (8#$config_mode & 022) == 0 )) || die 'Deployment config must not be group/world writable.'
  # This file is trusted root-owned configuration, not user input.
  # shellcheck source=/dev/null
  source "$CONFIG_FILE"
fi

APP_DIR="${HYPERCORD_DEPLOY_DIR:-/opt/hypercord}"
COMPOSE_PROJECT="${HYPERCORD_COMPOSE_PROJECT:-deploy}"
BACKUP_RETENTION_DAYS="${HYPERCORD_BACKUP_RETENTION_DAYS:-14}"
BACKUP_IMAGE="${HYPERCORD_BACKUP_IMAGE:-alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2}"
APP_ENV="$APP_DIR/.env"
IMAGE_ENV="$APP_DIR/deploy/image.env"
COMPOSE_FILE="$APP_DIR/deploy/docker-compose.yml"
BACKUP_DIR="$APP_DIR/backups"

[[ "$SSH_ORIGINAL_COMMAND" =~ ^deploy\ ([A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?)\ (sha256:[a-f0-9]{64})$ ]] || die 'Only: deploy <github-actor> sha256:<64 lowercase hex> is permitted.'
read -r action ghcr_username image_digest <<< "$SSH_ORIGINAL_COMMAND"
[[ "$action" == deploy ]] || die 'Invalid command.'
[[ "$ghcr_username" =~ ^[A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?$ ]] || die 'Invalid registry username.'
[[ "$image_digest" =~ ^sha256:[a-f0-9]{64}$ ]] || die 'Invalid image digest.'

IFS= read -r ghcr_token || die 'Missing ephemeral GHCR read token on stdin.'
[[ -n "$ghcr_token" ]] || die 'Empty GHCR token.'

host_arch="$(uname -m)"
case "$host_arch" in
  x86_64|aarch64) ;;
  *) die "Unsupported production architecture: $host_arch (release images support x86_64 and aarch64 only)." ;;
esac
[[ "$APP_DIR" == /* ]] || die 'Deployment directory must be an absolute path.'
[[ "$COMPOSE_PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die 'Invalid Compose project name.'
[[ "$BACKUP_RETENTION_DAYS" =~ ^[0-9]+$ ]] || die 'Invalid backup retention value.'
[[ "$BACKUP_IMAGE" =~ ^[A-Za-z0-9._/-]+:[A-Za-z0-9._-]+@sha256:[a-f0-9]{64}$ ]] || die 'Backup utility image must be pinned by immutable SHA-256 digest.'
[[ -f "$APP_ENV" ]] || die "Missing application environment file: $APP_ENV"
[[ -f "$COMPOSE_FILE" ]] || die "Missing Compose file: $COMPOSE_FILE"
[[ -f "$APP_DIR/firebase-sa.json" ]] || die 'Missing Firebase service-account file.'
for secret_file in "$APP_ENV" "$APP_DIR/firebase-sa.json"; do
  secret_mode="$(stat -c %a "$secret_file")"
  (( (8#$secret_mode & 077) == 0 )) || die "Secret file permissions are too broad (expected owner-only access): $secret_file"
done
[[ -f "$APP_DIR/deploy/Caddyfile" ]] || die 'Missing Caddyfile.'
[[ -f "$APP_DIR/deploy/coturn/turnserver.conf" ]] || die 'Missing coturn configuration.'

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
mkdir -p "$(dirname "$IMAGE_ENV")"
command -v flock >/dev/null 2>&1 || die 'flock is required to prevent overlapping production deployments.'
exec 9>"$APP_DIR/deploy/.deploy.lock"
flock -n 9 || die 'Another production deployment is already in progress.'

previous_image=''
if [[ -e "$IMAGE_ENV" ]]; then
  [[ -f "$IMAGE_ENV" && -r "$IMAGE_ENV" && ! -L "$IMAGE_ENV" ]] || die 'Existing image.env must be a readable regular file, not a symlink.'
  image_values="$(sed -n 's/^HYPERCORD_IMAGE=//p' "$IMAGE_ENV")"
  [[ -n "$image_values" ]] || die 'Existing image.env has no HYPERCORD_IMAGE value.'
  image_lines=()
  mapfile -t image_lines <<< "$image_values"
  (( ${#image_lines[@]} == 1 )) || die 'Existing image.env must contain exactly one HYPERCORD_IMAGE value.'
  previous_image="${image_lines[0]}"
fi
if [[ -n "$previous_image" ]] &&
   [[ ! "$previous_image" =~ ^ghcr\.io/nexxrt/hypercord@sha256:[a-f0-9]{64}$ ]] &&
   [[ ! "$previous_image" =~ ^hypercord-local:rollback-[a-f0-9]{64}$ ]]; then
  die 'Existing HYPERCORD_IMAGE must be an immutable GHCR digest or the exact local bootstrap rollback tag.'
fi
new_image="$IMAGE_NAME@$image_digest"

write_image_env() {
  local image="$1" destination="${2:-$IMAGE_ENV}" tmp
  tmp="$(mktemp "${destination}.XXXXXX")" || return 1
  if ! printf 'HYPERCORD_IMAGE=%s\n' "$image" > "$tmp" || ! chmod 600 "$tmp" || ! mv -f "$tmp" "$destination"; then
    rm -f "$tmp"
    return 1
  fi
}

compose() {
  local image_env="${COMPOSE_IMAGE_ENV:-$IMAGE_ENV}"
  "$DOCKER_BIN" compose \
    --project-name "$COMPOSE_PROJECT" \
    --project-directory "$APP_DIR/deploy" \
    --env-file "$APP_ENV" \
    --env-file "$image_env" \
    --file "$COMPOSE_FILE" \
    "$@"
}

verify_existing_database() {
  "$DOCKER_BIN" run --rm --pull=missing --network none --read-only \
    --mount "type=volume,src=$volume_name,dst=/data,readonly" \
    "$BACKUP_IMAGE" sh -ec 'test -f /data/hypercord.db && test ! -L /data/hypercord.db && test -s /data/hypercord.db'
}

bundle_revision_guard_version() {
  "$DOCKER_BIN" image inspect --format '{{ index .Config.Labels "org.hypercord.bundle-revision-guard" }}' "$1"
}

supports_bundle_revision_guard() {
  local version="${1:-}"
  [[ "$version" =~ ^[0-9]+$ ]] || return 1
  (( 10#$version >= 2 ))
}

offline_migration_version() {
  "$DOCKER_BIN" image inspect --format '{{ index .Config.Labels "org.hypercord.offline-migrations" }}' "$1"
}

supports_offline_migrations() {
  local version="${1:-}"
  [[ "$version" =~ ^[0-9]+$ ]] || return 1
  (( 10#$version >= 1 ))
}

stop_and_remove_failed_container() {
  COMPOSE_IMAGE_ENV="$PENDING_IMAGE_ENV"
  compose stop server || log 'Could not stop the failed deployment container.'
  compose rm -sf server || log 'Could not remove the failed deployment container.'
  unset COMPOSE_IMAGE_ENV
}

PENDING_IMAGE_ENV="$APP_DIR/deploy/.image.env.pending.$$"
[[ ! -e "$PENDING_IMAGE_ENV" ]] || die 'A pending image environment file already exists for this deployment PID.'

DOCKER_CONFIG="$(mktemp -d)"
export DOCKER_CONFIG
cleanup() {
  "$DOCKER_BIN" logout ghcr.io >/dev/null 2>&1 || true
  rm -rf "$DOCKER_CONFIG"
  rm -f "$PENDING_IMAGE_ENV"
}
image_env_changed=0
server_stopped=0
rollback() {
  local status=$? rollback_image_restored=1 rollback_block_reason='' rollback_guard_version=''
  trap - EXIT
  set +e
  unset COMPOSE_IMAGE_ENV
  if (( status != 0 )); then
    if (( server_stopped )); then
      log 'Deployment failed; attempting application rollback.'
    else
      log 'Deployment failed before downtime; no service was stopped or removed, and the active image reference was left unchanged.'
    fi
    if [[ -n "$previous_image" ]]; then
      if (( server_stopped )); then
        rollback_guard_version="$(bundle_revision_guard_version "$previous_image" 2>/dev/null || true)"
        if ! supports_bundle_revision_guard "$rollback_guard_version"; then
          rollback_image_restored=0
          rollback_block_reason='the previous image does not enforce generation-bound bundle CAS guard version 2'
        elif (( image_env_changed )) && ! write_image_env "$previous_image"; then
          rollback_image_restored=0
          rollback_block_reason='the previous image reference could not be restored'
        fi
        if (( rollback_image_restored )); then
          COMPOSE_IMAGE_ENV="$IMAGE_ENV"
          if [[ "$previous_image" =~ ^ghcr\.io/nexxrt/hypercord@sha256:[a-f0-9]{64}$ ]]; then
            compose pull server || log 'Could not pull previous image during rollback; attempting to use the local cache.'
          else
            log 'Using the retained local bootstrap image for rollback.'
          fi
          compose up -d --no-deps --pull never server || log 'Could not restart previous image from the local cache.'
          wait_for_healthy || log 'Previous image did not become healthy; inspect logs and restore the data backup if required.'
        else
          stop_and_remove_failed_container
          if (( image_env_changed )); then
            write_image_env "$previous_image" || log 'Could not restore the previous image reference after removing the failed container.'
          fi
          log "Automatic rollback refused because $rollback_block_reason; failed container removed and service left stopped."
        fi
      fi
    else
      if (( image_env_changed )); then
        rm -f "$IMAGE_ENV" || log 'Could not remove the incomplete image reference.'
      fi
      if (( server_stopped )); then
        stop_and_remove_failed_container
        log 'No previous image reference was recorded; failed container removed and automatic image rollback is unavailable.'
      fi
    fi
  fi
  cleanup
  exit "$status"
}

wait_for_healthy() {
  local container_id status attempt
  for ((attempt=1; attempt<=36; attempt++)); do
    container_id="$(compose ps -q server)" || return 1
    if [[ -n "$container_id" ]]; then
      [[ "$container_id" != *$'\n'* ]] || return 1
      status="$("$DOCKER_BIN" inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container_id")" || return 1
      if [[ "$status" == healthy ]]; then
        return 0
      fi
      if [[ "$status" == unhealthy || "$status" == missing ]]; then
        log "Container health state: $status (attempt $attempt/36)."
        return 1
      fi
    fi
    sleep 5
  done
  return 1
}
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

printf '%s' "$ghcr_token" | "$DOCKER_BIN" login ghcr.io --username "$ghcr_username" --password-stdin >/dev/null
ghcr_token=''

write_image_env "$new_image" "$PENDING_IMAGE_ENV"
COMPOSE_IMAGE_ENV="$PENDING_IMAGE_ENV"
compose config --quiet
compose pull server
new_bundle_revision_guard_version="$(bundle_revision_guard_version "$new_image")" ||
  die 'Could not inspect the new image bundle revision guard capability.'
supports_bundle_revision_guard "$new_bundle_revision_guard_version" ||
  die 'New image does not declare generation-bound bundle CAS guard version 2 or newer; refusing deployment.'
new_offline_migration_version="$(offline_migration_version "$new_image")" ||
  die 'Could not inspect the new image offline database migration capability.'
supports_offline_migrations "$new_offline_migration_version" ||
  die 'New image does not declare offline database migration support version 1 or newer; refusing deployment.'

container_ids_output="$(compose ps --all -q server)"
container_ids=()
if [[ -n "$container_ids_output" ]]; then
  mapfile -t container_ids <<< "$container_ids_output"
fi
(( ${#container_ids[@]} <= 1 )) || die 'More than one server container exists; refusing an ambiguous deployment.'
container_id="${container_ids[0]:-}"
if [[ -n "$container_id" ]]; then
  running_image_id="$("$DOCKER_BIN" inspect --format '{{.Image}}' "$container_id")" ||
    die 'Could not inspect the existing server image ID.'
  [[ "$running_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] ||
    die 'Existing server returned an invalid immutable image ID.'

  if [[ -z "$previous_image" ]]; then
    # One-time bootstrap: retain the currently running local image by its exact
    # immutable config ID. This tag is local-only and is never used for a new release.
    previous_image="hypercord-local:rollback-${running_image_id#sha256:}"
    if ! "$DOCKER_BIN" image inspect "$previous_image" >/dev/null 2>&1; then
      "$DOCKER_BIN" image tag "$running_image_id" "$previous_image" ||
        die 'Could not create the local immutable bootstrap rollback tag.'
    fi
    bootstrap_image_id="$("$DOCKER_BIN" image inspect --format '{{.Id}}' "$previous_image")" ||
      die 'Could not verify the local bootstrap rollback image.'
    [[ "$bootstrap_image_id" == "$running_image_id" ]] ||
      die 'Existing bootstrap rollback tag points to a different image; refusing deployment.'
    log "Pinned the running local image as rollback target $previous_image."
  fi

  expected_image_id="$("$DOCKER_BIN" image inspect --format '{{.Id}}' "$previous_image")" ||
    die 'Recorded previous image reference is not available in the local Docker image store.'
  [[ "$running_image_id" == "$expected_image_id" ]] ||
    die 'Running server image ID differs from the immutable image.env rollback target; reconcile manually before deployment.'
fi
volume_name="${COMPOSE_PROJECT}_app_data"
app_data_volumes=()
if [[ -n "$container_id" ]]; then
  detected_volume="$("$DOCKER_BIN" inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$container_id")" || die 'Could not inspect the existing server data mount.'
  [[ -n "$detected_volume" ]] || die 'Could not identify the existing /data Docker volume; refusing to risk user data.'
  volume_name="$detected_volume"
else
  # Do not hide Docker daemon errors: an empty result is safe only after a successful volume listing.
  volume_list="$("$DOCKER_BIN" volume ls -q --filter label=com.docker.compose.volume=app_data)"
  app_data_volumes=()
  if [[ -n "$volume_list" ]]; then
    mapfile -t app_data_volumes <<< "$volume_list"
  fi
  if (( ${#app_data_volumes[@]} > 1 )); then
    die 'Multiple app_data volumes exist; set the correct Compose project and resolve the data volume manually.'
  elif (( ${#app_data_volumes[@]} == 1 )); then
    [[ "${app_data_volumes[0]}" == "$volume_name" ]] || die "Existing app_data volume ${app_data_volumes[0]} does not match expected $volume_name; refusing to create a new empty volume."
  fi
fi

volume_exists=false
if "$DOCKER_BIN" volume inspect "$volume_name" >/dev/null 2>&1; then
  volume_exists=true
elif [[ -n "$container_id" ]] || (( ${#app_data_volumes[@]} > 0 )); then
  die "Previously discovered production data volume $volume_name could not be inspected; refusing to continue without a verified backup."
fi

if [[ "$volume_exists" == true ]]; then
  # Check the mounted database before downtime. If it is missing, empty, or a
  # symlink, leave the current server untouched instead of rolling back onto an
  # image whose normal startup could initialize a new empty database.
  log 'Verifying the existing database file before stopping the server.'
  verify_existing_database || die 'Existing data volume does not contain a non-empty regular hypercord.db; refusing downtime.'
  # Compose may partially stop the service and still return non-zero; arm rollback first.
  server_stopped=1
  compose stop server
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  backup_name="hypercord-data-${timestamp}.tar.gz"
  log "Creating offline backup of Docker volume $volume_name."
  # The single-quoted script is evaluated inside the backup container, not by the host shell.
  # shellcheck disable=SC2016
  "$DOCKER_BIN" run --rm --pull=missing \
    --mount "type=volume,src=$volume_name,dst=/data,readonly" \
    --mount "type=bind,src=$BACKUP_DIR,dst=/backup" \
    "$BACKUP_IMAGE" sh -ec 'umask 077; tar -czf "/backup/$1" -C /data .' sh "$backup_name"
  [[ -s "$BACKUP_DIR/$backup_name" ]] || die 'Data backup was not created.'
  tar -tzf "$BACKUP_DIR/$backup_name" >/dev/null || die 'Data backup archive is corrupt.'
fi

# Keep the previous image.env intact until the data backup is complete.
# The pending file remains available to stop a partially created first container.
image_env_changed=1
write_image_env "$new_image"
COMPOSE_IMAGE_ENV="$PENDING_IMAGE_ENV"

if [[ "$volume_exists" == true ]]; then
  log 'Applying database migrations offline before starting the new server.'
  # The old server is stopped and the verified data backup is complete. Run
  # the new image's startup migrations without opening any application listener.
  compose run --rm --no-deps -T --pull never server /app/hypercord-server --migrate-only
fi

log "Starting $new_image."
# Mark the service as potentially changed before invoking Compose: a failed `up` can
# still have created or partially replaced a container and must trigger rollback.
server_stopped=1
compose up -d --no-deps server
if ! wait_for_healthy; then
  die 'New container failed its health check or did not become healthy within 180 seconds.'
fi

server_stopped=0
image_env_changed=0
unset COMPOSE_IMAGE_ENV
# Retain backups throughout the rollout and rollback window; prune only after health passes.
if ! find "$BACKUP_DIR" -maxdepth 1 -type f -name 'hypercord-data-*.tar.gz' -mtime "+$BACKUP_RETENTION_DAYS" -delete; then
  log 'Deployment is healthy, but expired backup pruning failed; manual cleanup may be needed.'
fi
log 'Deployment successful; new container is healthy.'
