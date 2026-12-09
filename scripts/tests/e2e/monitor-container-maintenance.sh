#!/usr/bin/env bash
# Actual image smoke test on disposable, disconnected service instances.
set -euo pipefail
image="${1:?usage: monitor-container-maintenance.sh IMAGE}"
work="$(mktemp -d)"
chmod 700 "$work"
names=()
cleanup() {
  for name in "${names[@]}"; do docker rm -fv "$name" >/dev/null 2>&1 || true; done
  rm -rf -- "$work"
}
trap cleanup EXIT
prefix="hc-monitor-test-$(basename "$work" | tr -cd 'a-zA-Z0-9')"
uid="$(id -u)"
gid="$(id -g)"
# The writable test bind mounts belong to the invoking non-root user.
test "$uid" -ne 0
common=(--network none --read-only --cap-drop ALL --security-opt no-new-privileges
  --tmpfs /tmp:rw,noexec,nosuid,size=128m --user "$uid:$gid")
boot() {
  local name="$1" dir="$2"
  names+=("$name")
  docker run -d --name "$name" "${common[@]}" --mount "type=bind,src=$dir,dst=/data" \
    -e HTTP_ADDR=:8080 -e DATA_DIR=/data -e WEB_DIR=/app/web/out \
    -e SETUP_TOKEN=isolated-monitor-fixture -e SFU_NAT_1TO1_IP=off -e SFU_UDP_PORT=0 -e SFU_TCP_PORT=0 "$image" >/dev/null
  local ready=false
  for _ in $(seq 1 40); do
    if docker exec "$name" wget -q -O /dev/null http://127.0.0.1:8080/healthz; then ready=true; break; fi
    if [[ "$(docker inspect --format '{{.State.Running}}' "$name")" != true ]]; then break; fi
    sleep 1
  done
  if [[ "$ready" != true ]]; then docker logs "$name"; return 1; fi
  docker stop -t 10 "$name" >/dev/null
  docker rm -v "$name" >/dev/null
}
cli() {
  local snapshot="$1"; shift
  docker run --rm "${common[@]}" --tmpfs /data:rw,noexec,nosuid,size=8m \
    --mount "type=bind,src=$snapshot,dst=/source.db,readonly" \
    --mount "type=bind,src=$work/output,dst=/output" \
    --entrypoint /app/hypercord-monitor-migrate "$image" --source /source.db "$@"
}
mkdir -m 700 "$work/legacy" "$work/output" "$work/canonical" "$work/reversed"
boot "$prefix-fresh" "$work/legacy"
# Use the actual initialized database, not a handcrafted substitute schema.
# Modify only this stopped synthetic fixture and produce a closed snapshot.
python3 - "$work" <<'PY'
import sqlite3,sys
from pathlib import Path
p=Path(sys.argv[1])
with sqlite3.connect(p/'legacy/hypercord.db') as db:
    db.execute('pragma foreign_keys=on')
    assert db.execute("select module_id from modules where module_id in ('builtin.tamagotchi','builtin.server-monitor')").fetchall()==[('builtin.tamagotchi',)]
    db.execute("update modules set enabled=0, settings_json=? where module_id='builtin.tamagotchi'", ('{"poll_interval_sec":17,"show_ssh_counter":false,"historical":9007199254740993}',))
    db.execute("insert into module_kv(module_id,scope,key,value_json,updated_at) values ('builtin.tamagotchi','global','fixture','{}',1)")
    db.execute("insert into module_secrets(module_id,key,value,updated_at) values ('builtin.tamagotchi','fixture','synthetic-fixture',1)")
    db.commit()
    db.execute("vacuum into ?", (str(p/'snapshot.db'),))
PY
chmod 600 "$work/snapshot.db"
cli "$work/snapshot.db" --operation forward > "$work/plan.json"
sha="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["source_sha256"])' "$work/plan.json")"
cli "$work/snapshot.db" --operation forward --apply --expect-sha256 "$sha" --output /output/forward > "$work/forward.json"
cmp "$work/snapshot.db" "$work/output/forward/backup.db"
cp "$work/output/forward/hypercord.db" "$work/canonical/hypercord.db"
boot "$prefix-canonical" "$work/canonical"
python3 - "$work" <<'PY'
import sqlite3,json,hashlib,sys
from pathlib import Path
p=Path(sys.argv[1])
r=json.loads((p/'forward.json').read_text())
assert r==json.loads((p/'output/forward/result.json').read_text())
assert hashlib.sha256((p/'output/forward/hypercord.db').read_bytes()).hexdigest()==r['staged_sha256']
assert hashlib.sha256((p/'snapshot.db').read_bytes()).hexdigest()==r['source_sha256']
with sqlite3.connect(p/'canonical/hypercord.db') as db:
    db.execute('pragma foreign_keys=on')
    row=db.execute("select module_id,enabled,settings_json from modules where module_id in ('builtin.tamagotchi','builtin.server-monitor')").fetchall()
    assert len(row)==1 and row[0][:2]==('builtin.server-monitor',0)
    settings=json.loads(row[0][2]); assert settings['historical']==9007199254740993
    settings['poll_interval_sec']=29
    db.execute("update modules set enabled=1,settings_json=? where module_id='builtin.server-monitor'",(json.dumps(settings),))
    db.commit()
    db.execute("vacuum into ?", (str(p/'latest.db'),))
PY
chmod 600 "$work/latest.db"
cli "$work/latest.db" --operation reverse > "$work/reverse-plan.json"
rev="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["source_sha256"])' "$work/reverse-plan.json")"
cli "$work/latest.db" --operation reverse --apply --expect-sha256 "$rev" --output /output/reverse > "$work/reverse.json"
cmp "$work/latest.db" "$work/output/reverse/backup.db"
cp "$work/output/reverse/hypercord.db" "$work/reversed/hypercord.db"
boot "$prefix-reversed" "$work/reversed"
python3 - "$work" <<'PY'
import sqlite3,json,hashlib,sys
from pathlib import Path
p=Path(sys.argv[1])
r=json.loads((p/'reverse.json').read_text())
assert r==json.loads((p/'output/reverse/result.json').read_text())
assert hashlib.sha256((p/'output/reverse/hypercord.db').read_bytes()).hexdigest()==r['staged_sha256']
assert hashlib.sha256((p/'latest.db').read_bytes()).hexdigest()==r['source_sha256']
for name,identity,enabled,interval in [('canonical','builtin.server-monitor',1,29),('reversed','builtin.tamagotchi',1,29)]:
    with sqlite3.connect(p/name/'hypercord.db') as db:
        assert db.execute('pragma integrity_check').fetchone()==('ok',)
        assert not db.execute('pragma foreign_key_check').fetchall()
        row=db.execute("select module_id,enabled,settings_json from modules where module_id in ('builtin.tamagotchi','builtin.server-monitor')").fetchall()
        assert len(row)==1 and row[0][:2]==(identity,enabled)
        settings=json.loads(row[0][2]); assert settings['poll_interval_sec']==interval and settings['historical']==9007199254740993
        assert db.execute("select module_id,value_json from module_kv where key='fixture'").fetchall()==[(identity,'{}')]
        assert db.execute("select module_id,value from module_secrets where key='fixture'").fetchall()==[(identity,'synthetic-fixture')]
print("Container monitor maintenance: fresh, forward and reverse service startup; immutable snapshots and owned data verified")
PY
