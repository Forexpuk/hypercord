#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/deploy/remote-deploy.sh"
TMP="$(mktemp -d)"
LOCK_PID=''
cleanup() {
  if [[ -n "$LOCK_PID" ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
    kill "$LOCK_PID" 2>/dev/null || true
    wait "$LOCK_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
assert_eq() { [[ "$1" == "$2" ]] || fail "$3 (expected '$2', got '$1')"; }

make_fixture() {
  local name="$1"
  local app="$TMP/$name"
  mkdir -p "$app/deploy/coturn" "$app/backups" "$TMP/$name-state"
  printf 'SETUP_TOKEN=test-only\n' > "$app/.env"
  printf '{"type":"test-only"}\n' > "$app/firebase-sa.json"
  printf 'example.com { reverse_proxy server:8080 }\n' > "$app/deploy/Caddyfile"
  printf 'listening-port=3478\n' > "$app/deploy/coturn/turnserver.conf"
  printf 'services: {}\n' > "$app/deploy/docker-compose.yml"
  printf 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n' > "$app/deploy/image.env"
  printf 'stale backup payload\n' > "$app/backups/hypercord-data-stale.tar.gz"
  touch -d '30 days ago' "$app/backups/hypercord-data-stale.tar.gz"
  chmod 600 "$app/.env" "$app/firebase-sa.json" "$app/deploy/image.env"
  printf '%s' "$app"
}

make_fake_docker() {
  local path="$TMP/fake-docker"
  cat > "$path" <<'DOCKER'
#!/usr/bin/env bash
set -Eeuo pipefail
state="${FAKE_DOCKER_STATE:?}"
mkdir -p "$state"
printf '%s\n' "$*" >> "$state/commands.log"
case "${1:-}" in
  login)
    printf '%s' "${DOCKER_CONFIG:-}" > "$state/docker-config-path"
    [[ "${3:-}" == '--username' ]] || exit 1
    exit 0
    ;;
  logout)
    exit 0
    ;;
  compose)
    args=" $* "
    if [[ "$args" == *" config --quiet "* ]]; then exit 0; fi
    if [[ "$args" == *" ps --all -q server "* ]]; then
      if [[ "${FAKE_SERVER_EXISTS:-true}" == true ]]; then printf 'fake-container-id\n'; fi
      exit 0
    fi
    if [[ "$args" == *" ps -q server "* ]]; then
      if [[ ! -f "$state/server-stopped" && ( -f "$state/server-running" || "${FAKE_SERVER_RUNNING:-true}" == true ) ]]; then
        printf 'fake-container-id\n'
      fi
      exit 0
    fi
    if [[ "$args" == *" pull server "* ]]; then
      [[ "$FAKE_PULL_FAIL" != true ]] || exit 1
      exit 0
    fi
    if [[ "$args" == *" run --rm --no-deps -T --pull never server /app/hypercord-server --migrate-only "* ]]; then
      touch "$state/migrate-only-ran"
      [[ "${FAKE_MIGRATE_FAIL:-false}" != true ]] || exit 1
      exit 0
    fi
    if [[ "$args" == *" stop server "* ]]; then
      touch "$state/server-stopped"
      rm -f "$state/server-running"
      [[ "${FAKE_STOP_FAIL:-false}" != true ]] || exit 1
      exit 0
    fi
    if [[ "$args" == *" up -d --no-deps "* ]]; then
      rm -f "$state/server-stopped" "$state/server-removed"
      touch "$state/server-running"
      exit 0
    fi
    if [[ "$args" == *" rm -sf server "* ]]; then
      rm -f "$state/server-running"
      touch "$state/server-stopped" "$state/server-removed"
      exit 0
    fi
    exit 0
    ;;
  inspect)
    format="${3:-}"
    if [[ "$format" == *'.Config.Image'* ]]; then printf '%s\n' "$FAKE_RUNNING_IMAGE"; exit 0; fi
    if [[ "$format" == *'.Image'* ]]; then printf '%s\n' "$FAKE_RUNNING_IMAGE_ID"; exit 0; fi
    if [[ "$format" == *'.Mounts'* ]]; then printf 'deploy_app_data\n'; exit 0; fi
    if [[ "$format" == *'.State.Health'* ]]; then
      count=0
      [[ -f "$state/health-count" ]] && count="$(cat "$state/health-count")"
      count=$((count + 1))
      printf '%s' "$count" > "$state/health-count"
      if [[ "${FAKE_HEALTH_SEQUENCE:-healthy}" == 'unhealthy-then-healthy' && "$count" -eq 1 ]]; then
        printf 'unhealthy\n'
      else
        printf 'healthy\n'
      fi
      exit 0
    fi
    exit 0
    ;;
  image)
    if [[ "$2" == tag ]]; then
      touch "$state/bootstrap-tag-created"
      exit 0
    fi
    if [[ "$2" == inspect ]]; then
      if [[ "$3" == --format ]]; then target="$5"; format="$4"; else target="$3"; format=''; fi
      if [[ "$format" == *'org.hypercord.bundle-revision-guard'* ]]; then
        if [[ "$target" == 'ghcr.io/nexxrt/hypercord@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' ]]; then
          printf '%s\n' "${FAKE_NEW_GUARD_VERSION:-2}"
        else
          printf '%s\n' "${FAKE_PREVIOUS_GUARD_VERSION:-2}"
        fi
        exit 0
      fi
      if [[ "$format" == *'org.hypercord.offline-migrations'* ]]; then
        if [[ "$target" == 'ghcr.io/nexxrt/hypercord@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' ]]; then
          printf '%s\n' "${FAKE_NEW_OFFLINE_MIGRATION_VERSION:-1}"
        else
          printf '%s\n' "${FAKE_PREVIOUS_OFFLINE_MIGRATION_VERSION:-0}"
        fi
        exit 0
      fi
      if [[ "$target" == hypercord-local:rollback-* ]]; then
        [[ -f "$state/bootstrap-tag-created" ]] || exit 1
        printf '%s\n' "$FAKE_RUNNING_IMAGE_ID"
      else
        printf '%s\n' "$FAKE_PREVIOUS_IMAGE_ID"
      fi
      exit 0
    fi
    exit 1
    ;;
  volume)
    if [[ "${2:-}" == inspect ]]; then
      [[ "${FAKE_VOLUME_EXISTS:-true}" == true ]] && exit 0
      exit 1
    fi
    if [[ "${2:-}" == ls ]]; then
      [[ "${FAKE_VOLUME_LIST_FAIL:-false}" == true ]] && exit 1
      printf '%s\n' "${FAKE_VOLUME_LIST:-}"
      exit 0
    fi
    exit 1
    ;;
  run)
    args=" $* "
    if [[ "$args" == *" --network none --read-only --mount type=volume,src=deploy_app_data,dst=/data,readonly "* ]]; then
      touch "$state/database-preflight-ran"
      [[ "${FAKE_DB_MISSING:-false}" != true ]] || exit 1
      [[ "${FAKE_DB_EMPTY:-false}" != true ]] || exit 1
      exit 0
    fi
    backup_mount=''
    for arg in "$@"; do
      if [[ "$arg" == type=bind,src=*,dst=/backup ]]; then
        backup_mount="${arg#type=bind,src=}"
        backup_mount="${backup_mount%,dst=/backup}"
      fi
    done
    backup_name="${@: -1}"
    [[ -n "$backup_mount" ]] || exit 1
    mkdir -p "$backup_mount"
    empty="$state/empty"
    mkdir -p "$empty"
    printf 'test backup payload\n' > "$empty/hypercord.db"
    # A Docker container does not inherit the deploy script's host umask.
    (
      umask 022
      if [[ "${@: -3:1}" == 'umask 077; tar -czf "/backup/$1" -C /data .' ]]; then
        umask 077
      fi
      tar -czf "$backup_mount/$backup_name" -C "$empty" .
    )
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
DOCKER
  chmod 755 "$path"
  printf '%s' "$path"
}

