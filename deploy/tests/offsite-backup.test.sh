#!/usr/bin/env bash
# Real restic encryption/restore test; no credentials or production data.
set -euo pipefail
umask 077
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
qa=$(mktemp -d)
trap 'rm -rf -- "$qa"' EXIT
app="$qa/app"
archive=hypercord-data-20261209T000000Z.tar.gz
mkdir -p "$app/backups" "$app/deploy" "$qa/source" "$qa/restore"
printf '%s\n' "$qa/repository" > "$qa/repo-file"
printf '%s\n' 'synthetic-qa-password-not-for-production' > "$qa/password"
restic_args=(--no-cache --repository-file "$qa/repo-file" --password-file "$qa/password")
restic "${restic_args[@]}" init
python3 - "$qa/source" <<'PY'
import pathlib, sqlite3, sys
root = pathlib.Path(sys.argv[1])
with sqlite3.connect(root / 'hypercord.db') as db:
    db.execute('create table qa (id integer primary key, value text)')
    db.execute('insert into qa values (1, ?)', ('synthetic record',))
(root / 'attachment.bin').write_bytes(bytes(range(256)) * 16)
PY
tar -czf "$app/backups/$archive" -C "$qa/source" .
backup=(bash "$repo/deploy/offsite-backup.sh" "$app" "$archive" "$qa/repo-file" "$qa/password")
"${backup[@]}"
snapshot=$(restic "${restic_args[@]}" snapshots --json --tag hypercord-data | jq -er 'if length == 1 then .[0].id else error("expected one snapshot") end')
restic "${restic_args[@]}" check --read-data
restic "${restic_args[@]}" dump "$snapshot" "/$archive" > "$qa/restored.tar.gz"
cmp "$app/backups/$archive" "$qa/restored.tar.gz"
tar -xzf "$qa/restored.tar.gz" -C "$qa/restore"
python3 - "$qa/source" "$qa/restore" <<'PY'
import pathlib, sqlite3, sys
original, restored = map(pathlib.Path, sys.argv[1:])
assert (original / 'attachment.bin').read_bytes() == (restored / 'attachment.bin').read_bytes()
with sqlite3.connect(restored / 'hypercord.db') as db:
    assert db.execute('pragma integrity_check').fetchall() == [('ok',)]
    assert db.execute('select * from qa').fetchall() == [(1, 'synthetic record')]
PY
expect_failure() {
  local label=$1; shift
  if "$@" > "$qa/failure.log" 2>&1; then
    printf '%s unexpectedly succeeded\n' "$label" >&2
    exit 1
  fi
  printf '%s: expected failure\n' "$label"
}
printf '%s\n' "$qa/nonexistent-repository" > "$qa/unavailable-repo-file"
expect_failure 'unavailable repository' bash "$repo/deploy/offsite-backup.sh" "$app" "$archive" "$qa/unavailable-repo-file" "$qa/password"
test ! -e "$qa/nonexistent-repository"
cmp "$app/backups/$archive" "$qa/restored.tar.gz"
printf '%s\n' 'wrong-synthetic-password' > "$qa/wrong-password"
expect_failure 'wrong password' restic --no-cache --repository-file "$qa/repo-file" --password-file "$qa/wrong-password" dump "$snapshot" "/$archive"
chmod 0644 "$app/backups/$archive"
expect_failure 'over-permissive archive' "${backup[@]}"
chmod 0600 "$app/backups/$archive"
exec 8>>"$app/deploy/.deploy.lock"
flock -x 8
expect_failure 'concurrent deployment' "${backup[@]}"
flock -u 8
exec 8>&-
mv "$app/backups/$archive" "$qa/original.tar.gz"
ln -s "$qa/original.tar.gz" "$app/backups/$archive"
expect_failure 'symlink archive' "${backup[@]}"
rm "$app/backups/$archive"
printf 'invalid gzip fixture' > "$app/backups/$archive"
expect_failure 'corrupt archive' "${backup[@]}"
restic "${restic_args[@]}" snapshots --json --tag hypercord-data | jq -e 'length == 1' >/dev/null
# The current production rollout uses random archive names and records SHA-256.
new_archive=data-abcd1234.tar.gz
cp -- "$qa/restored.tar.gz" "$app/backups/$new_archive"
new_sha=$(sha256sum "$app/backups/$new_archive" | cut -d ' ' -f1)
new_backup=(bash "$repo/deploy/offsite-backup.sh" "$app" "$new_archive" "$qa/repo-file" "$qa/password")
expect_failure 'new archive missing recorded SHA-256' "${new_backup[@]}"
expect_failure 'new archive incorrect recorded SHA-256' "${new_backup[@]}" "$(printf '%064d' 0)"
restic "${restic_args[@]}" snapshots --json --tag hypercord-data | jq -e 'length == 1' >/dev/null
"${new_backup[@]}" "$new_sha"
new_snapshot=$(restic "${restic_args[@]}" snapshots --json --tag hypercord-data |
  jq -er --arg path "/$new_archive" '[.[] | select(.paths == [$path])] | if length == 1 then .[0].id else error("expected exact snapshot") end')
restic "${restic_args[@]}" dump "$new_snapshot" "/$new_archive" > "$qa/restored-new.tar.gz"
cmp "$app/backups/$new_archive" "$qa/restored-new.tar.gz"
restic "${restic_args[@]}" check --read-data
[[ -z $(find "$app/backups" -maxdepth 1 -name '.offsite.*' -print -quit) ]]
printf 'Encrypted backup, full repository check, byte-identical archive restore, SQLite integrity and attachment recovery: PASS\n'
