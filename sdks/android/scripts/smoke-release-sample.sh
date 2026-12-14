#!/usr/bin/env sh
# R8 release smoke test (plan 15 K11, Batch 2 step 6): installs the minified sample on the
# connected emulator, opens every screen and fails when the app crashes. Run from sdks/android
# after ./gradlew :sample:assembleRelease.
set -eu
APK=sample/build/outputs/apk/release/sample-release.apk
PKG=com.adspherio.sample
adb install -r "$APK" >/dev/null
adb logcat -c
for screen in MainActivity BannerActivity InterstitialDemoActivity NativeActivity VideoActivity; do
  adb shell am start -W -n "$PKG/.$screen" >/dev/null
  sleep 3
  if ! adb shell ps | grep -q "$PKG"; then
    echo "The release sample is not running after opening $screen"
    adb logcat -d -s AndroidRuntime:E | tail -40
    exit 1
  fi
done
if adb logcat -d -s AndroidRuntime:E | grep -q "FATAL EXCEPTION"; then
  adb logcat -d -s AndroidRuntime:E | tail -40
  exit 1
fi
adb shell am force-stop "$PKG"
echo "Release sample smoke test passed"