run_deploy() {
  local app="$1" state="$2" health="${3:-healthy}" server_running="${4:-true}" volume_exists="${5:-true}" volume_list="${6:-}" volume_list_fail="${7:-false}" backup_image="${8:-alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2}" server_exists="${9:-true}" running_image="${10:-sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}" stop_fail="${11:-false}" actor="${12:-hypercord-test-actor}" pull_fail="${13:-false}" new_guard_version="${14:-2}" previous_guard_version="${15:-2}" migrate_fail="${16:-false}" database_missing="${17:-false}" database_empty="${18:-false}" new_offline_migration_version="${19:-1}" digest='sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  local docker_bin
  docker_bin="$(make_fake_docker)"
  printf 'synthetic-ghcr-token\n' | \
    SSH_ORIGINAL_COMMAND="deploy $actor $digest" \
    HYPERCORD_DEPLOY_DIR="$app" \
    HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" \
    HYPERCORD_BACKUP_RETENTION_DAYS=14 \
    HYPERCORD_BACKUP_IMAGE="$backup_image" \
    DOCKER_BIN="$docker_bin" \
    FAKE_DOCKER_STATE="$state" \
    FAKE_HEALTH_SEQUENCE="$health" \
    FAKE_SERVER_RUNNING="$server_running" \
    FAKE_SERVER_EXISTS="$server_exists" \
    FAKE_STOP_FAIL="$stop_fail" \
    FAKE_RUNNING_IMAGE=hypercord-local:fe663cf \
    FAKE_RUNNING_IMAGE_ID="$running_image" \
    FAKE_PREVIOUS_IMAGE_ID=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
    FAKE_NEW_GUARD_VERSION="$new_guard_version" \
    FAKE_PREVIOUS_GUARD_VERSION="$previous_guard_version" \
    FAKE_PULL_FAIL="$pull_fail" \
    FAKE_MIGRATE_FAIL="$migrate_fail" \
    FAKE_DB_MISSING="$database_missing" \
    FAKE_DB_EMPTY="$database_empty" \
    FAKE_NEW_OFFLINE_MIGRATION_VERSION="$new_offline_migration_version" \
    FAKE_PREVIOUS_OFFLINE_MIGRATION_VERSION=0 \
    FAKE_VOLUME_EXISTS="$volume_exists" \
    FAKE_VOLUME_LIST="$volume_list" \
    FAKE_VOLUME_LIST_FAIL="$volume_list_fail" \
    "$SCRIPT" >"$state/deploy.log" 2>&1
}

