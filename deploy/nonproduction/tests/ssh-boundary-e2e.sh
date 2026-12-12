#!/usr/bin/env bash
# Execute ONLY inside a disposable container with sshd, sudo, Python and
# no Docker socket or host networking. Tests real sshd + sudo authorization.
set -euo pipefail
[[ -f /.dockerenv && $EUID == 0 && ! -S /var/run/docker.sock ]]
# Default SSH port is safe only in a dedicated loopback-only namespace.
[[ "$(ls /sys/class/net)" == lo ]]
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
install -m 644 "$src"/{remote-rollout.py,rollout.py,compose.vps.yml,remote-production.py,production_rollout.py,stage_acceptance.py,candidate_evidence.py,legacy-probe-only.sh,operations_readiness.py,periodic_backup.py,remote-publication.py,publication_authorization.py,publication_evidence.py} /opt/hypercord/nonproduction/
install -d -m 700 /etc/hypercord/nonproduction /run/sshd
install -m 440 "$src/hypercord-nonproduction.sudoers" /etc/sudoers.d/hypercord-nonproduction
install -m 440 "$src/hypercord-production-promotion.sudoers" /etc/sudoers.d/hypercord-production-promotion
install -m 440 "$src/hypercord-publication-verification.sudoers" /etc/sudoers.d/hypercord-publication-verification
visudo -c >/dev/null
ssh-keygen -q -t ed25519 -N '' -f "$work/host"
# The disposable network namespace exposes no host port. Use the same
# default port as the production runner client.
printf '127.0.0.1 %s\n' "$(cat "$work/host.pub")" > "$work/known_hosts"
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
user=hypercord-prod-deploy
useradd --no-create-home --home-dir "/var/lib/$user" --shell /bin/sh "$user"
passwd -l "$user" >/dev/null
install -d -m 755 "/var/lib/$user" "/var/lib/$user/.ssh"
ssh-keygen -q -t ed25519 -N '' -f "$work/prod"
awk -v key="$(awk '{print $2}' "$work/prod.pub")" \
  'index($0, "REPLACE_WITH_PROD_PUBLIC_KEY") {sub("REPLACE_WITH_PROD_PUBLIC_KEY", key); print}' \
  "$src/authorized_keys.example" > "/var/lib/$user/.ssh/authorized_keys"
chmod 644 "/var/lib/$user/.ssh/authorized_keys"
python3 - "$work/prod.json" <<'PYTHON'
import json
import sys
def digest(c):
    return "sha256:" + c * 64
candidate = dict(schema=3, repository="Forexpuk/hypercord", run_id=1, run_attempt=1,
                 oci_build_invocation="https://github.com/Forexpuk/hypercord/actions/runs/1/attempts/1",
                 source_sha="a"*40, workflow_sha="a"*40, oci_build_workflow_sha="a"*40, release_tag="v1.0.0", index_digest=digest("b"),
                 runtime_tested_platform="amd64",
                 platforms={"amd64": {"manifest": digest("c"), "image": digest("d")},
                            "arm64": {"manifest": digest("e"), "image": digest("f")}})
with open(sys.argv[1], "w") as out:
    json.dump(dict(candidate=candidate, lease_id="a"*32, expected_previous=digest("1"),
                   approval_sha256=digest("2")), out)
PYTHON
user=hypercord-publication-verify
useradd --no-create-home --home-dir "/var/lib/$user" --shell /bin/sh "$user"
passwd -l "$user" >/dev/null
install -d -m 755 "/var/lib/$user" "/var/lib/$user/.ssh"
ssh-keygen -q -t ed25519 -N '' -f "$work/publication"
awk -v key="$(awk '{print $2}' "$work/publication.pub")" \
  'index($0, "REPLACE_WITH_PUBLICATION_PUBLIC_KEY") {sub("REPLACE_WITH_PUBLICATION_PUBLIC_KEY", key); print}' \
  "$src/authorized_keys.example" > "/var/lib/$user/.ssh/authorized_keys"
chmod 644 "/var/lib/$user/.ssh/authorized_keys"
python3 - "$work/prod.json" "$work/publication.json" <<'PYTHON'
import json, sys
candidate = json.load(open(sys.argv[1]))['candidate']
record = dict(schema=1, repository='Forexpuk/hypercord', candidate=candidate, promotion_run_id=2,
              promotion_run_attempt=1, promotion_source_sha='a'*40, client_artifacts_digest='sha256:'+'f'*64)
request = dict(schema=1, publication=record, publication_run_id=3, publication_run_attempt=1,
               publication_workflow_sha='a'*40, purpose='clients')
with open(sys.argv[2], 'w') as out:
    json.dump(dict(request=request, approval_sha256='sha256:'+'a'*64),out)
PYTHON
cat > "$work/sshd_config" <<EOF
Port 22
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
AllowUsers hypercord-dev-deploy hypercord-stage-deploy hypercord-prod-deploy hypercord-publication-verify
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
  local account="hypercord-$user-deploy"
  if [[ $user == publication ]]; then account=hypercord-publication-verify; fi
  ssh -F /dev/null -p 22 -i "$work/$key" -o BatchMode=yes \
    -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$work/known_hosts" -o GlobalKnownHostsFile=/dev/null \
    -o ConnectTimeout=2 -o LogLevel=ERROR "$@" "$account@127.0.0.1" "$command"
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
# The production account has no control directory in this SSH-only lab.
# Valid request must reach root-only production configuration, not start Docker.
denied 'PROD valid shape reaches missing trusted configuration' 'Promotion refused: FileNotFoundError' \
  ssh_run prod prod promote < "$work/prod.json"
