import { test } from "node:test";
import assert from "node:assert/strict";
import { isSimulatorApp, showsSimulator } from "../src/driver/mac.js";
import { assessRisk, namesTheMac, needsApproval, oneLine, wrapTask } from "../src/policy.js";

test("credentials and card numbers are blocked", () => {
  assert.equal(assessRisk("Type my password into the login field").level, "blocked");
  assert.equal(assessRisk("카드 번호를 입력해줘").level, "blocked");
  assert.equal(assessRisk("Enter the one-time code from SMS").level, "blocked");
});

test("sending, deleting, paying and settings are risky, in English and Korean", () => {
  for (const t of [
    "Send this email to the team",
    "Delete the old frames",
    "Buy the pro plan",
    "Open System Settings and change privacy",
    "트윗을 게시해줘",
    "파일 삭제해",
    "결제 버튼 눌러",
    "Upload the build to TestFlight",
  ]) {
    assert.equal(assessRisk(t).level, "risky", t);
  }
});

test("ordinary UI work is normal", () => {
  for (const t of ["Calculate 37 times 17", "Draw a yellow circle", "Rotate the simulator to landscape", "그림판에 해 그려줘"]) {
    assert.equal(assessRisk(t).level, "normal", t);
  }
});

test("approval modes", () => {
  const risky = assessRisk("send it");
  const normal = assessRisk("draw a cat");
  assert.equal(needsApproval("risky", risky, false, "Mail", []), true);
  assert.equal(needsApproval("risky", normal, false, "Freeform", []), false);
  assert.equal(needsApproval("always", normal, false, "Freeform", []), true);
  assert.equal(needsApproval("never", risky, false, "Mail", []), false);
  assert.equal(needsApproval("risky", normal, true, "Freeform", []), true, "forced");
  assert.equal(
    needsApproval("risky", assessRisk("tap Submit"), false, "com.apple.iphonesimulator", ["com.apple.iphonesimulator"]),
    false,
    "trusted app",
  );
});

test("tasks become one line with a scope preamble", () => {
  assert.equal(oneLine("a\nb\r\n\tc  d e"), "a b c d e");
  const wrapped = wrapTask("tap\nthe button", "Simulator", false);
  assert.ok(!/\n/.test(wrapped));
  assert.match(wrapped, /^Work only in Simulator\./);
  assert.match(wrapped, /Do not send messages/);
  assert.match(wrapTask("x", "Mail", true), /The user approved this task\./);
});

test("typing into an Email field is not sending an email", () => {
  for (const t of ["Click the Email field and type a@b.co", "Tap the email input", "Clear the E-mail box"])
    assert.equal(assessRisk(t).level, "normal", t);
  for (const t of ["Email the report to Kim", "Send it to the email address on screen", "Reply to the e-mail"])
    assert.equal(assessRisk(t).level, "risky", t);
  for (const t of ["Click Create account", "회원가입 버튼 눌러"]) assert.equal(assessRisk(t).level, "risky", t);
});

test("a simulated phone runs risky words without asking, but nothing else is loosened", () => {
  const risky = assessRisk("Tap Create account");
  assert.equal(needsApproval("risky", risky, false, "Device Hub", [], true), false);
  assert.equal(needsApproval("risky", risky, false, "Device Hub", [], false), true, "real phone");
  assert.equal(needsApproval("risky", risky, true, "Device Hub", [], true), true, "forced");
  assert.equal(needsApproval("always", risky, false, "Device Hub", [], true), true, "always");
  assert.equal(needsApproval("risky", assessRisk("Type my password"), false, "Device Hub", [], true), true, "blocked");
  assert.match(wrapTask("x", "Device Hub", false, true), /simulated phone.*Never enter real passwords/);
});

test("Device Hub shows a simulator only when a booted one has that name and no real phone does", () => {
  assert.equal(showsSimulator("iPhone 18 Pro – iOS 27.0", ["iPhone 18 Pro"], ["Kim's iPhone"]), true);
  assert.equal(showsSimulator("Kim's iPhone – iOS 27.0", ["iPhone 18 Pro"], ["Kim's iPhone"]), false);
  assert.equal(showsSimulator("iPhone 18 Pro – iOS 27.0", ["iPhone 18 Pro"], ["iPhone 18 Pro"]), false, "same name");
  assert.equal(showsSimulator("", [""], []), false);
});

test("the old Simulator names still mean the simulator", () => {
  for (const a of ["Simulator", "com.apple.iphonesimulator", "iOS Simulator"]) assert.equal(isSimulatorApp(a), true, a);
  for (const a of ["Safari", "com.apple.dt.Xcode"]) assert.equal(isSimulatorApp(a), false, a);
});

test("plurals, -ing forms and odd spellings do not slip past the rules", () => {
  for (const t of ["Type the passwords", "Paste my_password", "Copy the API-keys", "비밀번호 입력".normalize("NFD"), "Enter the pass​word", "ｐａｓｓｗｏｒｄ"])
    assert.equal(assessRisk(t).level, "blocked", t);
  for (const t of ["Start sending it", "He deletes the row", "Submitting the form", "The invoice is paid", "Creating an account", "메일 전송".normalize("NFD")])
    assert.equal(assessRisk(t).level, "risky", t);
});

test("words that only look like a risky one stay normal", () => {
  for (const t of ["Draw a sender shape", "Open the Payroll chart", "Make a resendable box", "Click the Email field", "Type Compass in the box"])
    assert.equal(assessRisk(t).level, "normal", t);
});

test("a task that names the Mac is not only about the phone", () => {
  for (const t of ["Open Mail on the Mac", "Use Finder to send it", "맥에서 메일 보내", "macOS 설정 열어"]) assert.equal(namesTheMac(t), true, t);
  for (const t of ["Tap Create account", "맥락을 읽고 제출 눌러", "Type MacGyver in the name field"]) assert.equal(namesTheMac(t), false, t);
});