# The Actions actor is commonly `github-actions[bot]` for workflow_dispatch.
# The forced command must accept that literal bot suffix without widening the actor grammar.
app="$(make_fixture github-actions-bot)"
state="$TMP/github-actions-bot-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true "" false 'github-actions[bot]'; then :; else fail 'GitHub Actions bot actor was rejected by the forced command'; fi

# Success: update image reference, stop/backup the data volume, start and health-check.
app="$(make_fixture success)"
state="$TMP/success-state"
if run_deploy "$app" "$state" healthy; then :; else fail 'successful deployment returned non-zero'; fi
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' 'new immutable image reference was not recorded'
backup_count="$(find "$app/backups" -maxdepth 1 -type f -name 'hypercord-data-*.tar.gz' | wc -l)"
assert_eq "$backup_count" '1' 'data-volume backup was not created or stale backup was not pruned after success'
backup_mode="$(find "$app/backups" -maxdepth 1 -type f -name 'hypercord-data-*.tar.gz' -printf '%m')"
assert_eq "$backup_mode" '600' 'backup archive must be owner-readable and writable only'
config_path="$(cat "$state/docker-config-path")"
[[ -n "$config_path" && ! -e "$config_path" ]] || fail 'temporary Docker credential directory was not removed'
if grep -q 'synthetic-ghcr-token' "$state/commands.log"; then
  fail 'GHCR token leaked into Docker command arguments or logs'
