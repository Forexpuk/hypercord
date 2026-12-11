#!/usr/bin/env bash
# Execute ONLY inside a disposable container with sshd, sudo, Python and
# no Docker socket or host networking. Tests real sshd + sudo authorization.
set -euo pipefail
[[ -f /.dockerenv && $EUID == 0 && ! -S /var/run/docker.sock ]]
src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ ! -e /opt/hypercord && ! -e /etc/hypercord ]]
umask 077
printf "127.0.0.1 %s\n" "$(hostname)" >> /etc/hosts
work="$(mktemp -d)"
sshd_pid=''
cleanup() {
  if [[ -n $sshd_pid ]]; then kill "$sshd_pid" 2>/dev/null || true; wait "$sshd_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
install -d -m 755 /opt/hypercord /opt/hypercord/nonproduction /etc/hypercord
install -m 644 "$src"/{remote-rollout.py,rollout.py,compose.vps.yml} /opt/hypercord/nonproduction/
install -d -m 700 /etc/hypercord/nonproduction /run/sshd
install -m 440 "$src/hypercord-nonproduction.sudoers" /etc/sudoers.d/hypercord-nonproduction
visudo -c >/dev/null
ssh-keygen -q -t ed25519 -N '' -f "$work/host"
printf '[127.0.0.1]:22222 %s\n' "$(cat "$work/host.pub")" > "$work/known_hosts"
for contour in dev stage; do
  user="hypercord-$contour-deploy"
  useradd --no-create-home --home-dir "/var/lib/$user" --shell /bin/sh "$user"
  passwd -l "$user" >/dev/null
  install -d -m 755 "/var/lib/$user"
  install -d -m 755 "/var/lib/$user/.ssh"
  ssh-keygen -q -t ed25519 -N '' -f "$work/$contour"
  case "$contour" in
    dev) placeholder=REPLACE_WITH_DEV_PUBLIC_KEY ;;
    stage) placeholder=REPLACE_WITH_STAGE_PUBLIC_KEY ;;
  esac
  awk -v marker="$placeholder" -v key="$(awk '{print $2}' "$work/$contour.pub")" \
    'index($0, marker) {sub(marker, key); print}' "$src/authorized_keys.example" \
    > "/var/lib/$user/.ssh/authorized_keys"
  chmod 644 "/var/lib/$user/.ssh/authorized_keys"
  target="/etc/hypercord/nonproduction/$contour"
  install -d -m 700 "$target" "$target/registry"
  printf '{}\n' > "$target/registry/config.json"
  printf 'MCP_ENABLED=false\n' > "$target/runtime.env"
  python3 - "$contour" "$target" "$work" <<'PY'
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
contour, target, work = sys.argv[1:]
request = dict(environment=contour, digest="sha256:" + "a"*64,
               source_sha="b"*40, expected_previous="none", approval_id="c"*32)
Path(work, contour + ".json").write_text(json.dumps(request))
Path(target, "approved.json").write_text(json.dumps(dict(request, expires_at=(
    datetime.now(timezone.utc) + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ"))))
Path(target, "target.json").write_text(json.dumps(dict(network_id="d"*64, cpu="0.5", memory="256m")))
PY
done
cat > "$work/sshd_config" <<EOF
Port 22222
ListenAddress 127.0.0.1
HostKey $work/host
PidFile $work/sshd.pid
AuthorizedKeysFile .ssh/authorized_keys
PubkeyAuthentication yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PermitUserEnvironment no
AllowUsers hypercord-dev-deploy hypercord-stage-deploy
UsePAM yes
StrictModes yes
DisableForwarding yes
PermitTTY no
LogLevel ERROR
EOF
/usr/sbin/sshd -t -f "$work/sshd_config"
/usr/sbin/sshd -D -e -f "$work/sshd_config" > "$work/sshd.log" 2>&1 &
sshd_pid=$!
ssh_run() {
  local key=$1 user=$2 command=$3
  shift 3
  ssh -F /dev/null -p 22222 -i "$work/$key" -o BatchMode=yes \
    -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$work/known_hosts" -o GlobalKnownHostsFile=/dev/null \
    -o ConnectTimeout=2 -o LogLevel=ERROR "$@" "hypercord-$user-deploy@127.0.0.1" "$command"
}
# The first successful authentication probe waits for sshd, not for a fixed sleep.
ready=false
for _ in $(seq 1 30); do
  if ssh_run dev dev shell </dev/null > "$work/probe" 2>&1; then
    echo 'Shell unexpectedly permitted' >&2; exit 1
  fi
  if grep -Fq 'Only deploy is permitted' "$work/probe"; then ready=true; break; fi
  sleep 0.2
done
if [[ $ready != true ]]; then cat "$work/probe" "$work/sshd.log" >&2; exit 1; fi
denied() {
  local label=$1 expected=$2
  shift 2
  if "$@" > "$work/result" 2>&1; then echo "Unexpected success: $label" >&2; exit 1; fi
  if ! grep -Eq "$expected" "$work/result"; then
    echo "Unexpected refusal: $label" >&2; cat "$work/result" >&2; exit 1
  fi
}
# No Docker executable/socket is installed. Exact approved requests should
# reach the real rollout's Docker boundary, not fail at SSH or sudo.
for contour in dev stage; do
  denied "$contour exact approval" 'Deployment refused: FileNotFoundError' \
    ssh_run "$contour" "$contour" deploy < "$work/$contour.json"
  denied "$contour shell" 'Only deploy is permitted' ssh_run "$contour" "$contour" id </dev/null
  denied "$contour arbitrary command" 'Only deploy is permitted' \
    ssh_run "$contour" "$contour" 'deploy extra' </dev/null
done
denied 'DEV key cannot authenticate as STAGE' 'Permission denied' \
  ssh_run dev stage deploy < "$work/stage.json"
denied 'STAGE key cannot authenticate as DEV' 'Permission denied' \
  ssh_run stage dev deploy < "$work/dev.json"
denied 'DEV cannot request STAGE' 'Wrong contour' ssh_run dev dev deploy < "$work/stage.json"
denied 'STAGE cannot request DEV' 'Wrong contour' ssh_run stage stage deploy < "$work/dev.json"
python3 - "$work/dev.json" "$work/unapproved.json" <<'PY'
import json
import sys
data = json.load(open(sys.argv[1]))
data["digest"] = "sha256:" + "e"*64
with open(sys.argv[2], "w") as out:
    json.dump(data, out)
PY
denied 'Different digest' 'Request does not match operator approval' \
  ssh_run dev dev deploy < "$work/unapproved.json"
# Check exact sudo privileges directly, without relying on the forced command.
for contour in dev stage; do
  if [[ $contour == dev ]]; then other=stage; else other=dev; fi
  user="hypercord-$contour-deploy"
  runuser -u "$user" -- sudo -n -l /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-rollout.py "$contour" >/dev/null
  if runuser -u "$user" -- sudo -n -l /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-rollout.py "$other" >/dev/null 2>&1; then
    echo 'Unexpected sudo authorization for other contour' >&2; exit 1
  fi
  denied "$contour other sudo contour" 'not allowed|a password is required' runuser -u "$user" -- \
    sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-rollout.py "$other" </dev/null
  denied "$contour arbitrary root shell" 'not allowed|a password is required' runuser -u "$user" -- sudo -n /bin/sh -c id
done
printf 'PASS: actual SSH forced commands, separate keys, scoped sudo and approval denials; approved request reaches isolated Docker boundary\n'
