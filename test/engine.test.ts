import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { view } from "../src/engine.js";
import { DesktopLock } from "../src/lock.js";
import { setup, spec, tmp } from "./helpers.js";

test("a task completes and is verified by expected text", async () => {
  const { engine, driver } = setup();
  const job = engine.submit(spec());
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.verified, true);
  assert.equal(done?.evidence.workingSeen, true);
  assert.match(driver.submitted[0], /^Work only in Calculator\..*Task: Calculate 37 times 17$/);
});

test("completed without expected text is reported as unchecked (verified null)", async () => {
  const { engine } = setup();
  const job = engine.submit(spec({ expectedText: undefined }));
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.verified, null);
  assert.match(view(done!).next, /verify the result with your own tools/);
});

test("finished but expected text missing gives verified false and a warning", async () => {
  const { engine } = setup({ outcome: "no_text" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.verified, false);
  assert.ok(done?.warning);
});

test("a stalled task times out and the bridge presses Stop", async () => {
  const { engine, driver } = setup({ outcome: "stall" });
  const done = await engine.waitFor(engine.submit(spec({ timeoutSeconds: 1 })).id, 5000);
  assert.equal(done?.state, "timeout");
  assert.equal(done?.stopped, true);
  assert.equal(driver.stops, 1);
});

test("a submit Skydive never starts on is uncertain, not failed or retried", async () => {
  const { engine, driver } = setup({ outcome: "never_start" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "uncertain");
  assert.equal(done?.error, "never_started");
  assert.equal(driver.submitted.length, 1);
  assert.match(view(done!).next, /Do not resubmit blindly/);
});

test("a job waits for a person to press Return and says so", async () => {
  const { engine } = setup({ returnMs: 400 });
  const job = engine.submit(spec());
  const waiting = await engine.waitFor(job.id, 200);
  assert.equal(waiting?.state, "awaiting_return");
  assert.match(view(waiting!).next, /Press Return/);
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.evidence.delivery, "sent");
});

test("nobody presses Return: nothing runs and the draft is taken back", async () => {
  const { engine, driver } = setup({ outcome: "no_return" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "cancelled");
  assert.equal(done?.error, "return_not_pressed");
  assert.equal((await driver.status()).draft, false);
});

test("cancel while waiting for Return takes the draft back", async () => {
  const { engine, driver } = setup({ outcome: "no_return" });
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 150);
  assert.equal(engine.cancel(job.id), true);
  const done = await engine.waitFor(job.id, 3000);
  assert.equal(done?.state, "cancelled");
  assert.equal(done?.error, "cancelled_before_start");
  assert.equal((await driver.status()).draft, false);
});

test("cancel while running presses Stop", async () => {
  const { engine, driver } = setup({ outcome: "stall" });
  const job = engine.submit(spec({ timeoutSeconds: 30 }));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(engine.cancel(job.id), true);
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "cancelled");
  assert.equal(done?.stopped, true);
  assert.equal(driver.stops, 1);
});

test("jobs run one at a time, in order", async () => {
  const { engine, driver } = setup();
  const a = engine.submit(spec({ task: "first" }));
  const b = engine.submit(spec({ task: "second" }));
  assert.equal(engine.get(b.id)?.state, "queued");
  assert.equal(engine.cancel(b.id), true);
  // Different expected text: "629" is already on screen after the first job.
  const c = engine.submit(spec({ task: "third", expectedText: "Done" }));
  await engine.waitFor(c.id, 5000);
  assert.equal(engine.get(a.id)?.state, "completed");
  assert.equal(engine.get(b.id)?.state, "cancelled");
  assert.equal(engine.get(c.id)?.state, "completed");
  assert.deepEqual(
    driver.submitted.map((t) => t.split("Task: ")[1]),
    ["first", "third"],
  );
});