fi
[[ "$(stat -c %a "$app/deploy/image.env")" == '600' ]] || fail 'image.env must be owner-readable only'
grep -Fq 'alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2' "$state/commands.log" || fail 'backup container did not use the pinned utility image'
[[ -f "$state/database-preflight-ran" ]] || fail 'existing database was not verified before downtime'
grep -Fq 'run --rm --no-deps -T --pull never server /app/hypercord-server --migrate-only' "$state/commands.log" || fail 'existing data volume did not receive an offline migration pass'
preflight_line="$(grep -n 'run --rm --pull=missing --network none --read-only --mount' "$state/commands.log" | head -1 | cut -d: -f1)"
stop_line="$(grep -n 'stop server' "$state/commands.log" | head -1 | cut -d: -f1)"
backup_line="$(grep -n 'dst=/backup' "$state/commands.log" | head -1 | cut -d: -f1)"
migrate_line="$(grep -n 'server /app/hypercord-server --migrate-only' "$state/commands.log" | head -1 | cut -d: -f1)"
start_line="$(grep -n 'up -d --no-deps server' "$state/commands.log" | head -1 | cut -d: -f1)"
(( preflight_line < stop_line && stop_line < backup_line && backup_line < migrate_line && migrate_line < start_line )) || fail 'database preflight, stop, backup, offline migration and server startup order is incorrect'

# A missing database is rejected before downtime; rollback must not initialize an empty database.
app="$(make_fixture missing-database)"
state="$TMP/missing-database-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor false 2 2 false true; then
  fail 'deployment unexpectedly accepted a missing database'
else
  result=$?
fi
assert_eq "$result" '1' 'missing database must abort deployment'
[[ -f "$state/database-preflight-ran" ]] || fail 'missing database was not checked before downtime'
if grep -q 'stop server' "$state/commands.log"; then fail 'missing database caused the old server to stop'; fi
if grep -q 'rm -sf server' "$state/commands.log"; then fail 'missing database caused the old server container to be removed'; fi
if grep -q 'up -d --no-deps server' "$state/commands.log"; then fail 'missing database caused an unnecessary server restart'; fi
if grep -q 'server /app/hypercord-server --migrate-only' "$state/commands.log"; then fail 'missing database reached migration-only'; fi
grep -Fq 'Deployment failed before downtime; no service was stopped or removed, and the active image reference was left unchanged.' "$state/deploy.log" || fail 'missing database failure was not reported as pre-downtime'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'missing database changed the active image reference'

# An empty database file is also rejected before downtime.
app="$(make_fixture empty-database)"
state="$TMP/empty-database-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor false 2 2 false false true; then
  fail 'deployment unexpectedly accepted an empty database'
else
  result=$?
fi
assert_eq "$result" '1' 'empty database must abort deployment'
[[ -f "$state/database-preflight-ran" ]] || fail 'empty database was not checked before downtime'
if grep -q 'stop server' "$state/commands.log"; then fail 'empty database caused the old server to stop'; fi
if grep -q 'rm -sf server' "$state/commands.log"; then fail 'empty database caused the old server container to be removed'; fi
if grep -q 'up -d --no-deps server' "$state/commands.log"; then fail 'empty database caused an unnecessary server restart'; fi
if grep -q 'server /app/hypercord-server --migrate-only' "$state/commands.log"; then fail 'empty database reached migration-only'; fi
grep -Fq 'Deployment failed before downtime; no service was stopped or removed, and the active image reference was left unchanged.' "$state/deploy.log" || fail 'empty database failure was not reported as pre-downtime'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'empty database changed the active image reference'

# Offline migration failure aborts before the new server starts and restores the previous image.
app="$(make_fixture migration-failure)"
state="$TMP/migration-failure-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor false 2 2 true; then
  fail 'offline migration failure unexpectedly succeeded'
else
  result=$?
fi
assert_eq "$result" '1' 'offline migration failure must fail the deployment job'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'offline migration failure did not restore the previous image reference'
[[ -f "$state/migrate-only-ran" ]] || fail 'offline migration command was not invoked'
rollback_starts="$(grep -c 'up -d --no-deps' "$state/commands.log")"
assert_eq "$rollback_starts" '1' 'offline migration failure should restart the previous image exactly once'
[[ ! -f "$state/server-stopped" ]] || fail 'previous server remained stopped after offline migration failure'

# A fresh deployment with no existing data volume lets the server perform its initial migrations.
app="$(make_fixture fresh-volume)"
state="$TMP/fresh-volume-state"
if run_deploy "$app" "$state" healthy false false "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 false sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor false 2 2 false; then :; else fail 'fresh-volume deployment failed'; fi
if grep -q 'server /app/hypercord-server --migrate-only' "$state/commands.log"; then
  fail 'fresh empty volume unexpectedly ran the offline legacy-data migration'
