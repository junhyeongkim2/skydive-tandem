import { test } from "node:test";
import assert from "node:assert/strict";
import { assessRisk, needsApproval, oneLine, wrapTask } from "../src/policy.js";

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
