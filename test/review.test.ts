/** One test for every defect a review found before the first public release. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, question } from "../src/approval.js";
import { createHttpServer, currentToken } from "../src/http.js";
import { assessRisk } from "../src/policy.js";
import { createMcpServer } from "../src/server.js";
import { installSkill, ownerFrom, removeSkill, skillOwner, skillTargets } from "../src/setup.js";
import { DriverError } from "../src/types.js";
import { setup, spec, tmp } from "./helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await sleep(10);
  assert.ok(ok(), "did not happen in time");
};

test("Return pressed before the helper looked again counts as sent", async () => {
  const { driver, engine } = setup({ returnMs: 0 });
  const write = driver.draft.bind(driver);
  driver.draft = async (q) => {
    await write(q);
    await driver.status(); // the person is quick: the field is empty already
    throw new DriverError("draft_changed");
  };
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "completed");
  assert.equal(job.verified, true);
});

test("a composer hidden right after the text was written does not turn a sent task into a failure", async () => {
  const { driver, engine } = setup({ returnMs: 60 });
  const real = driver.status.bind(driver);
  const write = driver.draft.bind(driver);
  let hiddenUntil = 0;
  driver.status = async () => (Date.now() < hiddenUntil ? { ...(await real()), open: false, editor: false, draft: false, working: false } : real());
  driver.draft = async (q) => {
    await write(q);
    hiddenUntil = Date.now() + 40;
    throw new DriverError("draft_changed");
  };
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "completed");
});

test("a draft the person changed is not taken out of the field", async () => {
  const { driver, engine } = setup({ returnMs: 60_000 });
  const asked: unknown[] = [];
  driver.clearDraft = async (q?: { partial?: boolean }) => (asked.push(q?.partial), false);
  const job = engine.submit(spec());
  await until(() => job.state === "awaiting_return");
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.deepEqual(asked, [undefined]); // only the exact text
  assert.match(job.warning ?? "", /still text in the Skydive field/);
});

test("Return pressed at the moment of a cancel still gets the task stopped", async () => {
  const { driver, engine } = setup({ outcome: "stall", returnMs: 60_000 });
  driver.clearDraft = async () => {
    (driver as unknown as { returnAt: number }).returnAt = 0; // sent just before the field could be cleared
    await driver.status();
    return false;
  };
  const job = engine.submit(spec({ expectedText: undefined }));
  await until(() => job.state === "awaiting_return");
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "cancelled_while_running");
  assert.equal(job.stopped, true);
  assert.equal((await driver.status()).working, false);
});

test("a Skydive that restarted is not stopped: it may be working for the user", async () => {
  const { driver, engine } = setup({ returnMs: 60_000 });
  const real = driver.status.bind(driver);
  let restarted = false;
  driver.status = async () => (restarted ? { ...(await real()), pid: 999, draft: false, working: true, open: true } : real());
  let stops = 0;
  driver.stop = async () => (stops++, true);
  const job = engine.submit(spec());
  await until(() => job.state === "awaiting_return");
  restarted = true;
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "session_changed");
  assert.equal(stops, 0);
});

test("text that is not ours is named when a send fails", async () => {
  const { driver, engine } = setup({}, { start: "auto" });
  driver.send = async (q) => {
    (driver as unknown as { draft_: boolean }).draft_ = true;
    throw new DriverError("text_mismatch");
  };
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "text_mismatch");
  assert.match(job.warning ?? "", /still text in the Skydive field/);
});

test("the test key is taken back too when the helper dies right after typing it", async () => {
  const { driver, engine } = setup({}, { start: "auto" });
  const inner = driver as unknown as { draft_: boolean };
  driver.send = async () => {
    inner.draft_ = true;
    throw new DriverError("helper_failed");
  };
  driver.clearDraft = async (q?: { text: string }) => (q?.text === "a" ? ((inner.draft_ = false), true) : false);
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "uncertain");
  assert.doesNotMatch(job.warning ?? "", /still text/);
  assert.equal((await driver.status()).draft, false);
});

/** Skydive looks busy for a moment after its field was opened or closed, with no task at all. */
const busyFor = (driver: ReturnType<typeof setup>["driver"], from: () => number, ms: number) => {
  const real = driver.status.bind(driver);
  driver.status = async () => {
    const s = await real();
    return from() && Date.now() - from() < ms ? { ...s, working: true, draft: false } : s;
  };
};