fi

# A new image without the generation-bound database guard is rejected before downtime.
app="$(make_fixture missing-new-bundle-cas-guard)"
state="$TMP/missing-new-bundle-cas-guard-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true "" false hypercord-test-actor false 1 2; then
  fail 'new image without generation-bound bundle CAS guard was accepted'
fi
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'unsupported new image changed the active image reference'
if grep -q 'stop server' "$state/commands.log" || grep -q 'up -d --no-deps' "$state/commands.log"; then
  fail 'unsupported new image changed the running service'
fi

# A target image without offline migration support is rejected before downtime.
app="$(make_fixture missing-offline-migration-capability)"
state="$TMP/missing-offline-migration-capability-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor false 2 2 false false false 0; then
  fail 'new image without offline migration support was accepted'
fi
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'unsupported offline migration image changed the active image reference'
if grep -q 'stop server' "$state/commands.log" || grep -q 'up -d --no-deps' "$state/commands.log" || [[ -f "$state/database-preflight-ran" ]]; then
  fail 'image without offline migration support changed the running service or reached database preflight'
fi

# The previous rollback image deliberately has offline-migration capability 0; CAS guard v2 alone is sufficient for normal restart.
# Failure: the new image is unhealthy, so the previous digest must be restored and restarted.
app="$(make_fixture rollback)"
state="$TMP/rollback-state"
if run_deploy "$app" "$state" unhealthy-then-healthy; then
  fail 'unhealthy release unexpectedly succeeded'
else
  result=$?
fi
assert_eq "$result" '1' 'unhealthy release must fail the deployment job'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'previous immutable image reference was not restored'
[[ -f "$app/backups/hypercord-data-stale.tar.gz" ]] || fail 'old backup was pruned before a successful deployment'
rollback_backup_count="$(find "$app/backups" -maxdepth 1 -type f -name 'hypercord-data-*.tar.gz' | wc -l)"
assert_eq "$rollback_backup_count" '2' 'failed deployment must retain both the previous backup and the new pre-deploy backup'
rollback_starts="$(grep -c 'up -d --no-deps' "$state/commands.log")"
if [[ "$rollback_starts" != '2' ]]; then
  cat "$state/commands.log" >&2
  fail "expected new start and rollback restart (got $rollback_starts)"
fi

# A failed new image must not roll back to an image that can remove the CAS guard.
app="$(make_fixture unsupported-rollback-guard)"
state="$TMP/unsupported-rollback-guard-state"
if run_deploy "$app" "$state" unhealthy-then-healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true "" false hypercord-test-actor false 2 1; then
  fail 'deployment unexpectedly succeeded with an unsupported rollback image'
else
  result=$?
fi
assert_eq "$result" '1' 'unsupported rollback image must fail the deployment job'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'unsupported rollback image reference was not retained for operator recovery'
rollback_starts="$(grep -c 'up -d --no-deps' "$state/commands.log")"
assert_eq "$rollback_starts" '1' 'unsupported rollback image was restarted'
[[ -f "$state/server-removed" ]] || fail 'failed new container was not removed when safe rollback was unavailable'
[[ -f "$state/server-stopped" ]] || fail 'service was not left stopped after refusing unsafe rollback'

# If Compose partially stops the current container and then fails, rollback must still restart it.
app="$(make_fixture partial-stop-failure)"
state="$TMP/partial-stop-failure-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb true; then
  fail 'partial stop failure unexpectedly succeeded'
else
  result=$?
fi
[[ "$result" -ne 0 ]] || fail 'partial stop failure did not fail deployment'
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'partial stop failure did not restore previous image reference'
rollback_starts="$(grep -c 'up -d --no-deps' "$state/commands.log")"
assert_eq "$rollback_starts" '1' 'partial stop failure must restart the previous container exactly once'
[[ ! -f "$state/server-stopped" ]] || fail 'partial stop failure left the old server stopped'

