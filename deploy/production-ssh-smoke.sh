#!/usr/bin/env bash
# Verify the GitHub-held production SSH identity and forced command without deploying.
# Deliberately send no GHCR token: the remote script must reject before side effects.
set -Eeuo pipefail
umask 077

: "${PRODUCTION_HOST:?PRODUCTION_HOST secret is required}"
: "${PRODUCTION_USER:?PRODUCTION_USER secret is required}"
: "${PRODUCTION_SSH_PRIVATE_KEY:?PRODUCTION_SSH_PRIVATE_KEY secret is required}"
: "${PRODUCTION_SSH_KNOWN_HOSTS:?PRODUCTION_SSH_KNOWN_HOSTS secret is required}"
: "${RUNNER_TEMP:?RUNNER_TEMP must be set by GitHub Actions}"
: "${GITHUB_ACTOR:?GITHUB_ACTOR must be set by GitHub Actions}"

[[ "$PRODUCTION_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || {
  echo '::error::PRODUCTION_HOST must be a DNS name or IPv4 address without a port.'
  exit 1
}
[[ "$PRODUCTION_USER" == 'hypercord-deploy' ]] || {
  echo '::error::Unexpected production deployment user.'
  exit 1
}

ssh_dir="$(mktemp -d "$RUNNER_TEMP/hypercord-ssh-smoke.XXXXXX")"
trap 'rm -rf "$ssh_dir"' EXIT
printf '%s\n' "$PRODUCTION_SSH_PRIVATE_KEY" > "$ssh_dir/id_ed25519"
printf '%s\n' "$PRODUCTION_SSH_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
chmod 600 "$ssh_dir/id_ed25519" "$ssh_dir/known_hosts"

ssh-keygen -y -P '' -f "$ssh_dir/id_ed25519" > "$ssh_dir/id_ed25519.pub"
fingerprint="$(ssh-keygen -lf "$ssh_dir/id_ed25519.pub" | awk '{print $2}')"
[[ "$fingerprint" == 'SHA256:qoM57uPukHaYEUDu7aevwhsT8htPK2T1QH8bKzZseoY' ]] || {
  echo '::error::GitHub deployment private key does not match the VPS authorized key.'
  exit 1
}
ssh-keygen -F "$PRODUCTION_HOST" -f "$ssh_dir/known_hosts" > /dev/null

set +e
output="$(ssh \
  -i "$ssh_dir/id_ed25519" \
  -o IdentitiesOnly=yes \
  -o BatchMode=yes \
  -o PasswordAuthentication=no \
  -o KbdInteractiveAuthentication=no \
  -o StrictHostKeyChecking=yes \
  -o UpdateHostKeys=no \
  -o UserKnownHostsFile="$ssh_dir/known_hosts" \
  -o GlobalKnownHostsFile=/dev/null \
  -o ConnectTimeout=15 \
  -o RequestTTY=no \
  "$PRODUCTION_USER@$PRODUCTION_HOST" \
  "deploy $GITHUB_ACTOR sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  </dev/null 2>&1)"
status=$?
set -e

if [[ "$status" -ne 1 ]] || ! grep -Fq 'Missing ephemeral GHCR read token on stdin.' <<< "$output"; then
  printf '%s\n' "$output"
  echo '::error::Restricted SSH deployment path did not reach the expected safe pre-deployment rejection.'
  exit 1
fi

echo 'PASS: pinned host key, GitHub private key, SSH forced command and restricted sudo path verified; request stopped before Docker or production data operations.'