test("a Skydive that only looks busy for a moment does not turn the job away", async () => {
  const { driver, engine } = setup();
  const start = Date.now();
  busyFor(driver, () => start, 200);
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "completed");
});

test("a Skydive that stays busy still turns the job away", async () => {
  const { driver, engine } = setup();
  const start = Date.now();
  busyFor(driver, () => start, 60_000);
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "skydive_busy");
});

test("looking busy is not a finished task: Skydive must have a record of it", async () => {
  const { driver, engine } = setup({ outcome: "never_start" }, { start: "auto" });
  let sent = 0;
  const send = driver.send.bind(driver);
  driver.send = async (q) => ((sent = Date.now()), send(q));
  busyFor(driver, () => sent, 150);
  const job = engine.submit(spec({ expectedText: undefined }));
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "uncertain");
  assert.equal(job.error, "never_started");
});

test("a task whose text was changed before Return is not called done", async () => {
  const { driver, engine } = setup({ workMs: 900, returnMs: 20 });
  driver.record = async () => ({ state: "none" });
  const job = engine.submit(spec({ expectedText: undefined }));
  await engine.waitFor(job.id, 5000);
  assert.equal(job.state, "uncertain");
  assert.match(job.warning ?? "", /its text was changed/);
});

test("a cancel while Skydive looks busy ends the job without touching the target app", async () => {
  const { driver, engine } = setup();
  const start = Date.now();
  busyFor(driver, () => start, 200);
  const target = driver.target.bind(driver);
  let activated = 0;
  driver.target = async (q) => (q.activate && activated++, target(q));
  const job = engine.submit(spec());
  await sleep(60);
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "cancelled_before_start");
  assert.equal(activated, 0);
});

test("text that Skydive puts back when it is stopped right away is taken out again", async () => {
  const { driver, engine } = setup({ outcome: "stall", earlyStopMs: 2000 }, { start: "auto" });
  const job = engine.submit(spec({ expectedText: undefined }));
  await until(() => job.evidence.workingSeen);
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "cancelled_while_running");
  assert.equal(job.warning, undefined);
  assert.equal((await driver.status()).draft, false);
});

test("a cancel after a false start still stops the task that comes late", async () => {
  const { driver, engine } = setup({ outcome: "stall" }, { start: "auto" });
  const real = driver.status.bind(driver);
  const send = driver.send.bind(driver);
  let sent = 0;
  driver.send = async (q) => ((sent = Date.now()), send(q));
  // Looks busy for 40 ms, then idle, and the task itself starts after 200 ms.
  const started = () => sent > 0 && Date.now() - sent > 200;
  driver.status = async () => {
    const s = await real();
    return sent && !started() ? { ...s, working: Date.now() - sent < 40 } : s;
  };
  driver.record = async () => ({ state: started() ? "running" : "none" });
  const job = engine.submit(spec({ expectedText: undefined }));
  await until(() => job.evidence.workingSeen && Date.now() - sent > 80);
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "cancelled_while_running");
  assert.equal((await real()).working, false);
});

test("a composer that vanished during a cancel does not hide a task that starts after all", async () => {
  const { driver, engine } = setup({ outcome: "stall", returnMs: 60_000 });
  const real = driver.status.bind(driver);
  let hidden = false;
  driver.status = async () => (hidden ? { ...(await real()), open: false, editor: false, draft: false } : real());
  driver.clearDraft = async () => {
    hidden = true;
    (driver as unknown as { returnAt: number }).returnAt = Date.now() + 60;
    return false;
  };
  const job = engine.submit(spec({ expectedText: undefined }));
  await until(() => job.state === "awaiting_return");
  engine.cancel(job.id);
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "cancelled_while_running");
  assert.equal((await real()).working, false);
});

test("a Skydive that restarted while it got the text is neither adopted nor stopped", async () => {
  const { driver, engine } = setup({ returnMs: 60_000 });
  const real = driver.status.bind(driver);
  let restarted = false, stops = 0, clears = 0;
  driver.status = async () => (restarted ? { ...(await real()), pid: 999, draft: false, working: true, open: true } : real());
  driver.stop = async () => (stops++, true);
  driver.clearDraft = async () => (clears++, true);
  driver.draft = async () => ((restarted = true), Promise.reject(new DriverError("draft_changed")));
  const job = engine.submit(spec());
  await engine.waitFor(job.id, 5000);
  assert.equal(job.error, "session_changed");
  assert.deepEqual([stops, clears], [0, 0]);
});

