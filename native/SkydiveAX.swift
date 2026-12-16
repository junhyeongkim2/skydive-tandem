// SkydiveAX: the native helper behind skydive-tandem.
//
// It talks to the official Skydive app through the macOS Accessibility API. One command per
// run: JSON in on stdin, JSON out on stdout. It never reads the screen contents, never uses the
// clipboard, never clicks, and refuses to write into anything that is not signed by OpenAI.
//
// An idle Skydive field ignores keys sent by programs, so a task starts in one of two ways:
//   draft  writes the task into the field, and a person presses Return
//   send   opens the field by starting voice mode, turns voice off, then types the task and
//          Return to Skydive's process only. The microphone is on for about a second.
//
// Commands: status, apps, target, draft, clear, send, record, stop, hide
//
// `send` uses the method found by Envious-Labs-LLC/skydive-skill (MIT License). `record` uses the
// task store described by wangyuxinwhy/skydive-cli (MIT License, Copyright (c) 2026 wangyuxinwhy).
// Derived from src/SkyAX.swift in 1510207073/skydive-bridge (MIT License, Copyright (c) 2026
// 1510207073 and Skydive Bridge contributors), with lessons from gulbaki/skydive-mcp
// (MIT License, Copyright (c) 2026 gulbaki). See NOTICE.

import AppKit
import ApplicationServices
import SQLite3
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

/// For up to a minute after a task the menu offers "Stop Skydive and Hide Composer" instead of the plain
/// item. With "Stop Skydive" greyed out nothing is running, so that one cannot end anything.
func hideItem(_ root: AXUIElement) -> AXUIElement? {
  if let plain = sessionItem(root, "Hide Composer") { return plain }
  guard let stop = sessionItem(root, "Stop Skydive"), get(stop, "AXEnabled") as? Bool == false
  else { return nil }
  return sessionItem(root, "Stop Skydive and Hide Composer")
}

func wait(_ seconds: Double, _ ready: () -> Bool) -> Bool {
  let end = Date(timeIntervalSinceNow: seconds)
  while Date() < end {
    if ready() { return true }
    pause(0.05)
  }
  return ready()
}

