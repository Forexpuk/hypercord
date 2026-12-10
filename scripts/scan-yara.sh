#!/usr/bin/env bash
# Run pinned YARA-X against a directory or file. Requires curl, sha256sum, tar.
set -euo pipefail

usage() {
  echo "Usage: $0 TARGET_PATH [RULES_PATH]" >&2
  exit 2
}
die() {
  echo "[hypercord-yara] ERROR: $*" >&2
  exit 1
}
[[ $# -ge 1 && $# -le 2 ]] || usage
target=$1
rules=${2:-security/yara}
[[ -e "$target" ]] || die "Target does not exist: $target"
[[ -d "$rules" || -f "$rules" ]] || die "Rules path does not exist: $rules"

version=1.25.0
archive_sha256=d41f47bf8f22fd68c70ca4d72c1d26276a81b247b23afb48acc19944ac2a3cd8
archive="yara-x-v${version}-x86_64-unknown-linux-gnu.tar.gz"
base_url="https://github.com/VirusTotal/yara-x/releases/download/v${version}"
tmp=$(mktemp -d)
cleanup() { rm -rf -- "$tmp"; }
trap cleanup EXIT

curl --proto '=https' --tlsv1.2 -fsSL --retry 2 "${base_url}/${archive}" -o "$tmp/$archive"
printf '%s  %s\n' "$archive_sha256" "$tmp/$archive" | sha256sum --check --status \
  || die "YARA-X release archive SHA-256 verification failed."
tar -xzf "$tmp/$archive" -C "$tmp"
[[ -x "$tmp/yr" ]] || die "YARA-X CLI was not found in the verified release archive."

# Verify the scanner and rule compilation on a synthetic test string. The
# fixture exists only in a private temporary directory and is never uploaded.
printf '%s' 'WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo=' | base64 --decode > "$tmp/eicar.com"
self_test=$("$tmp/yr" scan "$rules" "$tmp/eicar.com")
grep -q '^EICAR_Test_Signature ' <<<"$self_test" \
  || die "YARA self-test failed: the EICAR test rule did not match."

scan_args=(scan --timeout 180)
if [[ -d "$target" ]]; then
  scan_args+=(--recursive)
  for exclude in .git security/yara web/node_modules android/.gradle linux/target; do
    [[ -e "$target/$exclude" ]] && scan_args+=(--exclude "$target/$exclude")
  done
fi
scan_output=$("$tmp/yr" "${scan_args[@]}" "$rules" "$target")
if [[ -n "$scan_output" ]]; then
  printf '%s\n' "$scan_output" >&2
  die "YARA detected one or more matching files. Triage the rule and file before release."
fi
printf '[hypercord-yara] PASS: YARA-X %s scanned %s with %s (EICAR self-test passed).\n' "$version" "$target" "$rules"