test("leaving waits for a task that starts late and stops it", async () => {
  const { driver, engine } = setup({ outcome: "stall", returnMs: 20 });
  const start = Date.now();
  const real = driver.status.bind(driver);
  let sentAt = 0;
  driver.status = async () => {
    const s = await real();
    if (s.working) sentAt ||= Date.now();
    return s.working && Date.now() - sentAt < 250 ? { ...s, working: false } : s;
  };
  const job = engine.submit(spec({ expectedText: undefined }));
  await until(() => job.state === "running");
  await engine.shutdown();
  assert.equal(job.error, "cancelled_while_running");
  assert.equal((await real()).working, false);
  assert.ok(Date.now() - start < 5000);
});

test("giving up on the call stops the job, because nobody knows its id", async () => {
  const { driver, engine } = setup({ outcome: "stall" });
  const server = createMcpServer(engine, { origin: "stdio", approvalMode: "risky", maxWaitSeconds: 5, defaultTimeoutSeconds: 60, screenshotDefault: false });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const gone = new AbortController();
  const call = client.callTool({ name: "skydive_run", arguments: { task: "Draw a circle", app: "Freeform" } }, undefined, { signal: gone.signal });
  call.catch(() => undefined);
  await until(() => engine.list(1)[0]?.state === "running");
  gone.abort();
  await until(() => engine.list(1)[0].state === "cancelled");
  assert.equal(driver.stops, 1);
});

test("typed card numbers are refused, other long numbers are not", () => {
  for (const t of ["Type 4242 4242 4242 4242 in the field", "Enter 5555-5555-5555-4444", "Type 4242 4242 4242 4242 12/29", "Type 12/29 4242 4242 4242 4242 123", "Type 5555\u20115555\u20115555\u20114444", "Type 378282246310005", "숫자 4242424242424242 입력"])
    assert.equal(assessRisk(t).level, "blocked", t);
  assert.equal(assessRisk("Open the page", "4242 4242 4242 4242").level, "blocked");
  assert.equal(assessRisk("Tap Log in", "Wrong password").level, "normal");
  for (const t of ["Type 1234567890123456", "Type 010-1234-5678", "Calculate 4242 times 4242", "Set the size to 1920 1080 60 30", "Type 0000000000000000", "Type 3.1415926535897932"])
    assert.equal(assessRisk(t).level, "normal", t);
});

test("everyday ways to say send, delete or change settings are asked about", () => {
  for (const t of ["Click Move to Trash", "Click Resend", "Click Move to Bin", "Forward this thread to Alex", "Forward this email to Kim", "Change the display settings", "Update my preferences", "Cancel and unsubscribe",
    "파일을 지워줘", "지운 다음 닫아", "메일을 보낼 것", "메시지 보냈는지 보고 다시 보내", "휴지통으로 옮겨", "설정을 바꿔", "회원 탈퇴 눌러"])
    assert.equal(assessRisk(t).level, "risky", t);
  for (const t of ["Press the forward button in the player", "Select the settings tab", "지도를 보여 줘", "지금 시간을 봐", "보기 메뉴를 열어"])
    assert.equal(assessRisk(t).level, "normal", t);
});

test("invisible characters between or inside words do not hide them", () => {
  for (const t of ["membership​password", "비밀번호".normalize("NFD").split("").join("​"), "pass​word"]) assert.equal(assessRisk(t).level, "blocked", JSON.stringify(t));
});

test("the question says when a picture of the whole screen leaves the Mac", () => {
  const req = { task: "Add 1 and 1", app: "Calculator", reasons: [], client: "muse" };
  assert.match(describe({ ...req, screenshot: true }), /screenshot of your WHOLE screen/);
  assert.match(question({ ...req, screenshot: true }), /screenshot of the whole screen/);
  assert.doesNotMatch(describe(req) + question(req), /screenshot/);
});

