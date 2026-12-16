// SkydiveAX: the native helper behind skydive-tandem.
//
// It talks to the official Skydive app through the macOS Accessibility API. One command per
// run: JSON in on stdin, JSON out on stdout. It never reads the screen contents, never uses the
// clipboard, never sends keystrokes or clicks, and refuses to write into anything that is not
// signed by OpenAI. Skydive ignores Return keys sent by programs, so a task starts in one of two
// ways: `draft` writes it and a person presses Return, or `speak` says it out loud to Skydive's
// own voice mode and mutes the microphone right after.
//
// Commands: status, apps, target, draft, clear, speak, stop, hide
//
// Derived from src/SkyAX.swift in 1510207073/skydive-bridge (MIT License, Copyright (c) 2026
// 1510207073 and Skydive Bridge contributors), with lessons from gulbaki/skydive-mcp
// (MIT License, Copyright (c) 2026 gulbaki). See NOTICE.

import AppKit
import ApplicationServices
import AudioToolbox
import CoreAudio
import Security

typealias Record = [String: Any]

func finish(_ data: Record) -> Never {
  FileHandle.standardOutput.write(
    try! JSONSerialization.data(withJSONObject: data, options: [.sortedKeys]))
  exit(0)
}

func fail(_ code: String) -> Never { finish(["error": code]) }

let command = CommandLine.arguments.dropFirst().first ?? "status"
let input =
  (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()))
  as? Record ?? [:]
let environment = ProcessInfo.processInfo.environment

// MARK: - Which app is Skydive

let bundleID = "com.openai.sky.dive"
let teamID = environment["SKYDIVE_TANDEM_TEAM_ID"] ?? "2DC432GLL2"  // OpenAI's Apple team
guard teamID.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else {
  fail("invalid_team_id")
}
let spec =
  "anchor apple generic and identifier \"\(bundleID)\" and certificate leaf[subject.OU] = \"\(teamID)\""
var constraint: SecRequirement?
guard SecRequirementCreateWithString(spec as CFString, [], &constraint) == errSecSuccess,
  let requirement = constraint
else { fail("certificate_check_unavailable") }

func appLocation() -> URL? {
  if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) { return url }
  let fallback = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
    ".codex/skydive/Skydive.app")
  return FileManager.default.fileExists(atPath: fallback.path) ? fallback : nil
}

func signedByOpenAI(_ url: URL) -> Bool {
  var code: SecStaticCode?
  guard Bundle(url: url)?.bundleIdentifier == bundleID,
    SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess,
    let code
  else { return false }
  return SecStaticCodeCheckValidity(code, [], requirement) == errSecSuccess
}

let location = appLocation()
let installed = location.map(signedByOpenAI) ?? false
let trusted = AXIsProcessTrusted()

func verifyRunning(_ app: NSRunningApplication) {
  var code: SecCode?
  guard
    SecCodeCopyGuestWithAttributes(
      nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, [], &code)
      == errSecSuccess,
    let code, SecCodeCheckValidity(code, [], requirement) == errSecSuccess
  else { fail("unverified_skydive_signature") }
}

func current() -> NSRunningApplication? {
  let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).filter {
    !$0.isTerminated
  }
  if apps.count > 1 { fail("ambiguous_skydive_instances") }
  if let app = apps.first { verifyRunning(app) }
  return apps.first
}

// MARK: - Accessibility helpers

func pause(_ seconds: Double) {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
}

func foreground() -> pid_t {
  pause(0.015)
  return NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
}

func get(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else {
    return nil
  }
  return value
}

func string(_ element: AXUIElement, _ key: String) -> String {
  get(element, key) as? String ?? ""
}

func appRoot(_ app: NSRunningApplication) -> AXUIElement {
  let element = AXUIElementCreateApplication(app.processIdentifier)
  AXUIElementSetMessagingTimeout(element, 0.45)
  return element
}

func bringForward(_ app: NSRunningApplication) {
  if foreground() == app.processIdentifier { return }
  _ = AXUIElementSetAttributeValue(appRoot(app), "AXFrontmost" as CFString, kCFBooleanTrue)
  for attempt in 0..<20 {
    if foreground() == app.processIdentifier { return }
    if attempt == 6 { _ = app.activate(options: []) }
    usleep(50000)
  }
}

