#!/usr/bin/env bash
set -euo pipefail

package="app.airhand.android"
activity="$package/.ui.MainActivity"
apk="$GITHUB_WORKSPACE/dist/Yunshu_${VERSION}_android.apk"
build_tools="$ANDROID_HOME/build-tools/35.0.0"

adb wait-for-device
for _ in {1..60}; do
  if [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == "1" ]]; then
    break
  fi
  sleep 2
done
[[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == "1" ]]

if [[ "${ANDROID_UPGRADE_SMOKE:-false}" == "true" ]]; then
  previous_apk="$RUNNER_TEMP/Yunshu_0.9.7_android.apk"
  "$build_tools/apksigner" verify --print-certs "$apk" > "$RUNNER_TEMP/current-apk-signature.txt"
  curl --fail --retry 3 --silent --show-error --location \
    "https://github.com/ULing19/Yunshu/releases/download/v0.9.7/Airhand_0.9.7_android.apk" \
    --output "$previous_apk"
  "$build_tools/apksigner" verify --print-certs "$previous_apk" > "$RUNNER_TEMP/previous-apk-signature.txt"
  previous_signer=$(awk -F': ' '/Signer #1 certificate SHA-256 digest:/{print $2}' "$RUNNER_TEMP/previous-apk-signature.txt")
  current_signer=$(awk -F': ' '/Signer #1 certificate SHA-256 digest:/{print $2}' "$RUNNER_TEMP/current-apk-signature.txt")
  test -n "$previous_signer" && test "$previous_signer" = "$current_signer"

  device_abis=",$(adb shell getprop ro.product.cpu.abilist | tr -d '\r'),"
  if [[ "$device_abis" == *,arm64-v8a,* || "$device_abis" == *,armeabi-v7a,* ]]; then
    adb install "$previous_apk"
    adb shell dumpsys package "$package" | grep -F 'versionName=0.9.7'
    adb logcat -b crash -c
    adb shell am start -W -n "$activity" > /dev/null || true
    sleep 5
    adb logcat -b crash -d > "$RUNNER_TEMP/previous-launch-crash.txt"
    if grep -Fq 'Only VectorDrawables and rasterized asset types are supported' "$RUNNER_TEMP/previous-launch-crash.txt" &&
       grep -Fq "Process: $package," "$RUNNER_TEMP/previous-launch-crash.txt"; then
      echo 'Reproduced the v0.9.7 Compose adaptive icon crash on Android 11.'
    fi
    adb install -r "$apk"
    echo 'Installed the fix over the signed v0.9.7 application.'
  else
    echo 'The test device lacks ARM translation for v0.9.7. Verified both signing certificates; checking a fresh install.'
    adb install "$apk"
  fi
else
  adb install "$apk"
fi

adb shell dumpsys package "$package" | grep -F "versionName=$VERSION"
adb logcat -b crash -c
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell am force-stop "$package"
adb shell am start -W -n "$activity" | grep -Fx 'Status: ok'
sleep 8

if ! adb shell pidof "$package" | tr -d '\r' | grep -q '[0-9]'; then
  echo '::error::The Yunshu process exited shortly after its Android 11 cold launch'
  exit 1
fi
if ! adb shell dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity' | grep -F "$activity" > /dev/null; then
  echo '::error::The Yunshu main activity is not resumed after the cold launch'
  exit 1
fi

adb shell uiautomator dump /sdcard/yunshu-window.xml > /dev/null
adb pull /sdcard/yunshu-window.xml "$RUNNER_TEMP/yunshu-window.xml" > /dev/null
python3 - "$RUNNER_TEMP/yunshu-window.xml" <<'PY'
import sys
import xml.etree.ElementTree as ET

root = ET.parse(sys.argv[1]).getroot()
nodes = [node for node in root.iter("node") if node.attrib.get("package") == "app.airhand.android"]
visible_text = [node.attrib.get("text", "").strip() for node in nodes]
visible_text = [value for value in visible_text if value]
if len(nodes) < 3 or not visible_text:
    raise SystemExit("Yunshu did not render the Android main screen")
print(f"Android cold launch rendered {len(nodes)} Yunshu UI elements")
PY

adb logcat -d -b crash > "$RUNNER_TEMP/current-launch-crash.txt"
if grep -Fq "Process: $package," "$RUNNER_TEMP/current-launch-crash.txt" || grep -Fq ">>> $package <<<" "$RUNNER_TEMP/current-launch-crash.txt"; then
  echo '::error::A fatal Android runtime crash was recorded during the cold launch'
  exit 1
fi
