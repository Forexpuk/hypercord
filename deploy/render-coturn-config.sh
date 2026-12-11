#!/usr/bin/env bash
# Render Coturn's runtime credentials into its root-owned, read-only config.
# Usage: render-coturn-config.sh /path/to/.env /path/to/turnserver.conf
set -euo pipefail
set +x

usage() {
  echo "Usage: $0 ENV_FILE CONFIG_FILE" >&2
  exit 2
}
die() {
  echo "[hypercord-coturn] ERROR: $*" >&2
  exit 1
}

[[ $# -eq 2 ]] || usage
env_file=$1
config_file=$2
[[ -f "$env_file" && ! -L "$env_file" ]] || die "Environment file is missing or is a symlink."
[[ -f "$config_file" && ! -L "$config_file" ]] || die "Coturn config is missing or is a symlink."

read_env_value() {
  local key=$1 line name count=0 value=
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" == *=* ]] || continue
    name=${line%%=*}
    if [[ "$name" == "$key" ]]; then
      count=$((count + 1))
      value=${line#*=}
    fi
  done < "$env_file"
  [[ $count -eq 1 ]] || die "Expected exactly one $key entry in the environment file."
  printf '%s' "$value"
}

turn_secret=$(read_env_value TURN_SECRET)
turn_realm=$(read_env_value TURN_REALM)
[[ "$turn_secret" =~ ^[A-Za-z0-9._~+/-]{32,128}={0,2}$ ]] || die "TURN_SECRET must be 32-130 URL-safe characters."
[[ "$turn_realm" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "TURN_REALM is not a valid DNS name or localhost."

config_dir=$(dirname -- "$config_file")
tmp_file=$(mktemp "$config_dir/.turnserver.conf.XXXXXX")
cleanup() {
  rm -f -- "$tmp_file"
  unset turn_secret
}
trap cleanup EXIT
umask 077
awk '
  {
    line = $0
    sub(/^[[:space:]]*/, "", line)
    split(line, fields, "=")
    key = tolower(fields[1])
    gsub(/[[:space:]]/, "", key)
    if (key == "realm" || key == "static-auth-secret" || key == "min-port" || key == "max-port") next
    print $0
  }
' "$config_file" > "$tmp_file"
printf 'realm=%s\nstatic-auth-secret=%s\nmin-port=49160\nmax-port=49200\n' "$turn_realm" "$turn_secret" >> "$tmp_file"
chmod 0600 "$tmp_file"
mv -f -- "$tmp_file" "$config_file"
trap - EXIT
unset turn_secret
printf '[hypercord-coturn] Rendered TURN credentials into %s (values redacted).\n' "$config_file"