/// Breadth-first search with a node budget, so a huge window cannot stall the helper.
func walk(_ root: AXUIElement, limit: Int = 120, _ matches: (AXUIElement) -> Bool) -> AXUIElement? {
  var queue = [root]
  var index = 0
  while index < queue.count && index < limit {
    let element = queue[index]
    index += 1
    if matches(element) { return element }
    if queue.count < limit, let nodes = get(element, "AXChildren") as? [AXUIElement] {
      queue.append(contentsOf: nodes.prefix(limit - queue.count))
    }
  }
  return nil
}

func names(_ element: AXUIElement) -> [String] {
  [string(element, "AXDescription"), string(element, "AXTitle")]
}

// MARK: - The Skydive panel

func launcher(_ root: AXUIElement) -> AXUIElement? {
  guard let windows = get(root, "AXWindows") as? [AXUIElement] else { return nil }
  return windows.first { string($0, "AXTitle") == "Skydive Launcher" }
}

func isEditor(_ element: AXUIElement) -> Bool {
  string(element, "AXRole") == "AXTextArea"
    && (string(element, "AXDescription") == "Instructions"
      || string(element, "AXPlaceholderValue") == "Control computer")
}

func editor(_ root: AXUIElement, _ window: AXUIElement) -> AXUIElement? {
  if let focused = get(root, "AXFocusedUIElement") {
    let element = focused as! AXUIElement
    if isEditor(element), let owner = get(element, "AXWindow"), CFEqual(owner, window) {
      return element
    }
  }
  return walk(window, isEditor)
}

func stopButton(_ window: AXUIElement) -> AXUIElement? {
  walk(window) { string($0, "AXRole") == "AXButton" && names($0).contains("Stop Skydive") }
}

/// An item of Skydive's Session menu, by title.
func sessionItem(_ root: AXUIElement, _ title: String) -> AXUIElement? {
  guard let menu = get(root, "AXMenuBar") else { return nil }
  let items = get(menu as! AXUIElement, "AXChildren") as? [AXUIElement] ?? []
  guard let session = items.first(where: { string($0, "AXTitle") == "Session" }) else { return nil }
  return walk(session) {
    string($0, "AXRole") == "AXMenuItem" && string($0, "AXTitle") == title
  }
}

@discardableResult
func press(_ element: AXUIElement) -> Bool {
  AXUIElementPerformAction(element, "AXPress" as CFString) == .success
}

func workingLabel(_ window: AXUIElement) -> Bool {
  walk(window) { names($0).contains("Working") } != nil
}

func voice(_ root: AXUIElement, _ window: AXUIElement?) -> Bool {
  if sessionItem(root, "Stop Voice") != nil { return true }
  guard let window else { return false }
  let labels = ["Listening", "Mute", "Mute microphone", "Unmute microphone", "Stop listening"]
  return walk(window) { element in
    if names(element).contains(where: { labels.contains($0) }) { return true }
    // The collapsed panel keeps "Listening" in the value of its "Expand voice input" button.
    return string(element, "AXRole") == "AXButton" && string(element, "AXValue") == "Listening"
  } != nil
}

/// Whether Skydive is executing a task: Session > Stop Skydive is enabled only then. The panel's
/// own Stop button always reports itself as enabled, even with the mic button drawn over it, so it
/// only counts when the menu cannot be read. Stop also lights up for a few seconds after the panel
/// opens, so a draft that is still in the field means the task has not started.
func isWorking(_ root: AXUIElement, _ window: AXUIElement?, draft: Bool) -> Bool {
  if draft { return false }
  if let enabled = sessionItem(root, "Stop Skydive").flatMap({ get($0, "AXEnabled") as? Bool }) {
    return enabled
  }
  guard let window else { return false }
  let idleMic = walk(window) { names($0).contains("Speak to Skydive") } != nil
  let stop = stopButton(window).flatMap { get($0, "AXEnabled") as? Bool } ?? false
  return workingLabel(window) || (stop && !idleMic)
}

