---
name: skydive-phone-fuzz-qa
description: Exploratory fuzz QA of an iOS or Android app in the iOS Simulator or Android Emulator, with Skydive doing the tapping and you collecting crashes, logs and screenshots, fixing bugs and re-testing. Use when the user asks to QA, fuzz, monkey-test or break a mobile app on their Mac.
---

# Phone fuzz QA in tandem

You write the attacks and read the evidence. Skydive plays the very impatient user.

## 0. Setup (your tools)

- iOS: pick a simulator that exists (`xcrun simctl list devices available`), boot it, then build and
  install (`xcodebuild … -destination 'platform=iOS Simulator,id=<UDID>'`,
  then `xcrun simctl install booted <App.app>` and `xcrun simctl launch booted <bundle id>`).
  Open the window and take the target from `skydive_apps`: Xcode 27 shows simulators in **Device Hub**
  (`com.apple.dt.Devices`, `open /Applications/Xcode.app/Contents/Applications/DeviceHub.app`), older
  Xcode in **Simulator** (`com.apple.iphonesimulator`, `open -a Simulator`).
- Android: `emulator -avd <name> &`, `adb install -r app.apk`, `adb shell monkey -p <pkg> 1` to launch.
  Target for Skydive: the emulator window's app name from `skydive_apps` (often `qemu-system-aarch64`
  or `Android Emulator`).
- Use an English simulator keyboard for English input. With a Korean keyboard Skydive can get lost in keyboard menus. For a
  new simulator, before its first real use:
  `xcrun simctl spawn <UDID> defaults write -g AppleKeyboards -array "en_US@sw=QWERTY;hw=Automatic"`, then restart it.
- In Device Hub, select the simulator in the sidebar first. Its window must show that device, or the task asks for approval.
- Start log capture before testing:
  - iOS: `xcrun simctl spawn booted log stream --level error --predicate 'process == "<App>"' > qa/ios.log &`
  - Android: `adb logcat -c && adb logcat '*:E' > qa/android.log &`
- Make a `qa/` folder for the report and screenshots.

## 1. Baseline fuzz (no Skydive needed)

Android: `adb shell monkey -p <pkg> --throttle 50 -v 2000 > qa/monkey.txt` and grep for `CRASH`/`ANR`.
This is cheap and finds the obvious crashes. Skydive is for what random taps cannot do: reading
the screen and attacking it on purpose.

## 2. Plan targeted attacks

Read the app's screens from the code. For each screen, write 5–10 attacks, for example:
- Inputs: empty, 1 char, 300+ chars, emoji and ZWJ sequences (👩‍👩‍👧‍👦), RTL text (مرحبا), SQL/HTML (`'; DROP TABLE`, `<b>`), leading spaces, only whitespace, pasted 5,000 chars.
- Gestures: double and triple taps on submit, tap during loading, swipe back mid-request, pull to refresh twice.
- State: rotate, background and reopen, toggle airplane mode (Simulator: Features menu; Emulator: extended controls), dark mode, largest Dynamic Type.
- Flow: back button at every step, kill and relaunch mid-flow, deep link into the middle.

## 3. Run each attack through Skydive

One attack per `skydive_run`, `screenshot: true`, `timeout_seconds` around 120 (a slow connection can
triple the time), and an
`expected_text` when the correct behaviour shows text (a validation message, a success toast).

Example:
```
skydive_run {
  "app": "com.apple.dt.Devices",
  "task": "In the Simulator, on the Sign up screen, paste a 300-character name with emoji into Name, tap Create account twice quickly, then stop.",
  "expected_text": "Name is too long",
  "screenshot": true,
  "timeout_seconds": 120
}
```

After every job:
0. `verified: false` can be the bug itself: a crashed app shows no message. Look before you retry.
1. Check the logs you are capturing for crashes, exceptions, ANRs, red-box errors.
2. Check the app is still alive (`xcrun simctl spawn booted launchctl list | grep <bundle>` / `adb shell pidof <pkg>`).
3. Save the screenshot under `qa/` with the attack name.
4. Record: attack, expected, observed, verified flag, log excerpt.

## 4. Fix and re-test (tandem)

For each failure: find the cause in code, fix it, rebuild, reinstall, and re-run **the same
attack** through Skydive. Mark it fixed only when the re-run passes.

## 5. Report

Write `qa/REPORT.md`: table of attacks with pass/fail, crashes with stack traces, screenshots,
fixes made (with commits), and what was not tested. Tell the user how many Skydive jobs ran.
