#!/usr/bin/env bash
# Copy one existing, offline deployment archive into a restic repository.
# Intentionally separate from the deployment forced command and live database.
set -euo pipefail
umask 077
fail() { printf '[hypercord-offsite] %s\n' "$*" >&2; exit 1; }
[[ $# == 4 ]] || fail 'Usage: offsite-backup.sh APP_DIR ARCHIVE_NAME REPOSITORY_FILE PASSWORD_FILE'
app=$1
archive=$2
repository_file=$3
password_file=$4
[[ "$app" == /* && -d "$app" ]] || fail 'APP_DIR must be an existing absolute directory.'
[[ "$archive" =~ ^hypercord-data-[0-9]{8}T[0-9]{6}Z\.tar\.gz$ ]] || fail 'Invalid deployment archive name.'
private_file() {
  local path=$1 owner mode
  [[ -f "$path" && ! -L "$path" && -r "$path" ]] || fail 'Expected a readable regular file, not a symlink.'
  owner=$(stat -c %u -- "$path")
  mode=$(stat -c %a -- "$path")
  [[ "$owner" == "$EUID" && "$mode" == 600 ]] || fail 'Expected an owner-only file (mode 0600, owned by the invoking user).'
}
private_dir() {
  local path=$1 owner mode
  [[ -d "$path" && ! -L "$path" ]] || fail 'Expected a real directory, not a symlink.'
  owner=$(stat -c %u -- "$path")
  mode=$(stat -c %a -- "$path")
  [[ "$owner" == "$EUID" && "$mode" == 700 ]] || fail 'Expected a private directory (mode 0700, owned by the invoking user).'
}
command -v restic >/dev/null || fail 'restic is required.'
command -v flock >/dev/null || fail 'flock is required.'
for f in "$repository_file" "$password_file"; do
  [[ "$f" == /* ]] || fail 'Repository and password file paths must be absolute.'
  private_file "$f"
  [[ -s "$f" ]] || fail 'Repository and password files must not be empty.'
done
backups="$app/backups"
private_dir "$backups"
[[ -d "$app/deploy" && ! -L "$app/deploy" ]] || fail 'Expected the deployment directory.'
lock="$app/deploy/.deploy.lock"
[[ ! -L "$lock" ]] || fail 'Deployment lock must not be a symlink.'
exec 9>>"$lock"
flock -sn 9 || fail 'Deployment in progress; retry after it completes.'
source_archive="$backups/$archive"
private_file "$source_archive"
[[ -s "$source_archive" ]] || fail 'Archive is empty.'
stage=$(mktemp -d "$backups/.offsite.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# A private stable copy prevents deployment retention from removing the file
# during an upload. Reflink is used when supported; otherwise allow disk space
# for one additional archive. Release the deployment lock before network I/O.
cp --reflink=auto -- "$source_archive" "$stage/$archive"
flock -u 9
exec 9>&-
tar -tzf "$stage/$archive" >/dev/null || fail 'Archive validation failed.'
restic --no-cache --repository-file "$repository_file" --password-file "$password_file" \
  backup --tag hypercord-data --stdin --stdin-filename "$archive" < "$stage/$archive"
printf '[hypercord-offsite] Restic completed successfully; verify snapshot and perform recovery drills separately.\n'
