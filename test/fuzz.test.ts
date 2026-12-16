/**
 * Fuzzing. Random jobs meet a Skydive that fails at random moments, and rules that must hold whatever
 * happens are checked afterwards. Every case prints its seed: FUZZ_SEED=<n> FUZZ_RUNS=1 npm test replays it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MockDriver, type MockOutcome } from "../src/driver/mock.js";
import { Engine, TERMINAL, view, type Job } from "../src/engine.js";
import { createHttpServer, loadOrCreateToken } from "../src/http.js";
import { DesktopLock } from "../src/lock.js";
import { assessRisk, needsApproval, oneLine, wrapTask } from "../src/policy.js";
import { DriverError, type SkydiveState, type TargetQuery } from "../src/types.js";
import { spec, tmp } from "./helpers.js";

const RUNS = Number(process.env.FUZZ_RUNS ?? 250);
const SEED = Number(process.env.FUZZ_SEED ?? 1);

/** Small seeded generator (mulberry32), so a failure can be replayed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p, pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] };
}
type Rng = ReturnType<typeof rng>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock, plus a microphone, a Skydive that may not be running yet, and helpers that crash. */
class Faulty extends MockDriver {
  mic = false;
  running: boolean;
  statusFaults = 0;
  overlaps = 0;
  /** Typed, not sent, and Skydive keeps putting it back when it is cleared. */
  stuck = false;
  private inside = 0;
  /** The mock sends through draft(), but the real helper only reports draft_changed from draft itself. */
  private sending = false;
  constructor(
    private r: Rng,
    private p: number,
    outcome: MockOutcome,
    workMs: number,
  ) {
    super({ outcome, workMs, returnMs: r.int(60), startMs: r.int(120), earlyStopMs: r.chance(0.5) ? r.int(80) : 0 });
    this.running = r.chance(0.6);
  }
  override async status(): Promise<SkydiveState> {
    const s = await super.status();
    if (this.r.chance(this.p / 8)) {
      this.statusFaults++;
      throw new DriverError(this.r.pick(["helper_timeout", "helper_failed"]));
    }
    return this.running ? { ...s, voice: this.mic, draft: s.draft || this.stuck } : { ...s, running: false, open: false, working: false, pid: undefined };
  }
  override async draft(q: { text: string; targetPid: number }) {
    this.running = true;
    if (++this.inside > 1) this.overlaps++;
    try {
      await sleep(this.r.int(15));
      const res = await super.draft(q);
      if (this.r.chance(this.p / 3)) throw new DriverError("helper_timeout"); // typed, then the helper died
      if (!this.sending && this.r.chance(this.p / 3)) {
        await sleep(this.r.int(80)); // a person was quicker than the second look at the field
        if (!(await super.status()).draft) throw new DriverError("draft_changed");
      }
      return res;
    } finally {
      this.inside--;
    }
  }
  override async send(q: { text: string; targetPid: number; signal?: AbortSignal }) {
    this.running = true;
    this.mic = true;
    await sleep(this.r.int(30));
    if (q.signal?.aborted) {
      this.mic = false;
      throw new DriverError("interrupted_before_return");
    }
    if (this.r.chance(this.p / 2)) throw new DriverError("helper_timeout"); // killed with the microphone on
    this.mic = false;
    if (this.r.chance(this.p / 4)) {
      this.stuck = this.r.chance(0.5);
      throw new DriverError("helper_failed"); // killed between typing and Return
    }
    if (this.r.chance(this.p / 3)) throw new DriverError(this.r.pick(["keys_not_accepted", "text_mismatch", "voice_unavailable"]));
    this.sending = true;
    const res = await super.send(q).finally(() => (this.sending = false));
    if (this.r.chance(this.p / 3)) throw new DriverError("return_unconfirmed");
    return res;
  }
  override async target(q: TargetQuery) {
    if (!q.activate && this.r.chance(this.p / 2)) throw new DriverError(this.r.pick(["helper_timeout", "open_one_target_app_first"]));
    return super.target(q);
  }
  override async stop() {
    this.mic = false;
    return super.stop();
  }
  override async clearDraft() {
    return this.stuck ? false : super.clearDraft();
  }
  /** The truth, without faults. */
  async truth() {
    const s = await super.status();
    return { working: s.working, draft: s.draft || this.stuck, mic: this.mic };
  }
}

