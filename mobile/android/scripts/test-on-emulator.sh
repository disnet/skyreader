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

"$ANDROID_HOME/emulator/emulator" -avd reader -no-window -no-audio -no-boot-anim \
  -no-snapshot -gpu swiftshader_indirect >emulator.log 2>&1 &
emulator=$!
trap 'kill $emulator 2>/dev/null || true; tail -30 emulator.log' EXIT

adb="$ANDROID_HOME/platform-tools/adb"
timeout 300 "$adb" wait-for-device
timeout 300 bash -c "until [ \"\$('$adb' shell getprop sys.boot_completed | tr -d '\r')\" = 1 ]; do sleep 2; done"
# Back is a swipe from the edge, as on a phone, rather than three buttons.
"$adb" shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural
"$adb" shell settings put secure show_ime_with_hard_keyboard 0

"$adb" install -r app/build/outputs/apk/debug/app-debug.apk
"$adb" install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
# As it goes, for an emulator that dies takes its log with it.
"$adb" logcat >logcat.log 2>/dev/null &
status=0
"$adb" shell am instrument -w app.skyreader.readertest.test/androidx.test.runner.AndroidJUnitRunner \
  | tee instrument.log || status=1
grep -q '^OK (' instrument.log || status=1
"$adb" pull /sdcard/Android/data/app.skyreader.readertest/files/screenshots screenshots || true
if [ $status != 0 ]; then grep -E 'readertest|chromium|AndroidRuntime|lowmemory|libc ' logcat.log | tail -100; fi
exit $status
