#!/usr/bin/env bash
# Starts an emulator on a CI runner and runs the instrumented tests on it.
set -euo pipefail
cd "$(dirname "$0")/.."

image='system-images;android-35;google_apis;x86_64'
# Where both the tool that makes a device and the emulator look for it.
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
sdk="$ANDROID_HOME/cmdline-tools/latest/bin"

# The runner has KVM, but not for us until we say so.
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' \
  | sudo tee /etc/udev/rules.d/99-kvm4all.rules >/dev/null
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm

yes | "$sdk/sdkmanager" --install "$image" emulator platform-tools >/dev/null || true
echo no | "$sdk/avdmanager" create avd --force --name reader --package "$image" --device pixel_7

# Not swiftshader_indirect: that renderer crashes the emulator partway through the tests
# (https://github.com/expo/eas-cli/issues/4928).
"$ANDROID_HOME/emulator/emulator" -avd reader -no-window -no-audio -no-boot-anim \
  -no-snapshot -cores 4 -memory 4096 -gpu swangle_indirect >emulator.log 2>&1 &
emulator=$!
trap 'kill $emulator 2>/dev/null || true; tail -30 emulator.log' EXIT

adb="$ANDROID_HOME/platform-tools/adb"
timeout 300 "$adb" wait-for-device
timeout 300 bash -c "until [ \"\$('$adb' shell getprop sys.boot_completed | tr -d '\r')\" = 1 ]; do sleep 2; done"
# Back is a swipe from the edge, as on a phone, rather than three buttons.
"$adb" shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural
"$adb" shell settings put secure show_ime_with_hard_keyboard 0
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  "$adb" shell settings put global $scale 0
done
# A phone that has just started for the first time is busy for minutes, and swipes and menus come
# late. So without the apps that do the most, and once the rest has settled.
for app in googlequicksearchbox apps.messaging gm youtube apps.docs; do
  "$adb" shell pm disable-user --user 0 "com.google.android.$app" >/dev/null 2>&1 || true
done
for _ in $(seq 30); do
  load="$("$adb" shell cat /proc/loadavg | cut -d. -f1)"
  if [ "${load:-9}" -lt 2 ]; then break; fi
  sleep 5
done
echo "Load before the tests: $("$adb" shell cat /proc/loadavg)"

"$adb" install -r app/build/outputs/apk/debug/app-debug.apk
"$adb" install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
# As it goes, for an emulator that dies takes its log with it.
"$adb" logcat >logcat.log 2>/dev/null &
status=0
"$adb" shell am instrument -w app.skyreader.readertest.test/androidx.test.runner.AndroidJUnitRunner \
  | tee instrument.log || status=1
grep -q '^OK (' instrument.log || status=1
"$adb" pull /sdcard/Android/data/app.skyreader.readertest/files/screenshots screenshots || true
grep ' ReaderTest: ' logcat.log || true
if [ $status != 0 ]; then
  grep -iE 'readertest|chromium|AndroidRuntime|lowmemory|textclassif' logcat.log \
    | grep -vE 'AppsFilter|StrictMode|libc ' | tail -200 || true
fi
exit $status