async function engineCase(seed: number): Promise<string[]> {
  const r = rng(seed);
  const broken: string[] = [];
  const auto = r.chance(0.5);
  // In auto mode the helper has seen Return go through, so "nobody pressed it" cannot happen there.
  const outcome = r.pick<MockOutcome>(["success", "success", "no_text", "stall", "never_start", auto ? "stall" : "no_return", "paused", "waiting"]);
  const dir = tmp();
  const lockFile = join(dir, "desktop.lock");
  const driver = new Faulty(r, r.pick([0, 0.2, 0.5]), outcome, 40 + r.int(200));
  const engine = new Engine({
    driver,
    lock: new DesktopLock(lockFile),
    approver: async () => (await sleep(r.int(40)), { approved: r.chance(0.5), via: "fuzz" }),
    start: () => (auto ? "auto" : "return"),
    openTaskMs: 150,
    busyWaitMs: 100,
    pollMs: 10,
    settleMs: 60,
    returnWaitMs: 250,
    startGraceMs: 200,
    lockWaitMs: 1500,
    journal: join(dir, "jobs.jsonl"),
    shotsDir: join(dir, "shots"),
  });
  const jobs: Job[] = [];
  for (let i = 0, n = 1 + r.int(3); i < n; i++) {
    const required = r.chance(0.3);
    jobs.push(
      engine.submit(
        spec({
          app: r.pick(["Calculator", "Figma", "Simulator", "Nope"]),
          expectedText: r.chance(0.5) ? `text ${seed}.${i}` : undefined,
          timeoutSeconds: r.pick([0.15, 1]),
          screenshot: r.chance(0.3),
          approval: { required, reasons: [], status: required ? "pending" : "not_needed" },
        }),
      ),
    );
    if (r.chance(0.35)) setTimeout(() => engine.cancel(jobs[i].id), r.int(400));
  }
  for (const j of jobs) {
    const done = await engine.waitFor(j.id, 12_000);
    if (!done || !TERMINAL.has(done.state)) broken.push(`job never ended (${j.state})`);
  }
  const last = jobs.at(-1)!;
  const truth = await driver.truth();
  const ended = jobs.map((j) => `${j.state}/${j.error ?? ""}`).join(" ");
  if (truth.mic) broken.push(`microphone left on: ${ended}`);
  if (truth.working && last.state !== "uncertain" && !last.warning) broken.push(`Skydive still working and nobody was told: ${ended}`);
  if (truth.draft && !jobs.some((j) => j.warning || j.state === "uncertain")) broken.push(`text left in the field and nobody was told: ${ended}`);
  if (driver.stuck && !jobs.some((j) => /Skydive field/.test(j.warning ?? ""))) broken.push(`stuck text not named: ${ended}`);
  if (existsSync(lockFile)) broken.push(`desktop still locked: ${ended}`);
  if (driver.overlaps) broken.push("two tasks at once");
  for (const j of jobs) {
    if (j.events.filter((e) => TERMINAL.has(e.state)).length !== 1) broken.push("not exactly one ending");
    if (j.state === "rejected" && j.submittedAt) broken.push("a declined task ran");
    if (j.state === "completed" && j.verified === true && !j.evidence.expectedTextFound) broken.push("verified without evidence");
    if (!view(j).next) broken.push("no next step");
  }
  const lines = readFileSync(join(dir, "jobs.jsonl"), "utf8").trim().split("\n");
  if (lines.length !== jobs.length) broken.push("journal does not match the jobs");
  return broken.map((b) => `seed ${seed} (${outcome}, ${auto ? "auto" : "return"}, ${driver.statusFaults} status faults): ${b}`);
}

test(`fuzz: the engine keeps its promises while Skydive misbehaves (${RUNS} runs)`, async () => {
  const broken: string[] = [];
  for (let i = 0; i < RUNS; i += 50)
    broken.push(...(await Promise.all(Array.from({ length: Math.min(50, RUNS - i) }, (_, k) => engineCase(SEED + i + k)))).flat());
  assert.equal(broken.length, 0, `${broken.length} broken promises\n${broken.slice(0, 25).join("\n")}`);
});

// --- policy ---------------------------------------------------------------------------------

const SECRET = ["password", "passcode", "api key", "private key", "card number", "credit card", "recovery phrase", "비밀번호", "인증 코드", "카드 번호", "4242 4242 4242 4242", "5555-5555-5555-4444"];
const RISKY = ["send", "delete", "remove", "publish", "upload", "share", "submit", "purchase", "pay", "subscribe", "transfer", "erase", "reset", "invite", "resend", "refund", "삭제", "결제", "전송", "게시", "지워줘", "보낼 것", "설정 변경"];
const inflect = (w: string): string[] => {
  if (!/^[a-z]+$/.test(w)) return [w];
  const stem = w.replace(/e$/, ""), doubled = /(submit|transfer|reset)$/.test(w) ? w + w.at(-1) : stem;
  return [w, w.endsWith("sh") ? w + "es" : w + "s", doubled + "ing"];
};
/** The same words as a program or a screen could hand them over. */
const disguise = (r: Rng, s: string): string =>
  r.pick([
    (x: string) => x,
    (x: string) => x.toUpperCase(),
    (x: string) => x.normalize("NFD"),
    (x: string) => [...x].join(r.pick(["\u200b", "\u200d", "\u00ad", "\ufeff"])),
    (x: string) => [...x.normalize("NFD")].join("\u200b"),
    (x: string) => `item\u200b${x}\u200bitem`,
    (x: string) => x.replace(/[a-z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)),
    (x: string) => x.replace(/ /g, r.pick(["\n", "\t", "\u00a0", "  "])),
  ])(s);