async function listen(approvalMode: "risky" | "never", token: string | (() => string)) {
  const asked: boolean[] = [];
  const { engine } = setup({}, { approver: async (r) => (asked.push(r.screenshot === true), { approved: false, via: "macos_dialog" }) });
  const server = createHttpServer(engine, { origin: "http", approvalMode, maxWaitSeconds: 5, defaultTimeoutSeconds: 5, screenshotDefault: false }, { host: "127.0.0.1", port: 0, token, allowedHosts: [] });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: object, bearer = "t") =>
    fetch(`${base}/v1/jobs`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify({ task: "Add 1 and 1", app: "Calculator", wait_seconds: 5, ...body }) });
  return { server, post, asked };
}

test("a remote caller that wants a screenshot is asked about, even when plain tasks are not", async () => {
  const { server, post, asked } = await listen("risky", "t");
  try {
    assert.equal((await (await post({})).json()).state, "completed");
    assert.deepEqual(asked, []);
    assert.equal((await (await post({ screenshot: true })).json()).state, "rejected");
    assert.deepEqual(asked, [true]);
  } finally {
    server.close();
  }
});

test("giving up on a call over HTTP stops its job and no other", async () => {
  const { driver, engine } = setup({ outcome: "stall" });
  const server = createHttpServer(engine, { origin: "http", approvalMode: "never", maxWaitSeconds: 5, defaultTimeoutSeconds: 60, screenshotDefault: false }, { host: "127.0.0.1", port: 0, token: "t", allowedHosts: [] });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  const client = new Client({ name: "test", version: "1" });
  const second = new Client({ name: "second", version: "1" }); // counts its requests from the same number
  try {
    await second.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: "Bearer t" } } }));
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: "Bearer t" } } }));
    const gone = new AbortController();
    client.callTool({ name: "skydive_run", arguments: { task: "Draw a circle", app: "Freeform" } }, undefined, { signal: gone.signal }).catch(() => undefined);
    await until(() => engine.list(1)[0]?.state === "running");
    const other = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } };
    const sent = await fetch(url, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(other) });
    assert.equal(sent.status, 202);
    await sleep(100);
    assert.equal(engine.list(1)[0].state, "running");
    second.callTool({ name: "skydive_run", arguments: { task: "Draw a square", app: "Freeform" } }).catch(() => undefined);
    await until(() => engine.list(5).length === 2);
    const job = (task: string) => engine.list(5).find((j) => j.task === task)!;
    gone.abort();
    let answered = "";
    client.onerror = (err) => (answered = /Request cancelled|-32800/.test(err.message) ? "Request cancelled" : answered);
    await until(() => job("Draw a circle").state === "cancelled");
    assert.equal(driver.stops, 1);
    await until(() => answered === "Request cancelled"); // the connection is free again
    await until(() => job("Draw a square").state === "running");
  } finally {
    await engine.shutdown();
    await second.close();
    await client.close();
    server.closeAllConnections();
    server.close();
  }
});

test("a rotated token works at once and the old one stops", async () => {
  const file = join(tmp(), "token");
  writeFileSync(file, "old\n");
  const { server, post } = await listen("never", () => currentToken(file));
  try {
    assert.equal((await post({}, "old")).status, 200);
    writeFileSync(file, "new\n");
    assert.equal((await post({}, "old")).status, 401);
    assert.equal((await post({}, "new")).status, 200);
    writeFileSync(file, "");
    assert.equal((await post({}, "new")).status, 401);
    assert.equal((await post({}, "")).status, 401);
  } finally {
    server.close();
  }
});

test("Ctrl-C on the HTTP server ends it cleanly", async () => {
  const home = tmp();
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "serve", "--http", "--port", "0"], { env: { ...process.env, HOME: home, SKYDIVE_TANDEM_DRIVER: "mock" }, stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  child.stderr.on("data", (d) => (said += d));
  await until(() => /Approval:/.test(said), 15_000);
  const code = await new Promise((r) => (child.once("exit", (c, s) => r(c ?? s)), child.kill("SIGINT")));
  assert.equal(code, 0); // our handler ran: without one the signal itself ends the process
});

