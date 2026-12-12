#!/usr/bin/env bash
# Run only on a fresh, trusted signing runner, with a staged APK as data.
set -euo pipefail
[[ $# == 2 && -f "$1" && ! -L "$1" && ! -e "$2" && ! -L "$2" ]]
for name in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
  [[ -n "${!name:-}" ]] || { echo '::error::Missing required Android signing configuration.'; exit 1; }
done
sdk_tools="${ANDROID_HOME:?}/build-tools/36.0.0"
[[ -x "$sdk_tools/apksigner" && -x "$sdk_tools/zipalign" ]]
"$sdk_tools/zipalign" -c 4 "$1"
# Do not re-sign an already signed APK as if it were unsigned.
if "$sdk_tools/apksigner" verify "$1" >/dev/null 2>&1; then
  echo '::error::Unexpected signed input APK.'; exit 1
fi
umask 077
work="$(mktemp -d "${RUNNER_TEMP:?}/hc-android-sign.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$work/release.jks"
"$sdk_tools/apksigner" sign --ks "$work/release.jks" --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEY_PASSWORD \
  --out "$work/signed.apk" "$1"
"$sdk_tools/apksigner" verify --verbose --print-certs "$work/signed.apk"
"$sdk_tools/zipalign" -c 4 "$work/signed.apk"
# Never publish a partial or unverified file.
cp -- "$work/signed.apk" "$2"
