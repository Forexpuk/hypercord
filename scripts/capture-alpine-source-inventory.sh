#!/usr/bin/env bash
# Read installed APK metadata from an existing image without starting it.
set -euo pipefail
if [[ $# != 4 ]]; then
  echo "usage: $0 IMAGE ARCH REPORT OUTPUT_DIR" >&2
  exit 2
fi
image="$1"
arch="$2"
report="$3"
out="$4"
case "$arch" in amd64|arm64) ;; *) echo "Unsupported architecture" >&2; exit 2;; esac
mkdir -p "$out"
container="$(docker create --platform "linux/$arch" "$image")"
trap 'docker rm "$container" >/dev/null' EXIT
image_id="$(docker inspect --format '{{.Image}}' "$container")"
docker cp "$container:/lib/apk/db/installed" "$out/installed.txt"
python3 scripts/alpine_source_inventory.py \
  --report "$report" --database "$out/installed.txt" \
  --architecture "$arch" --image-id "$image_id" \
  --out "$out/source-map.json"
