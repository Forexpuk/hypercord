#!/usr/bin/env bash
# Build the existing web client-flow fixture first (npm run test:e2e:client-flows).
# Requires Android SDK build-tools 36.0.0, platform 35, JDK, and one selected
# Android 12+ device. Temporarily installs an isolated, permission-free APK.
# The synthetic fixture may wake the display; it never dismisses keyguard.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
web=$(cd -- "$here/../../.." && pwd)
dist="$web/.e2e-client-flows"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Android/Sdk"}}
tools="$sdk/build-tools/36.0.0"
platform="$sdk/platforms/android-35/android.jar"
package=com.nexxrt.hypercord.rc9fixture
[[ -f "$dist/index.html" ]] && cmp -s "$dist/signed-widget-test-theme.css" "$web/src/styles/hypercord-template.css" || {
    echo "Missing or stale client-flow fixture; rebuild first" >&2; exit 1;
}
# Resolve the chosen ADB device once, including explicit ANDROID_SERIAL.
# All later operations, including cleanup, must target this same serial.
serial=$(adb get-serialno)
[[ -n "$serial" && "$serial" != unknown ]]
device=(adb -s "$serial")
[[ "$("${device[@]}" get-state)" == device ]]
# Never replace or delete a pre-existing package, including a previous fixture.
packages=$("${device[@]}" shell pm list packages "$package" | tr -d '\r')
if grep -Fxq "package:$package" <<<"$packages"; then
    echo "Fixture package already installed; refusing to replace it" >&2
    exit 1
fi
tmp=$(mktemp -d)
installed=0
cleanup() {
    if (( installed )); then
        if ! "${device[@]}" uninstall "$package" >/dev/null ||
            ! remaining=$("${device[@]}" shell pm list packages "$package" | tr -d '\r') ||
            grep -Fxq "package:$package" <<<"$remaining"; then
            echo "Could not verify removal of temporary fixture package $package" >&2
            exit 1
        fi
        echo "Temporary fixture package removed"
    fi
    rm -rf -- "$tmp"
}
trap cleanup EXIT
mkdir -p "$tmp/assets/fixture" "$tmp/classes" "$tmp/dex"
cp -a "$dist/." "$tmp/assets/fixture/"
cp "$here/run.js" "$tmp/assets/"
javac --release 8 -classpath "$platform" -d "$tmp/classes" "$here/FixtureActivity.java"
jar cf "$tmp/classes.jar" -C "$tmp/classes" .
"$tools/d8" --min-api 31 --lib "$platform" --output "$tmp/dex" "$tmp/classes.jar"
"$tools/aapt2" link -I "$platform" --manifest "$here/AndroidManifest.xml" -A "$tmp/assets" -o "$tmp/unsigned.apk"
(cd "$tmp/dex" && zip -q "$tmp/unsigned.apk" classes.dex)
"$tools/zipalign" -f 4 "$tmp/unsigned.apk" "$tmp/aligned.apk"
export RC9_FIXTURE_KEY_PASSWORD=$(python3 -c 'import secrets; print(secrets.token_hex(24))')
keytool -genkeypair -alias fixture -keyalg RSA -keysize 2048 -validity 1 \
    -dname CN=RC9-Test -keystore "$tmp/fixture.p12" -storepass:env RC9_FIXTURE_KEY_PASSWORD \
    -keypass:env RC9_FIXTURE_KEY_PASSWORD >/dev/null 2>&1
"$tools/apksigner" sign --ks "$tmp/fixture.p12" --ks-pass env:RC9_FIXTURE_KEY_PASSWORD \
    --out "$tmp/fixture.apk" "$tmp/aligned.apk"
unset RC9_FIXTURE_KEY_PASSWORD
"$tools/apksigner" verify "$tmp/fixture.apk"
run=$(python3 -c 'import uuid; print(uuid.uuid4().hex)')
"${device[@]}" install "$tmp/fixture.apk"
installed=1
"${device[@]}" shell am start -W -n "$package/.FixtureActivity" --es run "$run"
deadline=$((SECONDS+75))
while (( SECONDS < deadline )); do
    logs=$("${device[@]}" logcat -d -s HCRC9Fixture:I '*:S')
    result=$(grep -F "run=$run " <<<"$logs" | tail -1 || true)
    if [[ -n "$result" ]]; then
        python3 - "$result" <<'PY'
import json
import sys
line = sys.argv[1]
if " RESULT " not in line:
    raise SystemExit(line)
data = json.loads(line.split(" RESULT ", 1)[1])
print(json.dumps(data, ensure_ascii=False))
if (data["errors"] or len(data["checks"]) != 19 or len(set(data["checks"])) != 19
        or not data["secureContext"]):
    raise SystemExit("Android WebView RC9 regression")
print("Android WebView RC9: 19/19 PASS")
PY
        exit
    fi
    sleep 1
done
echo "No completed Android fixture result" >&2
exit 1