# A stopped server container is still discovered with `compose ps --all`, backed up, and restarted.
app="$(make_fixture stopped-server)"
state="$TMP/stopped-server-state"
if run_deploy "$app" "$state" healthy false true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true; then :; else fail 'stopped existing server deployment failed'; fi
[[ -f "$app/backups/$(find "$app/backups" -maxdepth 1 -name 'hypercord-data-*.tar.gz' -printf '%f\n' | head -1)" ]] || fail 'stopped server data volume was not backed up'
grep -q 'stop server' "$state/commands.log" || fail 'stopped server was not passed through the stop/backup sequence'

# A running image that differs from image.env must be reconciled manually before deployment.
app="$(make_fixture running-image-mismatch)"
state="$TMP/running-image-mismatch-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc; then
  fail 'running image/image.env mismatch was accepted'
fi
[[ "$(cat "$app/deploy/image.env")" == 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' ]] || fail 'image.env was not restored after mismatch rejection'
if grep -q 'stop server' "$state/commands.log" || grep -q 'up -d --no-deps' "$state/commands.log"; then
  fail 'server was modified despite image.env mismatch'
fi

# Duplicate image.env values are ambiguous and must fail before contacting Docker.
app="$(make_fixture duplicate-image-env)"
printf 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\n' >> "$app/deploy/image.env"
state="$TMP/duplicate-image-env-state"
docker_bin="$(make_fake_docker)"
if printf 'synthetic-ghcr-token\n' | SSH_ORIGINAL_COMMAND='deploy hypercord-test-actor sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' HYPERCORD_DEPLOY_DIR="$app" HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" DOCKER_BIN="$docker_bin" FAKE_DOCKER_STATE="$state" "$SCRIPT" >/dev/null 2>&1; then
  fail 'duplicate image.env entries were accepted'
fi
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked with an ambiguous image.env'

# A failed GHCR pull leaves the active rollback image reference and running service untouched.
app="$(make_fixture pull-failure)"
state="$TMP/pull-failure-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor true; then
  fail 'failed GHCR pull unexpectedly succeeded'
fi
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' 'failed pull changed the active rollback image reference'
if grep -q 'stop server' "$state/commands.log"; then fail 'failed pull stopped the running production server'; fi
if grep -q 'image tag' "$state/commands.log"; then fail 'bootstrap image tag was created before the new image pull succeeded'; fi
if find "$app/deploy" -maxdepth 1 -name '.image.env.pending.*' -print -quit | grep -q .; then fail 'failed pull left a pending image environment file'; fi

# First-time bootstrap also leaves the live service and absent image.env untouched when pull fails.
app="$(make_fixture bootstrap-pull-failure)"
rm -f "$app/deploy/image.env"
state="$TMP/bootstrap-pull-failure-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb false hypercord-test-actor true; then
  fail 'first-time bootstrap with failed pull unexpectedly succeeded'
fi
[[ ! -e "$app/deploy/image.env" ]] || fail 'failed bootstrap pull created an active image.env'
if grep -q 'stop server' "$state/commands.log"; then fail 'failed bootstrap pull stopped the running production server'; fi
if grep -q 'image tag' "$state/commands.log"; then fail 'failed bootstrap pull created a rollback tag unnecessarily'; fi

# First-time migration pins the running local image by immutable image ID before downtime.
app="$(make_fixture bootstrap-migration)"
rm -f "$app/deploy/image.env"
state="$TMP/bootstrap-migration-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc; then :; else fail 'first-time bootstrap migration failed'; fi
assert_eq "$(cat "$app/deploy/image.env")" 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' 'bootstrap deployment did not persist the new immutable GHCR image'
grep -Fq 'image tag sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc hypercord-local:rollback-cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' "$state/commands.log" || fail 'bootstrap did not pin the running local image for rollback'
[[ -s "$(find "$app/backups" -maxdepth 1 -type f -name 'hypercord-data-*.tar.gz' -print -quit)" ]] || fail 'bootstrap did not back up the existing data volume'

# An invalid running image ID must fail closed before stopping the current server.
app="$(make_fixture bootstrap-invalid-image-id)"
rm -f "$app/deploy/image.env"
state="$TMP/bootstrap-invalid-image-id-state"
if run_deploy "$app" "$state" healthy true true "" false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 true not-a-sha256; then
  fail 'invalid running image ID was accepted during bootstrap'
else
  result=$?
fi
[[ "$result" -ne 0 ]] || fail 'invalid running image ID did not fail deployment'
if grep -q 'stop server' "$state/commands.log"; then fail 'invalid image ID stopped the production service'; fi

# A persisted local bootstrap rollback tag is accepted only when it matches the running image ID.
app="$(make_fixture persisted-local-rollback)"
printf 'HYPERCORD_IMAGE=hypercord-local:rollback-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n' > "$app/deploy/image.env"
chmod 600 "$app/deploy/image.env"
state="$TMP/persisted-local-rollback-state"
mkdir -p "$state"
touch "$state/bootstrap-tag-created"
if run_deploy "$app" "$state" healthy; then :; else fail 'persisted local bootstrap rollback tag was rejected'; fi

# If Docker volume inventory fails, fail closed rather than creating a new empty volume.
app="$(make_fixture volume-list-error)"
state="$TMP/volume-list-error-state"
if run_deploy "$app" "$state" healthy false false "" true alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 false; then
  fail 'Docker volume-list failure was treated as an empty volume list'
else
  result=$?
fi
[[ "$result" -ne 0 ]] || fail 'volume-list error did not fail deployment'
if grep -q 'up -d --no-deps' "$state/commands.log"; then
  fail 'deployment started with an unverified data volume'
fi

# A volume from another Compose project must not be replaced by a new empty volume.
app="$(make_fixture volume-name-mismatch)"
state="$TMP/volume-name-mismatch-state"
if run_deploy "$app" "$state" healthy false false 'legacy_project_app_data' false alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 false; then
  fail 'deployment accepted an unexpected existing app_data volume name'
else
  result=$?
fi
[[ "$result" -ne 0 ]] || fail 'volume name mismatch did not fail deployment'
if grep -q 'up -d --no-deps' "$state/commands.log"; then
  fail 'deployment started despite a volume-name mismatch'
fi


# Mutable backup utility tags are rejected before any Docker command is executed.
app="$(make_fixture mutable-backup-image)"
state="$TMP/mutable-backup-image-state"
if run_deploy "$app" "$state" healthy true true "" false 'alpine:3.23'; then
  fail 'mutable backup utility image tag was accepted'
else
  result=$?
fi
[[ "$result" -ne 0 ]] || fail 'mutable backup utility image did not fail deployment'
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked with a mutable backup utility image'

# Unsupported 32-bit ARM hosts are rejected before any Docker command is executed.
app="$(make_fixture unsupported-architecture)"
state="$TMP/unsupported-architecture-state"
docker_bin="$(make_fake_docker)"
fake_uname="$TMP/fake-uname"
mkdir -p "$fake_uname"
cat > "$fake_uname/uname" <<'UNAME'
#!/usr/bin/env bash
if [[ "${1:-}" == -m ]]; then
  printf 'armv7l\n'
else
  exec /usr/bin/uname "$@"
fi
UNAME
chmod 755 "$fake_uname/uname"
set +e
printf 'synthetic-ghcr-token\n' | \
  PATH="$fake_uname:$PATH" \
  SSH_ORIGINAL_COMMAND='deploy hypercord-test-actor sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
  HYPERCORD_DEPLOY_DIR="$app" \
  HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" \
  DOCKER_BIN="$docker_bin" \
  FAKE_DOCKER_STATE="$state" \
  "$SCRIPT" >/dev/null 2>&1
result=$?
set -e
[[ "$result" -ne 0 ]] || fail 'unsupported 32-bit ARM architecture was accepted'
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked on an unsupported architecture'

# A mutable image tag must not be accepted as the rollback target.
app="$(make_fixture mutable-image-tag)"
printf 'HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord:v1.0.0\n' > "$app/deploy/image.env"
chmod 600 "$app/deploy/image.env"
state="$TMP/mutable-image-tag-state"
docker_bin="$(make_fake_docker)"
if printf 'synthetic-ghcr-token\n' | SSH_ORIGINAL_COMMAND='deploy hypercord-test-actor sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' HYPERCORD_DEPLOY_DIR="$app" HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" DOCKER_BIN="$docker_bin" FAKE_DOCKER_STATE="$state" "$SCRIPT" >/dev/null 2>&1; then
  fail 'mutable previous image tag was accepted for rollback'
fi
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked before rejecting a mutable previous image tag'

# A second deployment must fail before Docker access while the deployment lock is held.
app="$(make_fixture deployment-lock)"
state="$TMP/deployment-lock-state"
docker_bin="$(make_fake_docker)"
lock_file="$app/deploy/.deploy.lock"
lock_ready="$TMP/deployment-lock-ready"
lock_release="$TMP/deployment-lock-release"
mkdir -p "$app/deploy"
mkfifo "$lock_release"
(
  exec 9>"$lock_file"
  flock -n 9 || exit 1
  : > "$lock_ready"
  IFS= read -r _ < "$lock_release"
) &
LOCK_PID=$!
locked=false
for ((attempt = 0; attempt < 100; attempt++)); do
  if [[ -f "$lock_ready" ]]; then
    locked=true
    break
  fi
  if ! kill -0 "$LOCK_PID" 2>/dev/null; then
    wait "$LOCK_PID" || true
    LOCK_PID=''
    fail 'background process exited before acquiring the deployment lock'
  fi
  sleep 0.1
done
[[ "$locked" == true ]] || fail 'background process did not acquire the deployment lock within 10 seconds'
if flock -n "$lock_file" -c true >/dev/null 2>&1; then
  fail 'a second process acquired the deployment lock while it was held'
fi
set +e
printf 'synthetic-ghcr-token\n' | SSH_ORIGINAL_COMMAND='deploy hypercord-test-actor sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' HYPERCORD_DEPLOY_DIR="$app" HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" DOCKER_BIN="$docker_bin" FAKE_DOCKER_STATE="$state" "$SCRIPT" >/dev/null 2>&1
result=$?
set -e
printf 'release\n' > "$lock_release"
wait "$LOCK_PID" || true
LOCK_PID=''
[[ "$result" -ne 0 ]] || fail 'concurrent deployment lock was not enforced'
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked while another deployment held the lock'

# Empty stdin must reject a smoke probe before Docker, locks, backups or image changes.
app="$(make_fixture missing-token)"
state="$TMP/missing-token-state"
docker_bin="$(make_fake_docker)"
set +e
SSH_ORIGINAL_COMMAND='deploy Forexpuk sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
  HYPERCORD_DEPLOY_DIR="$app" \
  HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" \
  DOCKER_BIN="$docker_bin" \
  FAKE_DOCKER_STATE="$state" \
  "$SCRIPT" </dev/null >"$TMP/missing-token.log" 2>&1
result=$?
set -e
[[ "$result" -eq 1 ]] || fail 'missing GHCR token did not return the expected controlled rejection'
grep -Fq 'Missing ephemeral GHCR read token on stdin.' "$TMP/missing-token.log" || fail 'missing-token rejection message was not emitted'
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked for a no-token SSH smoke probe'
[[ ! -e "$app/deploy/.deploy.lock" ]] || fail 'deployment lock was created before token validation'
backup_files="$(find "$app/backups" -maxdepth 1 -type f -printf '%f\n' | sort)"
[[ "$backup_files" == 'hypercord-data-stale.tar.gz' ]] || fail 'backup state changed before token validation'

# Invalid SSH command must be rejected before Docker or filesystem state is changed.
app="$(make_fixture invalid)"
state="$TMP/invalid-state"
docker_bin="$(make_fake_docker)"
set +e
printf 'synthetic-ghcr-token\n' | SSH_ORIGINAL_COMMAND='bash -i' HYPERCORD_DEPLOY_DIR="$app" HYPERCORD_DEPLOY_CONFIG="$TMP/no-config" DOCKER_BIN="$docker_bin" FAKE_DOCKER_STATE="$state" "$SCRIPT" >/dev/null 2>&1
result=$?
set -e
[[ "$result" -ne 0 ]] || fail 'invalid SSH command was accepted'
[[ ! -f "$state/commands.log" ]] || fail 'Docker was invoked for an invalid SSH command'

printf 'PASS: deployment success, pinned backup image, CAS/offline-migration capability preflight, read-only database preflight, safe/unsafe rollback handling, volume safety, architecture, no-token preflight and forced-command validation\n'