test("fuzz: secrets stay blocked and risky work stays risky, however it is written", () => {
  const missed = new Set<string>();
  for (let i = 0; i < 4000; i++) {
    const r = rng(SEED * 7919 + i);
    const secret = r.pick(SECRET), verb = r.pick(inflect(r.pick(RISKY)));
    const plural = /[a-z]$/.test(secret) && r.chance(0.4) ? secret + "s" : secret;
    for (const [word, want] of [[plural, "blocked"], [verb, "risky"]] as const) {
      const got = assessRisk(oneLine(`In the window, ${disguise(r, word)} for the item`)).level;
      if (got !== want) missed.add(`${JSON.stringify(word)} read as ${got}`);
    }
  }
  assert.equal(missed.size, 0, [...missed].slice(0, 40).join("\n"));
});

test("fuzz: any text becomes one line behind the scope preamble", () => {
  for (let i = 0; i < 4000; i++) {
    const r = rng(SEED * 104729 + i);
    const text = Array.from({ length: r.int(80) }, () => String.fromCodePoint(r.pick([r.int(0x80), r.int(0x2100), 0xac00 + r.int(11172), 0x1f300 + r.int(500), 10, 13, 0x2028, 0x85]))).join("");
    const line = oneLine(text);
    assert.ok(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(line), `control character in ${JSON.stringify(line)}`);
    assert.equal(oneLine(line), line);
    const wrapped = wrapTask(text, "Mail", false);
    assert.ok(wrapped.indexOf("Do not send messages") < wrapped.indexOf("Task:"), wrapped);
    assert.equal(needsApproval("always", assessRisk(line), false, "Mail", []), true, line);
  }
});

// --- HTTP -----------------------------------------------------------------------------------

test("fuzz: HTTP answers every odd request without crashing, hanging or letting a stranger in", async () => {
  const dir = tmp();
  const driver = new MockDriver({ workMs: 20 });
  const engine = new Engine({ driver, lock: new DesktopLock(join(dir, "l")), approver: async () => ({ approved: false, via: "fuzz" }), pollMs: 10, settleMs: 20 });
  const config = { origin: "http" as const, approvalMode: "always" as const, maxWaitSeconds: 1, defaultTimeoutSeconds: 5, screenshotDefault: false };
  const server = createHttpServer(engine, config, { host: "127.0.0.1", port: 0, token: "right", allowedHosts: [] });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    for (let i = 0; i < 400; i++) {
      const r = rng(SEED * 15485863 + i);
      const junk = () => r.pick<unknown>([null, 0, -1, 1e308, "", "x".repeat(2000), "Infinity", [], {}, { a: 1 }, true, "send it", "\u0000", "Calculator"]);
      const method = r.pick(["GET", "POST", "PUT", "DELETE"]);
      const path = r.pick(["/v1/jobs", "/v1/status", "/v1/apps", "/mcp", "/v1/jobs/sky_00", "/v1/jobs/sky_zz/cancel", "//", "/%", "/v1/jobs?limit=-9&wait=1e9", "/v1/jobs/../../token"]);
      const body = r.pick([JSON.stringify(junk()), JSON.stringify({ task: junk(), app: junk(), timeout_seconds: junk(), wait_seconds: junk(), expected_text: junk() }), "{", "[[[", "\u0000"]);
      const auth = r.pick(["Bearer right", "Bearer wrong", "Bearer ", "", "right"]);
      const res = await fetch(base + path, { method, body: method === "GET" ? undefined : body, headers: auth ? { authorization: auth, "content-type": "application/json" } : {}, signal: AbortSignal.timeout(5000) });
      await res.arrayBuffer();
      assert.ok(res.status < 500, `${method} ${path} ${body} gave ${res.status}`);
      // "//" is not a URL at all, so it is turned away before the token is looked at.
      if (auth !== "Bearer right") assert.equal(res.status, path === "//" ? 400 : 401, `${method} ${path} let ${JSON.stringify(auth)} in`);
    }
    assert.equal(driver.submitted.length, 0, "nothing ran without approval");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("an empty token file does not open the door", async () => {
  const file = join(tmp(), "token");
  writeFileSync(file, "\n");
  assert.match(loadOrCreateToken(file), /^skt_.{20,}/);
});