# Both backup dependencies must be present and trusted before promotion begins.
# An empty request reaches request validation only with a complete installation.
denied 'PROD complete installation rejects empty request' 'Invalid promotion request length' \
  ssh_run prod prod promote </dev/null
for module in operations_readiness.py periodic_backup.py; do
  module_path="/opt/hypercord/nonproduction/$module"
  chmod 666 "$module_path"
  denied "PROD rejects writable $module" 'Untrusted promotion implementation' \
    ssh_run prod prod promote < "$work/prod.json"
  chmod 644 "$module_path"
  mv "$module_path" "$module_path.saved"
  denied "PROD rejects absent $module" 'Promotion refused: FileNotFoundError' \
    ssh_run prod prod promote </dev/null
  mv "$module_path.saved" "$module_path"
done
denied 'PROD cannot invoke deploy' 'Only promote is permitted' ssh_run prod prod deploy < "$work/prod.json"
denied 'PROD cannot invoke shell' 'Only promote is permitted' ssh_run prod prod id </dev/null
denied 'PROD rejects DEV request' 'Invalid promotion request' ssh_run prod prod promote < "$work/dev.json"
for contour in dev stage; do
  denied "$contour key cannot authenticate as PROD" 'Permission denied' \
    ssh_run "$contour" prod promote < "$work/prod.json"
  denied "PROD key cannot authenticate as $contour" 'Permission denied' \
    ssh_run prod "$contour" deploy < "$work/$contour.json"
  user="hypercord-$contour-deploy"
  if runuser -u "$user" -- sudo -n -l /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-production.py >/dev/null 2>&1; then
    echo 'Nonproduction account has production sudo authorization' >&2; exit 1
  fi
  denied "$contour cannot sudo production" 'not allowed|a password is required' runuser -u "$user" -- \
    sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-production.py </dev/null
  denied "PROD cannot sudo $contour" 'not allowed|a password is required' runuser -u hypercord-prod-deploy -- \
    sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-rollout.py "$contour" </dev/null
done
runuser -u hypercord-prod-deploy -- sudo -n -l /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-production.py >/dev/null
denied 'PROD cannot sudo arbitrary root shell' 'not allowed|a password is required' \
  runuser -u hypercord-prod-deploy -- sudo -n /bin/sh -c id
denied 'Publication valid shape reaches missing trusted configuration' 'Publication verification refused: FileNotFoundError' \
  ssh_run publication publication verify-publication < "$work/publication.json"
denied 'Publication empty request' 'Invalid publication request length' \
  ssh_run publication publication verify-publication </dev/null
denied 'Publication cannot promote' 'Only verify-publication is permitted' \
  ssh_run publication publication promote < "$work/prod.json"
denied 'Publication cannot deploy' 'Only verify-publication is permitted' \
  ssh_run publication publication deploy < "$work/dev.json"
denied 'Publication cannot invoke shell' 'Only verify-publication is permitted' ssh_run publication publication id </dev/null
for module in publication_authorization.py publication_evidence.py; do
  chmod 666 "/opt/hypercord/nonproduction/$module"
  denied "Publication rejects writable $module" 'Untrusted publication implementation' \
    ssh_run publication publication verify-publication < "$work/publication.json"
  chmod 644 "/opt/hypercord/nonproduction/$module"
done
for contour in dev stage prod; do
  denied "$contour key cannot authenticate as publication" 'Permission denied' \
    ssh_run "$contour" publication verify-publication < "$work/publication.json"
  denied "Publication key cannot authenticate as $contour" 'Permission denied' \
    ssh_run publication "$contour" id </dev/null
  denied "$contour cannot sudo publication" 'not allowed|a password is required' \
    runuser -u "hypercord-$contour-deploy" -- sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-publication.py </dev/null
done
runuser -u hypercord-publication-verify -- sudo -n -l /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-publication.py >/dev/null
for contour in dev stage; do
  denied "Publication cannot sudo $contour" 'not allowed|a password is required' \
    runuser -u hypercord-publication-verify -- sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-rollout.py "$contour" </dev/null
done
denied 'Publication cannot sudo PROD' 'not allowed|a password is required' \
  runuser -u hypercord-publication-verify -- sudo -n /usr/bin/python3 -I -B /opt/hypercord/nonproduction/remote-production.py </dev/null
denied 'Publication cannot sudo arbitrary root shell' 'not allowed|a password is required' \
  runuser -u hypercord-publication-verify -- sudo -n /bin/sh -c id
# Exercise the exact publication runner transport with real sshd, rather
# than only invoking the gateway manually. The fixture has no Docker daemon;
# successful authentication must reach the real missing-config refusal.
python3 -B "$src/tests/publication-runner-ssh-lab.py" "$work" "$src"
printf 'PASS: actual separate publication SSH identity, fixed observation command and scoped sudo boundaries\n'
printf 'PASS: actual DEV/STAGE/PROD SSH forced commands, separate keys, scoped sudo and approval denials; approved-shaped requests reach isolated configuration/Docker boundaries\n'