func panelState(_ app: NSRunningApplication) -> Record {
  let root = appRoot(app)
  let window = launcher(root)
  let text = window.flatMap { editor(root, $0) }.flatMap { get($0, "AXValue") as? String }
  let draft = !(text?.isEmpty ?? true)
  return [
    "pid": app.processIdentifier, "open": window != nil, "editor": text != nil, "draft": draft,
    "voice": voice(root, window), "working": isWorking(root, window, draft: draft),
  ]
}

/// Turn voice mode off. Returns whether it was on and is off now.
@discardableResult
func stopVoice(_ root: AXUIElement) -> Bool {
  var pressed = false
  for _ in 0..<12 {
    guard let item = sessionItem(root, "Stop Voice") else { return pressed }
    press(item)
    pressed = true
    pause(0.25)
  }
  return false
}

// MARK: - Commands

if command == "status" {
  var response: Record = [
    "trusted": trusted, "installed": installed, "running": false, "open": false,
    "working": false, "draft": false, "voice": false,
  ]
  if let app = current() {
    response["running"] = true
    if trusted { response.merge(panelState(app)) { _, new in new } }
  }
  finish(response)
}

if command == "apps" {
  let apps = NSWorkspace.shared.runningApplications
    .filter { $0.activationPolicy == .regular && $0.bundleIdentifier != bundleID }
    .map { app -> Record in
      [
        "pid": app.processIdentifier, "name": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "", "active": app.isActive,
      ]
    }
  finish(["apps": apps])
}

guard trusted else { fail("accessibility_required") }

if command == "target" {
  guard let query = input["app"] as? String, !query.isEmpty, query != bundleID else {
    fail("invalid_target")
  }
  let wanted = query.lowercased()
  let apps = NSWorkspace.shared.runningApplications.filter {
    $0.activationPolicy == .regular && $0.bundleIdentifier != bundleID
      && ($0.bundleIdentifier?.lowercased() == wanted || $0.localizedName?.lowercased() == wanted)
  }
  guard apps.count == 1, let app = apps.first else { fail("open_one_target_app_first") }
  if let pid = input["pid"] as? Int32, pid != app.processIdentifier { fail("target_changed") }
  if input["activate"] as? Bool == true && !app.isActive {
    bringForward(app)
    guard foreground() == app.processIdentifier else { fail("target_not_foreground") }
  }
  let root = appRoot(app)
  var result: Record = [
    "pid": app.processIdentifier, "name": app.localizedName ?? query,
    "bundleId": app.bundleIdentifier ?? "",
  ]
  if let expected = input["expected"] as? String, !expected.isEmpty {
    guard let window = get(root, "AXFocusedWindow") ?? get(root, "AXMainWindow") else {
      fail("no_target_window")
    }
    let visible = walk(window as! AXUIElement, limit: 900) { element in
      // Never read secure fields.
      guard !["AXSecureTextField", "AXPasswordField"].contains(string(element, "AXSubrole")),
        ["AXStaticText", "AXButton", "AXTextField", "AXTextArea", "AXWindow", "AXHeading", "AXCell"]
          .contains(string(element, "AXRole"))
      else { return false }
      return ["AXTitle", "AXValue", "AXDescription"].contains {
        string(element, $0).contains(expected)
      }
    }
    result["match"] = visible != nil
  }
  finish(result)
}

if command == "stop" {
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32 else {
    fail("session_changed")
  }
  let root = appRoot(app)
  let window = launcher(root)
  let stoppedVoice = stopVoice(root)
  guard isWorking(root, window, draft: false),
    let button = sessionItem(root, "Stop Skydive") ?? window.flatMap(stopButton)
  else {
    if stoppedVoice { finish(["stop_pressed": true]) }
    fail("no_active_task")
  }
  guard press(button) else { fail("stop_failed") }
  finish(["stop_pressed": true])
}

if command == "hide" {
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32 else {
    fail("session_changed")
  }
  let state = panelState(app)
  guard state["working"] as? Bool == false, state["draft"] as? Bool == false,
    state["voice"] as? Bool == false
  else { fail("not_idle") }
  guard let hide = sessionItem(appRoot(app), "Hide Composer") else { fail("no_hide_item") }
  finish(["hide_sent": press(hide)])
}

