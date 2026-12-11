#!/usr/bin/env bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
[[ $EUID -eq 0 ]] || { echo 'Run this test as root (CI invokes it through sudo).' >&2; exit 1; }
qa=$(mktemp -d)
cleanup() { rm -rf -- "$qa"; }
trap cleanup EXIT

install_dir="$qa/install"
mkdir -p "$install_dir/deploy/coturn" "$install_dir/backups"
cp "$repo/deploy/docker-compose.yml" "$install_dir/deploy/docker-compose.yml"
cp "$repo/deploy/coturn/turnserver.conf" "$install_dir/deploy/coturn/turnserver.conf"
# Simulate the production drift found by the root audit: Coturn allocates
# above the host firewall's configured UDP relay range.
sed -i 's/^max-port=49200$/max-port=49350/' "$install_dir/deploy/coturn/turnserver.conf"
cp "$repo/deploy/render-coturn-config.sh" "$install_dir/deploy/render-coturn-config.sh"
cat > "$install_dir/.env" <<'ENV'
DOMAIN=turn-qa.invalid
TURN_REALM=turn-qa.invalid
TURN_SECRET=synthetic-local-qa-only-0123456789abcdef
ENV
cat > "$install_dir/deploy/image.env" <<'ENV'
HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord:qa-unused
ENV
: > "$install_dir/firebase-sa.json"
chmod 0600 "$install_dir/.env" "$install_dir/deploy/image.env"
chmod 0644 "$install_dir/deploy/docker-compose.yml" "$install_dir/deploy/coturn/turnserver.conf"

compose_hash_before=$(sha256sum "$install_dir/deploy/docker-compose.yml" | awk '{print $1}')
config_hash_before=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
check_output=$(bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" 2>&1 || true)
[[ ! -e "$install_dir/.turn-secret-migration.lock" ]]
[[ "$compose_hash_before" == "$(sha256sum "$install_dir/deploy/docker-compose.yml" | awk '{print $1}')" ]]
[[ "$config_hash_before" == "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" ]]
if [[ "$check_output" == *synthetic-local-qa-only* ]]; then
  echo 'migration check leaked the synthetic TURN secret' >&2
  exit 1
fi
if [[ "$check_output" != *'migration is required'* ]]; then
  echo "migration check did not detect the legacy configuration: $check_output" >&2
  exit 1
fi

apply_output=$(bash "$repo/deploy/migrate-turn-secret.sh" --apply "$install_dir" 2>&1)
if [[ "$apply_output" == *synthetic-local-qa-only* ]]; then
  echo 'migration apply leaked the synthetic TURN secret' >&2
  exit 1
fi

if grep -Eq '^[[:space:]]*-[[:space:]]*--(static-auth-secret|realm)=' "$install_dir/deploy/docker-compose.yml"; then
  echo 'TURN secret or realm is still passed through Compose command arguments' >&2
  exit 1
fi
grep -qx 'realm=turn-qa.invalid' "$install_dir/deploy/coturn/turnserver.conf"
grep -qx 'static-auth-secret=synthetic-local-qa-only-0123456789abcdef' "$install_dir/deploy/coturn/turnserver.conf"
grep -qx 'min-port=49160' "$install_dir/deploy/coturn/turnserver.conf"
grep -qx 'max-port=49200' "$install_dir/deploy/coturn/turnserver.conf"
if grep -qx 'max-port=49350' "$install_dir/deploy/coturn/turnserver.conf"; then echo 'migration did not reconcile the Coturn relay range' >&2; exit 1; fi
[[ "$(stat -c '%a' "$install_dir/deploy/coturn/turnserver.conf")" == 440 ]]
[[ "$(stat -c '%u:%g' "$install_dir/deploy/coturn/turnserver.conf")" == 0:65533 ]]
backup_dir=$(find "$install_dir/backups" -mindepth 1 -maxdepth 1 -type d -name 'turn-secret-migration.*' -print -quit)
[[ -n "$backup_dir" ]]
[[ "$(stat -c '%a' "$backup_dir")" == 700 ]]
[[ "$(stat -c '%a' "$install_dir/backups")" == 700 ]]
test -f "$backup_dir/docker-compose.yml"
test -f "$backup_dir/turnserver.conf"

post_check=$(bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" 2>&1)
[[ "$post_check" == *'does not pass them as process arguments'* ]]

# The read-only check must also reject a secret file readable by unrelated host users.
chmod 0644 "$install_dir/deploy/coturn/turnserver.conf"
if bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'migration check accepted an over-permissive Coturn secret file' >&2
  exit 1
fi
chmod 0440 "$install_dir/deploy/coturn/turnserver.conf"
chown root:65533 "$install_dir/deploy/coturn/turnserver.conf"
bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null

# The read-only check must also reject a runtime environment file that is not root-only.
chmod 0644 "$install_dir/.env"
if bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'migration check accepted a world-readable runtime environment file' >&2
  exit 1
fi
chmod 0600 "$install_dir/.env"
chown root:root "$install_dir/.env"
bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null

# The resolved Coturn service must not receive TURN credentials through environment.
cp "$install_dir/deploy/docker-compose.yml" "$qa/docker-compose.yml.original"
compose_tmp="$qa/docker-compose.yml.injected"
# shellcheck disable=SC2016 # Keep the Compose interpolation literal for the negative test.
sed '/^  coturn:$/a\
    environment:\
      TURN_SECRET: ${TURN_SECRET}' "$install_dir/deploy/docker-compose.yml" > "$compose_tmp"
mv "$compose_tmp" "$install_dir/deploy/docker-compose.yml"
if bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null 2>&1; then
  echo 'migration check accepted TURN_SECRET in Coturn environment' >&2
  exit 1
fi
cp "$qa/docker-compose.yml.original" "$install_dir/deploy/docker-compose.yml"
bash "$repo/deploy/migrate-turn-secret.sh" --check "$install_dir" >/dev/null

# An invalid replacement secret must be rejected before the existing config changes.
config_hash=$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')
cat > "$install_dir/.env" <<'ENV'
TURN_REALM=turn-qa.invalid
TURN_SECRET=too-short
ENV
if bash "$repo/deploy/render-coturn-config.sh" "$install_dir/.env" "$install_dir/deploy/coturn/turnserver.conf" >/dev/null 2>&1; then
  echo 'renderer accepted an undersized TURN secret' >&2
  exit 1
fi
[[ "$config_hash" == "$(sha256sum "$install_dir/deploy/coturn/turnserver.conf" | awk '{print $1}')" ]]

echo 'Coturn secret migration checks passed (synthetic credentials only).'