/// Turn voice mode off. True only when Skydive's menu confirms it.
@discardableResult
func stopVoice(_ root: AXUIElement) -> Bool {
  for _ in 0..<8 {
    if let item = sessionItem(root, "Stop Voice") { press(item) }
    if wait(1.2, { sessionItem(root, "Stop Voice") == nil && sessionItem(root, "Start Voice") != nil })
    {
      return true
    }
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
  // Agents use English names. On a Korean Mac, Calculator's localized name is "계산기".
  func names(_ app: NSRunningApplication) -> [String] {
    [app.bundleIdentifier, app.localizedName, app.bundleURL?.deletingPathExtension().lastPathComponent]
      .compactMap { $0?.lowercased() }
  }
  let apps = NSWorkspace.shared.runningApplications.filter {
    $0.activationPolicy == .regular && $0.bundleIdentifier != bundleID && names($0).contains(wanted)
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
  if let front = get(root, "AXFocusedWindow") ?? get(root, "AXMainWindow") {
    result["title"] = string(front as! AXUIElement, "AXTitle")
  }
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
  if sessionItem(root, "Stop Voice") != nil { stopVoice(root) }
  guard isWorking(root, window, draft: false),
    let button = sessionItem(root, "Stop Skydive") ?? window.flatMap(stopButton)
  else { fail("no_active_task") }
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
  guard let hide = hideItem(appRoot(app)) else { fail("no_hide_item") }
  finish(["hide_sent": press(hide)])
}

/// What the bridge may take out of the field besides the whole task. `start`: the beginning of it, after typing
/// was cut short. `damaged`: also the task with a few keys missing, for the command that typed it just now.
/// Anything else may be the user's and is never removed.
enum Remains { case nothing, start, damaged }

func isOurs(_ value: String, _ text: String, _ remains: Remains) -> Bool {
  if value == text { return true }
  guard remains != .nothing, value.utf16.count >= 10 else { return false }
  if text.hasPrefix(value) { return true }
  guard remains == .damaged, value.utf16.count * 10 >= text.utf16.count * 8 else { return false }
  var rest = Substring(text)
  for character in value {
    guard let at = rest.firstIndex(of: character) else { return false }
    rest = rest[rest.index(after: at)...]
  }
  return true
}

/// Take the bridge's text out of Skydive's field. A field opened through voice mode keeps its own copy of
/// the text: emptied in place it looks empty, and the text is back a second later or the next time it opens.
/// So the composer is always hidden and shown again, and emptied there if the text is back.
/// What the field holds is checked before every change. True only when this removed the text: text that
/// left the field by itself was sent.
func takeBack(_ root: AXUIElement, _ text: String, _ remains: Remains = .nothing) -> Bool {
  var removed = false
  func field() -> AXUIElement? { launcher(root).flatMap { editor(root, $0) } }
  func value() -> String? { field().flatMap { get($0, "AXValue") as? String } }
  func clear() -> Bool {
    guard let box = field(), let now = value(), isOurs(now, text, remains) else { return false }
    if AXUIElementSetAttributeValue(box, "AXValue" as CFString, "" as CFString) == .success { removed = true }
    return !wait(1) { value().map { isOurs($0, text, remains) } ?? true }
  }
  _ = clear()
  // Something else in the field by now is the user's.
  guard removed, let now = value(), now.isEmpty || isOurs(now, text, remains) else { return false }
  guard let hide = hideItem(root), press(hide), wait(3, { launcher(root) == nil }) else { return now.isEmpty }
  pause(0.5)
  guard let show = sessionItem(root, "Show Composer"), press(show), wait(3, { field() != nil }) else {
    return false
  }
  pause(0.5)
  return value() == "" || clear()
}

// Take back a draft nobody sent. Keys already on their way get a moment to arrive.
if command == "clear" {
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32,
    let text = input["text"] as? String, !text.isEmpty
  else { fail("session_changed") }
  let root = appRoot(app)
  func value() -> String? {
    launcher(root).flatMap { editor(root, $0) }.flatMap { get($0, "AXValue") as? String }
  }
  _ = wait(1) { value() == text }
  finish(["cleared": takeBack(root, text, input["partial"] as? Bool == true ? .start : .nothing)])
}

/// How Skydive itself filed the task. Reads its local task store read-only and only ever reports
/// on the task whose text is exactly `text`, never on anything else the user asked Skydive.
if command == "record" {
  guard let text = input["text"] as? String, !text.isEmpty else { fail("invalid_request") }
  let since = input["since"] as? Double ?? 0
  let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
    "Library/Application Support/com.openai.sky.dive/Tasks")
  let stores =
    (try? FileManager.default.contentsOfDirectory(at: base, includingPropertiesForKeys: nil)) ?? []
  var readable = false
  for store in stores {
    let path = store.appendingPathComponent("primary.sqlite3")
    var db: OpaquePointer?
    guard FileManager.default.isReadableFile(atPath: path.path),
      sqlite3_open_v2(
        path.absoluteString + "?mode=ro", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil)
        == SQLITE_OK
    else {
      sqlite3_close(db)
      continue
    }
    defer { sqlite3_close(db) }
    sqlite3_busy_timeout(db, 300)
    var query: OpaquePointer?
    guard
      sqlite3_prepare_v2(
        db, "SELECT record FROM tasks ORDER BY id DESC LIMIT 20", -1, &query, nil) == SQLITE_OK
    else { continue }
    defer { sqlite3_finalize(query) }
    while sqlite3_step(query) == SQLITE_ROW {
      guard let bytes = sqlite3_column_blob(query, 0),
        let task = try? JSONSerialization.jsonObject(
          with: Data(bytes: bytes, count: Int(sqlite3_column_bytes(query, 0)))) as? Record,
        let request = task["request"] as? String, let created = task["created"] as? Double,
        let state = task["state"] as? String
      else { continue }
      // A store whose records look different after an update proves nothing about a missing one.
      readable = true
      guard request == text, created >= since else { continue }
      var result: Record = ["found": true, "state": state]
      if let reason = task["reason"] as? String { result["reason"] = reason }
      finish(result)
    }
  }
  finish(["found": false, "readable": readable])
}

// MARK: - Sending a task without a person

var interrupted: sig_atomic_t = 0

func key(_ code: CGKeyCode, _ text: String? = nil, to pid: pid_t) {
  guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
    let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
  else { return }
  for event in [down, up] {
    event.flags = []  // ignore a modifier the user happens to hold
    if let text {
      let units = Array(text.utf16)
      event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    event.postToPid(pid)
    usleep(8000)
  }
}

if command == "send" {
  guard let text = input["text"] as? String, !text.isEmpty, text.utf16.count <= 4000,
    text.rangeOfCharacter(from: .newlines) == nil,
    let target = input["pid"] as? Int32
  else { fail("invalid_request") }
  guard installed, let appURL = location else { fail("skydive_not_installed") }

  let launchedHere = current() == nil
  if launchedHere {
    let opener = Process()
    opener.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    opener.arguments = ["-g", appURL.path]
    do { try opener.run() } catch { fail("open_failed") }
    opener.waitUntilExit()
    guard wait(15, { current().map { get(appRoot($0), "AXMenuBar") != nil } ?? false }) else {
      fail("open_failed")
    }
    pause(4)  // its panel opens late; acting sooner races it
  }
  guard let app = current() else { fail("open_failed") }
  let pid = app.processIdentifier
  let root = appRoot(app)
  signal(SIGTERM) { _ in interrupted = 1 }
  signal(SIGINT) { _ in interrupted = 1 }

  // Opening the app can start voice by itself. Only a Skydive we just launched is ours to quiet.
  if launchedHere && sessionItem(root, "Stop Voice") != nil {
    guard stopVoice(root) else { fail("voice_stuck") }
    _ = wait(6) { !isWorking(root, launcher(root), draft: false) }
  }
  let before = panelState(app)
  if before["draft"] as? Bool == true { fail("existing_draft") }
  if before["working"] as? Bool == true || before["voice"] as? Bool == true { fail("skydive_busy") }
  guard foreground() == target else { fail("target_not_foreground") }

  // 1. Open the field through voice mode, then turn the microphone off again.
  if launcher(root) != nil {
    guard wait(7, { launcher(root) == nil || hideItem(root) != nil }) else { fail("panel_not_ready") }
    if launcher(root) != nil, let hide = hideItem(root) { press(hide) }
    guard wait(5, { launcher(root) == nil }) else { fail("panel_not_ready") }
    pause(0.25)
  }
  guard let start = sessionItem(root, "Start Voice"), press(start) else { fail("voice_unavailable") }
  // While voice connects, the menu still says "Start Voice", so that does not mean it is off.
  let connected = wait(15) { sessionItem(root, "Stop Voice") != nil }
  let micOn = Date()
  guard stopVoice(root) else { fail("voice_stuck") }
  guard connected else { fail("voice_unavailable") }
  let micMs = Int(Date().timeIntervalSince(micOn) * 1000)
  if interrupted != 0 { fail("interrupted_before_return") }

  // 2. Focus the field and check that it takes keys.
  func field() -> AXUIElement? { launcher(root).flatMap { editor(root, $0) } }
  func value() -> String? { field().flatMap { get($0, "AXValue") as? String } }
  guard wait(6, { field() != nil }), let box = field(), let window = launcher(root) else {
    fail("skydive_editor_unavailable")
  }
  // A draft in a hidden composer only shows now. It may be the user's.
  guard value() == "" else { fail("existing_draft") }
  AXUIElementSetAttributeValue(root, "AXFrontmost" as CFString, kCFBooleanTrue)
  AXUIElementPerformAction(window, "AXRaise" as CFString)
  AXUIElementSetAttributeValue(box, "AXFocused" as CFString, kCFBooleanTrue)
  pause(0.3)
  func giveUp(_ code: String) -> Never {
    // "a" is the test key below. Nothing else is taken out of the field unless it is this task.
    if value() == "a" { _ = takeBack(root, "a") } else { _ = takeBack(root, text, .damaged) }
    fail(code)
  }
  key(0, "a", to: pid)
  guard wait(1.5, { value() == "a" }) else { giveUp("keys_not_accepted") }
  key(51, to: pid)  // Delete
  guard wait(1.5, { value() == "" }) else { giveUp("keys_not_accepted") }

  // 3. Type the task, at most 20 UTF-16 units per event and never splitting a character.
  var pieces: [String] = []
  for character in text {
    let next = String(character)
    if let last = pieces.last, last.utf16.count + next.utf16.count <= 20 {
      pieces[pieces.count - 1] = last + next
    } else {
      pieces.append(next)
    }
  }
  for piece in pieces { piece == " " ? key(49, to: pid) : key(0, piece, to: pid) }

  // 4. Press Return only when the field holds exactly this task and the microphone is off.
  guard wait(4, { value() == text }) else { giveUp("text_mismatch") }
  if sessionItem(root, "Stop Voice") != nil {
    stopVoice(root)
    giveUp("voice_active")
  }
  if interrupted != 0 { giveUp("interrupted_before_return") }
  key(36, to: pid)
  guard wait(3, { value() != text }) else { fail("return_unconfirmed") }
  finish(["pid": pid, "delivery": "sent", "mic_ms": micMs])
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
