#!/usr/bin/env bash
set -euo pipefail
package=com.bs8763.bossalarm
permission=android.permission.POST_NOTIFICATIONS
runner="$package.test/$package.AlarmUpdateTest"

check() {
  adb shell am instrument -w -e mode "$1" "$runner" | tee "$RUNNER_TEMP/alarm-update-test.txt"
  grep -Fx "PASS $1" "$RUNNER_TEMP/alarm-update-test.txt"
}

adb install "$RUNNER_TEMP/previous-apk/app-release.apk"
adb install app/build/outputs/apk/androidTest/release/app-release-androidTest.apk
adb shell cmd connectivity airplane-mode enable
adb shell svc wifi disable
adb shell svc data disable
adb shell pm grant "$package" "$permission"
check seed
check server-open-old
adb shell am force-stop "$package"
adb logcat -c
adb install -r app/build/outputs/apk/release/app-release.apk
check server-open
check allowed
adb shell am force-stop "$package"
check allowed
adb reboot
adb wait-for-device
for attempt in $(seq 1 60); do
  if [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; then break; fi
  sleep 2
done
test "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1
adb shell input keyevent 82
check allowed
adb shell pm revoke "$package" "$permission"
check denied
adb shell pm grant "$package" "$permission"
check allowed
check controls
check off
adb shell am force-stop "$package"
adb shell appops set "$package" SCHEDULE_EXACT_ALARM allow
check rearm
adb shell input keyevent 3
adb shell am kill "$package"
sleep 15
check received
if adb logcat -d -b crash | grep -F "Process: $package,"; then exit 1; fi