// Take back a draft nobody sent. Only the exact text the bridge wrote is removed.
if command == "clear" {
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32,
    let text = input["text"] as? String, !text.isEmpty
  else { fail("session_changed") }
  let root = appRoot(app)
  guard let window = launcher(root), let field = editor(root, window),
    get(field, "AXValue") as? String == text
  else { finish(["cleared": false]) }
  let ok = AXUIElementSetAttributeValue(field, "AXValue" as CFString, "" as CFString) == .success
  finish(["cleared": ok])
}

// MARK: - Speaking a task

func audio<T: BitwiseCopyable>(
  _ device: AudioObjectID, _ selector: AudioObjectPropertySelector,
  _ scope: AudioObjectPropertyScope, _ value: T
) -> T? {
  var address = AudioObjectPropertyAddress(
    mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  var result = value
  var size = UInt32(MemoryLayout<T>.size)
  guard AudioObjectHasProperty(device, &address),
    AudioObjectGetPropertyData(device, &address, 0, nil, &size, &result) == noErr
  else { return nil }
  return result
}

/// Skydive hears the task through the microphone, so it has to come out of a speaker.
func speakerProblem() -> String? {
  let system = AudioObjectID(kAudioObjectSystemObject)
  guard
    let device = audio(
      system, kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal,
      AudioObjectID(0)), device != 0
  else { return "no_speaker" }
  let output = kAudioObjectPropertyScopeOutput
  if audio(device, kAudioDevicePropertyMute, output, UInt32(0)) == 1 { return "speaker_muted" }
  if let volume = audio(
    device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, output, Float32(0)),
    volume < 0.25
  {
    return "speaker_too_quiet"
  }
  let headphones: UInt32 = 0x6864_706E  // 'hdpn'
  let transport = audio(
    device, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, UInt32(0))
  if audio(device, kAudioDevicePropertyDataSource, output, UInt32(0)) == headphones
    || transport == kAudioDeviceTransportTypeBluetooth
    || transport == kAudioDeviceTransportTypeBluetoothLE
  {
    return "headphones_connected"
  }
  return nil
}

func speakingVoice(_ text: String) -> String {
  if let chosen = environment["SKYDIVE_TANDEM_SAY_VOICE"], !chosen.isEmpty { return chosen }
  func has(_ range: String) -> Bool { text.range(of: range, options: .regularExpression) != nil }
  if has("[\\uAC00-\\uD7A3]") { return "Yuna" }
  if has("[\\u3040-\\u30FF]") { return "Kyoko" }
  if has("[\\u4E00-\\u9FFF]") { return "Tingting" }
  return "Samantha"
}

var interrupted: sig_atomic_t = 0

if command == "speak" {
  guard let text = input["text"] as? String, !text.isEmpty, text.utf16.count <= 1000,
    !text.contains("[["),  // [[...]] is a command to the speech synthesizer
    let target = input["pid"] as? Int32
  else { fail("invalid_request") }
  guard installed else { fail("skydive_not_installed") }
  guard let app = current() else { fail("skydive_not_running") }
  let before = panelState(app)
  if before["working"] as? Bool == true || before["voice"] as? Bool == true { fail("skydive_busy") }
  if before["draft"] as? Bool == true { fail("existing_draft") }
  if let problem = speakerProblem() { fail(problem) }
  guard foreground() == target else { fail("target_not_foreground") }

  signal(SIGTERM) { _ in interrupted = 1 }
  signal(SIGINT) { _ in interrupted = 1 }
  let root = appRoot(app)
  guard let start = sessionItem(root, "Start Voice"), press(start) else { fail("voice_unavailable") }
  func abandon(_ code: String) -> Never {
    stopVoice(root)
    fail(code)
  }

  // Speak only once Skydive says it is listening.
  func listening() -> Bool {
    guard let window = launcher(root) else { return false }
    return walk(window) { string($0, "AXValue") == "Listening" } != nil
  }
  var ready = false
  for _ in 0..<100 where !ready {
    if interrupted != 0 { abandon("interrupted_before_speaking") }
    ready = listening()
    pause(0.1)
  }
  guard ready else { abandon("voice_unavailable") }
  pause(0.6)
  guard foreground() == target else { abandon("target_not_foreground") }

  // The text goes in on stdin, so it is not visible in the process list.
  let volume = min(max(Double(environment["SKYDIVE_TANDEM_SAY_VOLUME"] ?? "") ?? 0.6, 0.1), 1)
  let speech = Process()
  let pipe = Pipe()
  speech.executableURL = URL(fileURLWithPath: "/usr/bin/say")
  speech.arguments = ["-v", speakingVoice(text), "-r", "175", "-f", "-"]
  speech.standardInput = pipe
  do { try speech.run() } catch { abandon("speech_failed") }
  pipe.fileHandleForWriting.write("[[volm \(volume)]] \(text)".data(using: .utf8)!)
  try? pipe.fileHandleForWriting.close()
  let began = Date()
  while speech.isRunning {
    pause(0.1)
    if interrupted != 0 {
      speech.terminate()
      abandon("interrupted_while_speaking")
    }
    // Skydive left voice mode before it heard everything.
    if sessionItem(root, "Stop Voice") == nil {
      speech.terminate()
      abandon("voice_ended_early")
    }
  }
  guard speech.terminationStatus == 0, Date().timeIntervalSince(began) > 0.5 else {
    abandon("speech_failed")
  }

  // Close the microphone: Skydive should hear the task, not the room.
  pause(0.3)
  var muted = false
  for _ in 0..<10 where !muted {
    guard sessionItem(root, "Stop Voice") != nil else { muted = true; break }
    if let window = launcher(root),
      let mute = walk(window, { names($0).contains("Mute microphone") }), press(mute)
    {
      pause(0.2)
      muted = launcher(root).map { w in
        walk(w) { names($0).contains("Mute microphone") } == nil
      } ?? false
    } else {
      pause(0.15)
    }
  }
  finish(["pid": app.processIdentifier, "delivery": "spoken", "mic_muted": muted])
}

guard command == "draft" else { fail("unknown_command") }
guard let text = input["text"] as? String, !text.isEmpty, text.utf16.count <= 4000,
  text.rangeOfCharacter(from: .newlines) == nil,
  let target = input["pid"] as? Int32
else { fail("invalid_request") }
guard installed, let appURL = location else { fail("skydive_not_installed") }

if let app = current() {
  let state = panelState(app)
  if state["working"] as? Bool == true || state["voice"] as? Bool == true { fail("skydive_busy") }
  if state["draft"] as? Bool == true { fail("existing_draft") }
  // Opening a hidden Skydive can start voice mode. Showing the composer from its menu does not.
  if state["open"] as? Bool == false, let show = sessionItem(appRoot(app), "Show Composer") {
    press(show)
    for _ in 0..<20 where launcher(appRoot(app)) == nil { pause(0.1) }
  }
}
// Skydive works on what is on screen, so the target app must be in front when the task starts.
guard foreground() == target else { fail("target_not_foreground") }

// Ask Launch Services to bring Skydive forward, like clicking its Dock icon. Its field then has
// the cursor, so the person only presses Return.
let opener = Process()
opener.executableURL = URL(fileURLWithPath: "/usr/bin/open")
opener.arguments = [appURL.path]
do {
  try opener.run()
  opener.waitUntilExit()
} catch { fail("open_failed") }
guard opener.terminationStatus == 0 else { fail("open_failed") }

/// Keep the microphone off: voice was idle before this command, so it only runs because we opened
/// the app. Skydive starts voice a moment after the panel shows, so watch for it.
func keepVoiceOff(_ root: AXUIElement, for seconds: Double) {
  let end = Date(timeIntervalSinceNow: seconds)
  while Date() < end {
    if let stop = sessionItem(root, "Stop Voice") { press(stop) }
    pause(0.1)
  }
}

for _ in 0..<60 {
  pause(0.1)
  guard let app = current(), foreground() == app.processIdentifier else { continue }
  let root = appRoot(app)
  guard launcher(root) != nil else { continue }
  keepVoiceOff(root, for: 1)
  guard let window = launcher(root), let field = editor(root, window) else { continue }
  guard !voice(root, window) else { fail("voice_active") }
  guard let value = get(field, "AXValue") as? String, value.isEmpty else { fail("existing_draft") }
  guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, text as CFString) == .success
  else { fail("cannot_set_prompt") }
  pause(0.2)
  guard get(field, "AXValue") as? String == text else { fail("draft_changed") }
  finish(["pid": app.processIdentifier, "delivery": "awaiting_return"])
}
fail("skydive_editor_unavailable")
