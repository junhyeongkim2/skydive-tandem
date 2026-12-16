import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setStartMode, startMode } from "../src/config.js";
import { view } from "../src/engine.js";
import { DriverError } from "../src/types.js";
import { setup, spec } from "./helpers.js";

test("auto: a task completes without anyone pressing Return", async () => {
  const { engine } = setup({}, { start: "auto" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.verified, true);
  assert.equal(done?.evidence.delivery, "sent");
  assert.equal(done?.events.some((e) => e.state === "awaiting_return"), false);
});

test("auto: risky tasks still wait for approval and a decline sends nothing", async () => {
  const { engine, driver } = setup({}, { start: "auto", approver: async () => ({ approved: false, via: "test" }) });
  const job = engine.submit(spec({ approval: { required: true, reasons: ["sends"], status: "pending" } }));
  const done = await engine.waitFor(job.id, 5000);
  assert.equal(done?.state, "rejected");
  assert.equal(driver.submitted.length, 0);
});

test("auto: a send that may have gone through is uncertain, and Skydive is stopped", async () => {
  const { engine, driver } = setup({}, { start: "auto" });
  let stopped = 0;
  driver.send = async () => {
    throw new DriverError("return_unconfirmed");
  };
  driver.stop = async () => (stopped++, true);
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "uncertain");
  assert.equal(stopped, 1);
  assert.match(view(done!).next, /Do not resubmit blindly/);
});

test("auto: a task Skydive never took is failed, with a way out", async () => {
  const { engine, driver } = setup({}, { start: "auto" });
  driver.send = async () => {
    throw new DriverError("keys_not_accepted");
  };
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "failed");
  assert.match(view(done!).next, /nothing ran/);
});

test("a task Skydive paused halfway is not reported as completed", async () => {
  const { engine } = setup({ outcome: "paused" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "failed");
  assert.equal(done?.error, "skydive_paused");
  assert.equal(done?.evidence.skydiveRecord, "done (paused)");
});

test("idle with an open task is uncertain: Skydive may be asking something", async () => {
  const { engine } = setup({ outcome: "waiting" });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "uncertain");
  assert.equal(done?.error, "skydive_waiting");
});

test("without Skydive's task record the idle signal still ends the job", async () => {
  const { engine } = setup({ noRecords: true });
  const done = await engine.waitFor(engine.submit(spec()).id, 5000);
  assert.equal(done?.state, "completed");
  assert.equal(done?.evidence.skydiveRecord, undefined);
});

test("tasks start with a person's Return until the user chooses auto", () => {
  const before = { home: process.env.SKYDIVE_TANDEM_HOME, start: process.env.SKYDIVE_TANDEM_START };
  process.env.SKYDIVE_TANDEM_HOME = mkdtempSync(join(tmpdir(), "skt-config-"));
  delete process.env.SKYDIVE_TANDEM_START;
  try {
    assert.equal(startMode(), "return");
    setStartMode("auto");
    assert.equal(startMode(), "auto");
    process.env.SKYDIVE_TANDEM_START = "return";
    assert.equal(startMode(), "return");
  } finally {
    for (const [key, value] of [["SKYDIVE_TANDEM_HOME", before.home], ["SKYDIVE_TANDEM_START", before.start]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
