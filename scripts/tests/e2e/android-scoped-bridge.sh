#!/usr/bin/env bash
# Real WebView transport test on the explicitly selected/sole attached Android device.
# Only a new offline fixture application is installed; never replace the real app.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
FIXTURE="$ROOT/scripts/tests/e2e/fixtures/android-scoped-bridge"
PACKAGE=com.nexxrt.hypercord.bridgefixture
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
: "${JAVA_HOME:?Set JAVA_HOME to the project JDK}"
export ANDROID_HOME JAVA_HOME
adb get-state | grep -qx device
if adb shell pm path "$PACKAGE" 2>/dev/null | grep -q '^package:'; then echo 'Refusing to overwrite an existing fixture package'; exit 1; fi
LAB=$(mktemp -d "${TMPDIR:-/tmp}/hc-scoped-bridge.XXXXXX")
installed=false
cleanup() {
  rc=$?; trap - EXIT
  if [[ "$installed" == true ]]; then
    adb uninstall "$PACKAGE" >/dev/null || rc=1
    if adb shell pm path "$PACKAGE" 2>/dev/null | grep -q '^package:'; then rc=1; fi
  fi
  rm -rf -- "$LAB"
  exit "$rc"
}
trap cleanup EXIT
mkdir -p "$LAB/web"
git -C "$ROOT" archive HEAD android VERSION | tar -xf - -C "$LAB"
# Exact implementation under test, including uncommitted changes.
rm -rf -- "$LAB/android/app/src"
SRC="$LAB/android/app/src/main"
mkdir -p "$SRC/kotlin/com/nexxrt/hypercord" "$SRC/assets"
for name in AndroidScopedBridge AndroidBridgeProtocol AndroidUrlPolicy AndroidDownloadPolicy; do
  cp "$ROOT/android/app/src/main/kotlin/com/nexxrt/hypercord/$name.kt" "$SRC/kotlin/com/nexxrt/hypercord/"
done
cp "$FIXTURE/BridgeFixtureActivity.kt" "$SRC/kotlin/com/nexxrt/hypercord/"
cp "$FIXTURE/fixture.ts" "$LAB/web/"
cp "$ROOT/web/src/lib/android-bridge.ts" "$LAB/web/"
rm -f -- "$LAB/android/app/google-services.json"
# Retain the existing locked dependencies but disable Google Services in the disposable build.
python3 - "$LAB/android/app/build.gradle.kts" <<'PY'
import sys
from pathlib import Path
p=Path(sys.argv[1]); s=p.read_text(); assert s.count('    id("com.google.gms.google-services")\n')==1; assert s.count('applicationId = "com.nexxrt.hypercord"')==1
p.write_text(s.replace('    id("com.google.gms.google-services")\n','').replace('applicationId = "com.nexxrt.hypercord"','applicationId = "com.nexxrt.hypercord.bridgefixture"'))
PY
cat > "$SRC/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.INTERNET" tools:node="remove" />
  <application android:allowBackup="false" android:label="HyperCord bridge fixture" android:usesCleartextTraffic="false" android:theme="@android:style/Theme.Material.Light.NoActionBar">
    <provider android:name="com.google.firebase.provider.FirebaseInitProvider" tools:node="remove" />
    <activity android:name="com.nexxrt.hypercord.BridgeFixtureActivity" android:exported="true" android:showWhenLocked="true" android:turnScreenOn="true" />
  </application>
</manifest>
XML
cat > "$LAB/web/vite.config.mjs" <<'JS'
import { fileURLToPath } from 'node:url';
export default { build: { minify:false, lib:{entry:fileURLToPath(new URL('./fixture.ts',import.meta.url)),name:'Fixture',formats:['iife'],fileName:()=> 'fixture.js'} } };
JS
"$ROOT/web/node_modules/.bin/vite" build "$LAB/web" --config "$LAB/web/vite.config.mjs"
cp "$LAB/web/dist/fixture.js" "$SRC/assets/fixture.js"
(cd "$LAB/android" && ./gradlew --offline --dependency-verification=strict :app:assembleDebug --no-daemon)
APK="$LAB/android/app/build/outputs/apk/debug/app-debug.apk"
AAPT=$(find "$ANDROID_HOME/build-tools" -name aapt -type f | sort -V | tail -1)
badging=$("$AAPT" dump badging "$APK")
grep -q "^package: name='$PACKAGE' " <<< "$badging"
permissions=$("$AAPT" dump permissions "$APK")
if grep -q "android.permission.INTERNET" <<< "$permissions"; then echo 'Fixture unexpectedly has network permission'; exit 1; fi
# No overwrite flag, no production application state access.
adb install "$APK"
installed=true
start_log=$(adb shell 'date "+%m-%d %H:%M:%S.000"' | tr -d '\r')
run_id=$(python3 -c 'import uuid; print(uuid.uuid4())')
adb shell am start -W -n "$PACKAGE/com.nexxrt.hypercord.BridgeFixtureActivity" --es fixture_id "$run_id"
for i in $(seq 1 40); do
  result=$(adb logcat -d -T "$start_log" -s HCBridgeFixture:I '*:S' | grep -F "HCBridgeFixture: run=$run_id " | grep -E ' (PASS|FAIL):' | tail -1 || true)
  if [[ "$result" == *'PASS:'* ]]; then echo "$result"; exit 0; fi
  if [[ "$result" == *'FAIL:'* ]]; then echo "$result"; exit 1; fi
  sleep 1
done
echo 'Fixture did not report a result'; exit 1
