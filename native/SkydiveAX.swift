// SkydiveAX: the native helper behind skydive-tandem.
//
// It talks to the official Skydive app through the macOS Accessibility API. One command per
// run: JSON in on stdin, JSON out on stdout. It never reads the screen contents, never uses the
// clipboard, never sends keystrokes anywhere but the verified Skydive process, and refuses to
// type into anything that is not signed by OpenAI.
//
// Commands: status, apps, target, submit, stop, hide
//
// Derived from src/SkyAX.swift in 1510207073/skydive-bridge (MIT License, Copyright (c) 2026
// 1510207073 and Skydive Bridge contributors), with the Unicode typing and Return handling
// learned in gulbaki/skydive-mcp (MIT License, Copyright (c) 2026 gulbaki). See NOTICE.

import AppKit
import ApplicationServices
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

func workingLabel(_ window: AXUIElement) -> Bool {
  walk(window) { names($0).contains("Working") } != nil
}

func voice(_ window: AXUIElement) -> Bool {
  let labels = ["Listening", "Mute", "Mute microphone", "Stop listening", "Disconnect voice"]
  return walk(window) { element in names(element).contains { labels.contains($0) } } != nil
}

func panelState(_ app: NSRunningApplication) -> Record {
  var record: Record = [
    "pid": app.processIdentifier, "open": false, "working": false, "draft": false,
    "voice": false, "editor": false, "stop_enabled": false,
  ]
  let root = appRoot(app)
  guard let window = launcher(root) else { return record }
  let text = editor(root, window).flatMap { get($0, "AXValue") as? String }
  let draft = !(text?.isEmpty ?? true)
  let stopEnabled = stopButton(window).flatMap { get($0, "AXEnabled") as? Bool } ?? false
  record["open"] = true
  record["editor"] = text != nil
  record["draft"] = draft
  record["voice"] = voice(window)
  record["stop_enabled"] = stopEnabled
  // Stop can light up while someone edits the field, so it only counts with an empty field.
  record["working"] = workingLabel(window) || (stopEnabled && !draft)
  return record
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
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32,
    let window = launcher(appRoot(app))
  else { fail("session_changed") }
  guard let button = stopButton(window), get(button, "AXEnabled") as? Bool != false else {
    fail("no_active_task")
  }
  guard AXUIElementPerformAction(button, "AXPress" as CFString) == .success else {
    fail("stop_failed")
  }
  finish(["stop_pressed": true])
}

if command == "hide" {
  guard let app = current(), app.processIdentifier == input["pid"] as? Int32 else {
    fail("session_changed")
  }
  let state = panelState(app)
  guard state["working"] as? Bool == false, state["draft"] as? Bool == false,
    state["voice"] as? Bool == false, let menu = get(appRoot(app), "AXMenuBar")
  else { fail("not_idle") }
  let bar = menu as! AXUIElement
  guard
    let session = (get(bar, "AXChildren") as? [AXUIElement])?.first(where: {
      string($0, "AXTitle") == "Session"
    }),
    let hide = walk(
      session,
      { string($0, "AXTitle") == "Hide Composer" && string($0, "AXRole") == "AXMenuItem" })
  else { fail("no_hide_item") }
  finish(["hide_sent": AXUIElementPerformAction(hide, "AXPress" as CFString) == .success])
}

guard command == "submit" else { fail("unknown_command") }
guard let text = input["text"] as? String, !text.isEmpty, text.utf16.count <= 4000,
  text.rangeOfCharacter(from: .newlines) == nil,
  let target = input["pid"] as? Int32
else { fail("invalid_request") }
guard installed, let appURL = location else { fail("skydive_not_installed") }
let typing = (input["input"] as? String) == "type"

if let app = current() {
  let state = panelState(app)
  if state["working"] as? Bool == true || state["voice"] as? Bool == true { fail("skydive_busy") }
  if state["draft"] as? Bool == true { fail("existing_draft") }
}
// Skydive works on what is on screen, so the target app must be in front when the task starts.
guard foreground() == target else { fail("target_not_foreground") }

// Ask Launch Services to reopen Skydive, like clicking its Dock icon. This shows the panel.
let opener = Process()
opener.executableURL = URL(fileURLWithPath: "/usr/bin/open")
opener.arguments = [appURL.path]
do {
  try opener.run()
  opener.waitUntilExit()
} catch { fail("open_failed") }
guard opener.terminationStatus == 0 else { fail("open_failed") }

/// Type with Unicode key events sent only to Skydive, checking the field after every chunk.
func typeDraft(_ text: String, into field: AXUIElement, pid: pid_t) {
  var prefix = ""
  var remaining = Substring(text)
  while !remaining.isEmpty {
    var chunk = ""
    while let next = remaining.first, chunk.utf16.count + String(next).utf16.count <= 20 {
      chunk.append(remaining.removeFirst())
    }
    guard !chunk.isEmpty, get(field, "AXValue") as? String == prefix else {
      fail("typing_interrupted")
    }
    let units = Array(chunk.utf16)
    for down in [true, false] {
      guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else {
        fail("typing_unavailable")
      }
      event.flags = []
      event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      event.postToPid(pid)
      usleep(40000)
    }
    prefix += chunk
    pause(0.12)
  }
}

for _ in 0..<50 {
  usleep(100000)
  pause(0.01)
  guard let app = current(), foreground() == app.processIdentifier else { continue }
  let root = appRoot(app)
  guard let window = launcher(root) else { continue }
  if workingLabel(window) || voice(window) { fail("skydive_busy") }
  guard let field = editor(root, window) else { continue }
  guard let value = get(field, "AXValue") as? String, value.isEmpty else { fail("existing_draft") }
  if get(field, "AXFocused") as? Bool != true {
    _ = AXUIElementPerformAction(window, "AXRaise" as CFString)
    _ = AXUIElementSetAttributeValue(field, "AXFocused" as CFString, kCFBooleanTrue)
    usleep(120000)
  }
  func focusedHere() -> Bool {
    guard let focused = get(root, "AXFocusedUIElement") else { return false }
    return CFEqual(field, focused) && foreground() == app.processIdentifier && !app.isTerminated
      && !workingLabel(window) && !voice(window)
  }
  guard focusedHere(), get(field, "AXValue") as? String == "" else { fail("unsafe_focus") }

  if typing {
    typeDraft(text, into: field, pid: app.processIdentifier)
  } else {
    guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, text as CFString) == .success
    else { fail("cannot_set_prompt") }
  }
  usleep(200000)
  guard focusedHere(), get(field, "AXValue") as? String == text else {
    fail("draft_changed_not_submitted")
  }

  // Return goes to Skydive's pid only: no global keystroke, no mouse, no clipboard.
  for down in [true, false] {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down) else {
      fail("return_unavailable")
    }
    event.flags = []
    var carriageReturn: UniChar = 13
    event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &carriageReturn)
    event.postToPid(app.processIdentifier)
    usleep(40000)
  }

  // An emptied field is the best available sign that Skydive took the task. Never resend.
  var cleared = false
  for _ in 0..<15 {
    pause(0.1)
    if (get(field, "AXValue") as? String ?? "").isEmpty {
      cleared = true
      break
    }
  }
  finish([
    "submitted": true, "pid": app.processIdentifier,
    "delivery": cleared ? "draft_cleared" : "uncertain",
  ])
}
fail("skydive_editor_unavailable")