test("missing accessibility permission fails before anything is typed", async () => {
  const { engine, driver } = setup({ trusted: false });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "failed");
  assert.equal(done?.error, "accessibility_required");
  assert.equal(driver.submitted.length, 0);
});

test("an existing draft in Skydive is never overwritten", async () => {
  const { engine, driver } = setup({ draft: true });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.error, "existing_draft");
  assert.equal(driver.submitted.length, 0);
});

test("an unknown target app fails with a hint", async () => {
  const { engine } = setup();
  const done = await engine.waitFor(engine.submit(spec({ app: "Nope" })).id, 5000);
  assert.equal(done?.error, "open_one_target_app_first");
  assert.match(view(done!).next, /skydive_apps/);
});

test("pending approval asks the approver; a no rejects without typing", async () => {
  const asked: string[] = [];
  const { engine, driver } = setup({}, {
    approver: async (r) => {
      asked.push(r.task);
      return { approved: false, via: "test" };
    },
  });
  const done = await engine.waitFor(
    engine.submit(spec({ approval: { required: true, reasons: ["sends"], status: "pending" } })).id,
    5000,
  );
  assert.equal(done?.state, "rejected");
  assert.equal(done?.error, "approval_declined");
  assert.deepEqual(asked, ["Calculate 37 times 17"]);
  assert.equal(driver.submitted.length, 0);
});

test("approved tasks run and tell Skydive the user approved", async () => {
  const { engine, driver } = setup({}, { approver: async () => ({ approved: true, via: "test" }) });
  const done = await engine.waitFor(
    engine.submit(spec({ approval: { required: true, reasons: ["sends"], status: "pending" } })).id,
    5000,
  );
  assert.equal(done?.state, "completed");
  assert.match(driver.submitted[0], /The user approved this task\./);
});

test("a job waits while another client holds the desktop, then runs", async () => {
  const lockFile = join(tmp(), "shared.lock");
  const other = new DesktopLock(lockFile);
  // Pretend the parent process (alive) is another client.
  const { writeFileSync } = await import("node:fs");
  writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, job: "other", client: "codex", since: "x" }));
  const { engine } = setup({}, { lockFile });
  const job = engine.submit(spec());
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(engine.get(job.id)?.state, "waiting_for_desktop");
  other.forceRelease();
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(existsSync(lockFile), false, "lock released after the job");
});

test("a lock held too long fails as desktop_busy", async () => {
  const lockFile = join(tmp(), "busy.lock");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, job: "other", client: "codex", since: "x" }));
  const { engine } = setup({}, { lockFile });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "failed");
  assert.equal(done?.error, "desktop_busy");
});

test("screenshots and the journal are written", async () => {
  const { engine, dir } = setup();
  const done = await engine.waitFor(engine.submit(spec({ screenshot: true })).id, 5000);
  assert.ok(done?.screenshotPath && existsSync(done.screenshotPath));
  const lines = readFileSync(join(dir, "jobs.jsonl"), "utf8").trim().split("\n");
  assert.equal(JSON.parse(lines[0]).state, "completed");
});

test("a job excused as a simulator does not run once the window shows a real phone", async () => {
  const { engine, driver } = setup({ realPhone: true });
  const job = engine.submit(spec({ app: "Simulator", task: "Tap Create account", expectedText: undefined, simulated: true }));
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.error, "simulator_changed");
  assert.equal(driver.submitted.length, 0);
});

test("shutdown stops the running task and drops the queue", async () => {
  const { engine, driver } = setup({ outcome: "stall" });
  const a = engine.submit(spec({ timeoutSeconds: 30 }));
  const b = engine.submit(spec({ task: "second", timeoutSeconds: 30 }));
  await new Promise((r) => setTimeout(r, 200));
  await engine.shutdown();
  assert.equal(engine.get(a.id)?.state, "cancelled");
  assert.equal(engine.get(b.id)?.state, "cancelled");
  assert.equal(driver.stops, 1);
  assert.equal(driver.submitted.length, 1);
});