test("setup leaves other people's skills and servers alone", () => {
  const root = tmp(), recipe = join(root, "recipe"), dir = join(root, "skills", "skydive-paint");
  mkdirSync(recipe);
  writeFileSync(join(recipe, "SKILL.md"), "ours");
  assert.equal(skillOwner(dir, recipe), "nobody");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "mine");
  assert.equal(skillOwner(dir, recipe), "other");
  writeFileSync(join(dir, "SKILL.md"), "ours");
  assert.equal(skillOwner(dir, recipe), "us");
  writeFileSync(join(dir, "SKILL.md"), "an older version of ours");
  writeFileSync(join(dir, ".skydive-tandem"), "");
  assert.equal(skillOwner(dir, recipe), "us");
});

test("only a server that runs the copy setup made is ours", () => {
  const cli = "/Users/you/.skydive-tandem/cli.js";
  assert.equal(ownerFrom(0, `skydive:\n  Type: stdio\n  Command: /opt/homebrew/bin/node\n  Args: ${cli} serve\n`, cli), "us");
  assert.equal(ownerFrom(0, "  args: /Volumes/x/tandem/cli.js serve", "/Volumes/x/tandem/cli.js"), "us");
  assert.equal(ownerFrom(0, "  args: /Users/you/skydive-tandem-fork/custom.js serve", cli), "other");
  assert.equal(ownerFrom(1, 'No MCP server named "skydive". Configured servers: a', cli), "nobody");
  assert.equal(ownerFrom(1, "Error: No MCP server named 'skydive' found.", cli), "nobody");
  // Claude Code shows the nearest scope. Setup writes to the user's, where somebody else's may be.
  assert.equal(ownerFrom(0, `skydive:\n  Scope: User config (available in all your projects)\n  Args: ${cli} serve\n`, cli), "us");
  assert.equal(ownerFrom(0, `skydive:\n  Scope: Local config (private to you in this project)\n  Args: ${cli} serve\n`, cli), "other");
  // A lookup that failed or took too long says nothing, so the server stays.
  assert.equal(ownerFrom(null, "", cli), "other");
  assert.equal(ownerFrom(1, "config is broken", cli), "other");
});

test("uninstall removes only the files setup made", () => {
  const root = tmp(), recipe = join(root, "recipe"), dir = join(root, "skills", "skydive-paint");
  mkdirSync(join(recipe, "scripts"), { recursive: true });
  writeFileSync(join(recipe, "SKILL.md"), "ours");
  writeFileSync(join(recipe, "scripts", "a.sh"), "ours");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "mine");
  writeFileSync(join(dir, "notes.md"), "mine too");
  assert.equal(removeSkill(dir), false); // not made by setup
  installSkill(recipe, dir);
  installSkill(recipe, dir); // again, as an update: the backup stays the person's text
  assert.equal(readFileSync(join(dir, "SKILL.md.bak"), "utf8"), "mine");
  assert.equal(removeSkill(dir), true);
  assert.deepEqual(readdirSync(dir).sort(), ["SKILL.md.bak", "notes.md"]);
  const fresh = join(root, "skills", "fresh");
  installSkill(recipe, fresh);
  removeSkill(fresh);
  assert.equal(existsSync(fresh), false);
  // Text of ours that the person changed: kept by an update and by uninstall.
  installSkill(recipe, fresh);
  writeFileSync(join(fresh, "SKILL.md"), "ours, with my notes");
  writeFileSync(join(recipe, "SKILL.md"), "ours, version 2");
  installSkill(recipe, fresh);
  assert.equal(readFileSync(join(fresh, "SKILL.md"), "utf8"), "ours, version 2");
  assert.equal(readFileSync(join(fresh, "SKILL.md.bak"), "utf8"), "ours, with my notes");
  writeFileSync(join(fresh, "SKILL.md"), "changed again");
  removeSkill(fresh);
  assert.deepEqual(readdirSync(fresh).sort(), ["SKILL.md", "SKILL.md.bak"]);
  assert.equal(existsSync(join(root, "skills")), true);
});

test("--no-claude and --no-codex also keep their skill folders out", () => {
  const home = tmp();
  for (const d of [".claude", ".codex"]) mkdirSync(join(home, d));
  const found = { claude: true, codex: true };
  assert.deepEqual(skillTargets({ claude: true, codex: true }, found, home), [join(home, ".claude", "skills"), join(home, ".agents", "skills")]);
  assert.deepEqual(skillTargets({ claude: false, codex: true }, found, home), [join(home, ".agents", "skills")]);
  assert.deepEqual(skillTargets({ claude: false, codex: false }, found, home), []);
});
