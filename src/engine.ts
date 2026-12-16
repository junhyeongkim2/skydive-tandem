/**
 * The job engine: a queue in front of one desktop.
 *
 * Every task becomes a job with an id. Jobs run one at a time, across every client on this
 * Mac (see lock.ts). A job moves through these states:
 *
 *   queued → awaiting_approval → waiting_for_desktop → submitting → awaiting_return → running → verifying
 *
 * and ends in exactly one of:
 *
 *   completed   Skydive worked and went idle. `verified` says whether expected text showed up.
 *   failed      A check failed before or while running (the reason is in `error`).
 *   timeout     The time limit passed. The bridge pressed Stop.
 *   cancelled   Someone cancelled the job. If it was running, the bridge pressed Stop.
 *   uncertain   The bridge cannot tell whether Skydive received the task. Look before retrying.
 *   rejected    The task was refused by policy or a human declined it.
 *
 * Starting: in "return" mode the bridge writes the task into Skydive's field and a person presses
 * Return. In "auto" mode, which the user turns on, the bridge sends it too and there is no
 * awaiting_return. Approval for risky tasks is the same in both.
 *
 * Completion detection: Skydive's Stop command is enabled while it runs. The engine polls that,
 * requires it to have been seen at least once, and waits for it to stay idle for a settle period.
 * Then it asks Skydive's own task record whether the task was finished, paused or is still open.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DesktopLock } from "./lock.js";
import { wrapTask } from "./policy.js";
import { DriverError, type DraftResult, type SkydiveDriver, type SkydiveState, type StartMode, type TargetInfo } from "./types.js";

export type JobState =
  | "queued"
  | "awaiting_approval"
  | "waiting_for_desktop"
  | "submitting"
  | "awaiting_return"
  | "running"
  | "verifying"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled"
  | "uncertain"
  | "rejected";

export const TERMINAL: ReadonlySet<JobState> = new Set([
  "completed",
  "failed",
  "timeout",
  "cancelled",
  "uncertain",
  "rejected",
]);

export interface ApprovalPlan {
  required: boolean;
  reasons: string[];
  /** not_needed, pending (engine asks with the native dialog), approved, declined. */
  status: "not_needed" | "pending" | "approved" | "declined";
  via?: string;
}

export interface JobSpec {
  task: string;
  /** Bundle id or app name of the app Skydive should work in. */
  app: string;
  expectedText?: string;
  timeoutSeconds: number;
  screenshot: boolean;
  /** Who asked: claude-code, codex, http, ... */
  client: string;
  approval: ApprovalPlan;
  /** Runs without asking because the target is a simulated phone. Checked again before it starts. */
  simulated?: boolean;
}

export interface JobEvent {
  at: string;
  state: JobState;
  note?: string;
}

export interface Job extends JobSpec {
  id: string;
  state: JobState;
  createdAt: number;
  startedAt?: number;
  submittedAt?: number;
  endedAt?: number;
  prompt?: string;
  target?: TargetInfo;
  verified: boolean | null;
  error?: string;
  warning?: string;
  stopped?: boolean;
  screenshotPath?: string;
  evidence: {
    /** awaiting_return, then sent once Skydive took the task. */
    delivery?: string;
    /** Auto start: how long the microphone was on. */
    micMs?: number;
    /** How Skydive filed the task: done, or done (paused). */
    skydiveRecord?: string;
    workingSeen: boolean;
    workingMs: number;
    settledMs?: number;
    expectedTextFound?: boolean;
  };
  events: JobEvent[];
}

export type Approver = (req: {
  task: string;
  app: string;
  reasons: string[];
  client: string;
  /** The caller gets a picture of the whole screen afterwards. */
  screenshot?: boolean;
}) => Promise<{ approved: boolean; via: string }>;

export interface EngineOptions {
  driver: SkydiveDriver;
  lock: DesktopLock;
  /** Asks a human for jobs whose approval is still pending when they start. */
  approver?: Approver;
  /** Read at the start of every job, so a change applies without restarting the client. */
  start?: () => StartMode;
  /** How long Skydive may sit idle while its own record says the task is still open. */
  openTaskMs?: number;
  /** How long a Skydive that looks busy may take to become idle before a job gives up on it. */
  busyWaitMs?: number;
  pollMs?: number;
  /** How long Skydive must stay idle after working before the job counts as finished. */
  settleMs?: number;
  /** How long to wait for a person to press Return in Skydive. */
  returnWaitMs?: number;
  /** How long to wait for Skydive to start working after Return. */
  startGraceMs?: number;
  /** How long a job may wait for another client to free the desktop. */
  lockWaitMs?: number;
  journal?: string;
  shotsDir?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The helper died or hung. That says nothing about Skydive, which may well be working. */
/** The helper types and deletes this before a task, to see that the field takes keys. */
const TEST_KEY = "a";

const BLIND: ReadonlySet<string> = new Set(["helper_timeout", "helper_failed"]);
const isBlind = (err: unknown) => err instanceof DriverError && BLIND.has(err.code);
const LOOKS = 5;

class Fail extends Error {
  constructor(
    public readonly state: JobState,
    public readonly code: string,
    public readonly warning?: string,
  ) {
    super(code);
  }
}

export class Engine {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: string[] = [];
  private readonly aborts = new Map<string, AbortController>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private busy = false;
  readonly opts: Required<Omit<EngineOptions, "approver" | "journal" | "shotsDir">> &
    Pick<EngineOptions, "approver" | "journal" | "shotsDir">;

  constructor(opts: EngineOptions) {
    this.opts = {
      start: () => "return",
      openTaskMs: 12_000,
      busyWaitMs: 8000,
      pollMs: 250,
      settleMs: 1500,
      returnWaitMs: 10 * 60_000,
      startGraceMs: 10_000,
      lockWaitMs: 10 * 60_000,
      ...opts,
    };
  }

  get driver() {
    return this.opts.driver;
  }

  submit(spec: JobSpec): Job {
    const job: Job = {
      ...spec,
      id: "sky_" + randomBytes(5).toString("hex"),
      state: "queued",
      createdAt: Date.now(),
      verified: null,
      evidence: { workingSeen: false, workingMs: 0 },
      events: [],
    };
    this.jobs.set(job.id, job);
    this.record(job, "queued");
    if (spec.approval.status === "declined") {
      this.finish(job, "rejected", "approval_declined");
      return job;
    }
    this.queue.push(job.id);
    this.aborts.set(job.id, new AbortController());
    void this.pump();
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(limit = 20): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  /** Cancel a queued or running job. Returns false for unknown or finished jobs. */
  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || TERMINAL.has(job.state)) return false;
    const i = this.queue.indexOf(id);
    if (i >= 0 && job.state === "queued") {
      this.queue.splice(i, 1);
      this.finish(job, "cancelled", "cancelled_before_start");
      return true;
    }
    this.aborts.get(id)?.abort();
    return true;
  }

  /** Cancel everything and stay until Skydive stopped. A task that was just sent may only start within `startGraceMs`. */
  async shutdown(ms = this.opts.startGraceMs + 4 * this.opts.settleMs + 8000): Promise<void> {
    const open = [...this.jobs.values()].filter((j) => !TERMINAL.has(j.state)).map((j) => j.id);
    for (const id of open.reverse()) this.cancel(id);
    await Promise.all(open.map((id) => this.waitFor(id, ms)));
  }

  /** Resolve when the job ends or after `ms`, whichever is first. */
  async waitFor(id: string, ms: number): Promise<Job | undefined> {
    const job = this.jobs.get(id);
    if (!job || TERMINAL.has(job.state) || ms <= 0) return job;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      set.add(done);
    });
    return this.jobs.get(id);
  }

  private record(job: Job, state: JobState, note?: string) {
    job.state = state;
    job.events.push({ at: new Date().toISOString(), state, note });
  }

  private finish(job: Job, state: JobState, error?: string, warning?: string) {
    if (TERMINAL.has(job.state)) return;
    job.endedAt = Date.now();
    if (error) job.error = error;
    if (warning) job.warning = warning;
    this.record(job, state, error);
    this.aborts.delete(job.id);
    if (this.opts.journal) {
      try {
        mkdirSync(dirname(this.opts.journal), { recursive: true });
        appendFileSync(this.opts.journal, JSON.stringify(view(job)) + "\n", { mode: 0o600 });
      } catch {
        /* the journal is best effort */
      }
    }
    for (const w of [...(this.waiters.get(job.id) ?? [])]) w();
    this.waiters.delete(job.id);
  }

  private async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!;
        const job = this.jobs.get(id);
        if (!job || TERMINAL.has(job.state)) continue;
        await this.run(job);
      }
    } finally {
      this.busy = false;
    }
  }

  private async run(job: Job) {
    const signal = this.aborts.get(job.id)?.signal ?? new AbortController().signal;
    const { driver, lock } = this.opts;
    let locked = false;
    let skydivePid: number | undefined;
    let wasOpen = true;
    let hadPid: number | undefined;
    // The job is finished only after cleanup, so a waiter never sees a result without its screenshot.
    let outcome: [JobState, string?, string?] = ["failed", "internal_error"];
    /** From here on Skydive may hold the task, so a blind moment is not a plain failure. */
    let handing = false;
    job.startedAt = Date.now();
    try {
      // 1. Human approval, when it was not already given through the MCP client.
      if (job.approval.required && job.approval.status === "pending") {
        this.record(job, "awaiting_approval");
        if (!this.opts.approver) throw new Fail("rejected", "no_way_to_ask_for_approval");
        const answer = await this.opts.approver({
          task: job.task,
          app: job.app,
          reasons: job.approval.reasons,
          client: job.client,
          screenshot: job.screenshot,
        });
        job.approval.via = answer.via;
        job.approval.status = answer.approved ? "approved" : "declined";
        if (!answer.approved) throw new Fail("rejected", "approval_declined");
        if (signal.aborted) throw new Fail("cancelled", "cancelled_before_start");
      }

      // 2. The desktop: one Skydive task at a time across all clients.
      this.record(job, "waiting_for_desktop");
      const waitStart = Date.now();
      while (!lock.tryAcquire(job.id, job.client)) {
        if (signal.aborted) throw new Fail("cancelled", "cancelled_before_start");
        if (Date.now() - waitStart > this.opts.lockWaitMs) {
          const holder = lock.read();
          throw new Fail("failed", "desktop_busy", holder ? `Another client (${holder.client}) holds the desktop.` : undefined);
        }
        await sleep(500);
      }
      locked = true;

      // 3. Preflight: permissions, idle panel, target app.
      let st = await this.look();
      // Skydive looks busy for a few seconds after its field was opened or closed, with no task at all.
      for (const end = Date.now() + this.opts.busyWaitMs; st.working && !st.voice && !signal.aborted && Date.now() < end; st = await this.look())
        await sleep(this.opts.pollMs);
      if (signal.aborted) throw new Fail("cancelled", "cancelled_before_start");
      if (!st.trusted) throw new Fail("failed", "accessibility_required");
      if (!st.installed) throw new Fail("failed", "skydive_not_installed");
      if (st.working || st.voice) throw new Fail("failed", "skydive_busy", "Skydive is already working on something.");
      if (st.draft) throw new Fail("failed", "existing_draft", "Clear the text in the Skydive field first.");
      if (job.simulated && job.approval.status !== "approved" && !(await driver.simulator(job.app)))
        throw new Fail("failed", "simulator_changed", "The window no longer shows a simulated phone.");
      wasOpen = st.open;
      hadPid = st.pid;
      const target = await driver.target({ app: job.app, activate: true, expected: job.expectedText });
      job.target = target;
      if (job.expectedText && target.match) throw new Fail("failed", "expected_text_already_present");
      if (signal.aborted) throw new Fail("cancelled", "cancelled_before_start");

      // 4. Hand over the task: send it, or write it and wait for a person to press Return.
      job.prompt = wrapTask(job.task, target.name, job.approval.status === "approved", job.simulated);
      this.record(job, "submitting");
      const handedOver = Date.now();
      handing = true;
      if (this.opts.start() === "auto") {
        const sent = await this.send(job, target.pid, signal, st.pid);
        skydivePid = sent.pid;
        job.evidence.micMs = sent.micMs;
      } else {
        const sent = await this.draft(job, target.pid, st.pid);
        job.evidence.delivery = sent.delivery;
        skydivePid = sent.pid;
        this.record(job, "awaiting_return");
        await this.awaitReturn(job, sent.pid, signal);
      }
      job.submittedAt = Date.now();
      job.evidence.delivery = "sent";
      this.record(job, "running");

      // 5. Watch until done, stopped or timed out.
      await this.monitor(job, skydivePid, signal, handedOver);

      // 6. Verify.
      {
        this.record(job, "verifying");
        if (job.expectedText) {
          let found = false;
          for (let i = 0; i < 6 && !found; i++) {
            if (i) await sleep(400);
            // The window may be gone or unreadable by now. The task itself is over either way.
            found = await driver.target({ app: job.app, pid: target.pid, expected: job.expectedText }).then((t) => t.match === true, () => false);
          }
          job.evidence.expectedTextFound = found;
          job.verified = found;
        }
        outcome = ["completed", undefined, job.verified === false ? "Skydive finished but the expected text is not visible." : undefined];
      }
    } catch (err) {
      if (err instanceof Fail) outcome = [err.state, err.code, err.warning];
      else if (handing && isBlind(err)) {
        const { ran, left } = await this.tidy(job, { pid: skydivePid ?? hadPid });
        outcome =
          ran || job.submittedAt
            ? ["uncertain", (err as DriverError).code, left ?? "The bridge lost sight of Skydive and stopped it. Part of the task may be done."]
            : ["failed", (err as DriverError).code, left];
      } else if (err instanceof DriverError) outcome = ["failed", err.code];
      else outcome = ["failed", "internal_error", String((err as Error)?.message ?? err)];
    } finally {
      if (job.screenshot && job.submittedAt && this.opts.shotsDir) {
        try {
          mkdirSync(this.opts.shotsDir, { recursive: true });
          const path = await driver.screenshot(join(this.opts.shotsDir, `${job.id}.png`));
          if (path) job.screenshotPath = path;
        } catch {
          /* screenshots are optional */
        }
      }
      if (skydivePid !== undefined && !wasOpen && job.evidence.workingSeen && outcome[0] !== "uncertain") {
        await driver.hide(skydivePid).catch(() => false);
      }
      if (locked) lock.release(job.id);
      this.finish(job, ...outcome);
    }
  }

  /** Skydive's state. One helper that hangs or dies is tried again before it counts. */
  private async look() {
    for (let i = 1; ; i++) {
      try {
        return await this.opts.driver.status();
      } catch (err) {
        if (!isBlind(err) || i >= LOOKS) throw err;
        await sleep(this.opts.pollMs);
      }
    }
  }

  /**
   * After the helper died halfway through handing over a task: microphone off, Skydive stopped, our text
   * out of its field. Keeps watching for a while, because voice mode or the task may only start now.
   * `ran` says whether Skydive was seen working, `left` what a person still has to look at.
   * Only the Skydive that had the task (`pid`) is touched. Without a pid, the first one seen is ours.
   */
  private async tidy(job: Job, how: { stopFirst?: boolean; pid?: number } = {}): Promise<{ ran: boolean; left?: string }> {
    const { driver, pollMs, settleMs, startGraceMs } = this.opts;
    const end = Date.now() + 4 * settleMs + startGraceMs;
    let ran = false;
    let stop = how.stopFirst ?? false;
    let pid = how.pid;
    let cleared = false;
    let quietSince: number | null = null;
    for (;;) {
      const s = await this.look().catch(() => null);
      if (!s) return { ran, left: "The bridge lost sight of Skydive. Check that it is idle, its microphone is off and its field is empty." };
      pid ??= s.pid;
      if (s.pid !== undefined && s.pid !== pid) return { ran, left: "Skydive restarted, so the bridge left it alone. Check the Skydive panel." };
      const busy = s.voice || s.working || s.draft;
      if (s.working) ran = true;
      if (s.pid !== undefined && (stop || s.voice || s.working)) {
        stop = false;
        await driver.stop(s.pid);
      } else if (s.pid !== undefined && s.draft) {
        // Typing may have been cut short.
        cleared = await driver.clearDraft({ pid: s.pid, text: job.prompt!, partial: true });
        if (!cleared && how.stopFirst) cleared = await driver.clearDraft({ pid: s.pid, text: TEST_KEY });
        const now = cleared ? s : await this.look().catch(() => null);
        if (!cleared && (!now || now.draft)) return { ran, left: "There is still text in the Skydive field. Clear it there." };
      }
      if (busy) {
        quietSince = null;
        if (Date.now() > end)
          return {
            ran,
            left: s.voice
              ? "Skydive's microphone may still be on. Choose Session > Stop Voice in Skydive."
              : s.working
                ? "Skydive may still be running. Press Stop in Skydive."
                : "There is still text in the Skydive field. Clear it there.",
          };
      } else {
        // The text left the field and nothing happened yet: the task may have been sent and start late.
        const sure = ran || cleared || job.evidence.workingSeen;
        quietSince ??= Date.now();
        if (Date.now() - quietSince >= (sure ? settleMs : startGraceMs)) return { ran };
      }
      await sleep(pollMs);
    }
  }

  /**
   * Stop Skydive, also when the task only starts or resumes within `graceMs`.
   * Resolves undefined when there was nothing to stop, false when Stop did not take.
   * `started` is false when what was stopped may only have looked like the task, which then still comes.
   * Text back in the field settles that: Skydive puts it there when it is stopped before the task began.
   */
  private async halt(pid: number, graceMs: number, started = true): Promise<boolean | undefined> {
    const end = Date.now() + graceMs;
    for (let tries = 0; ; ) {
      const s = await this.look();
      if (s.working) {
        tries++;
        if (await this.stopAndConfirm(pid)) {
          if (started) return true;
        } else if (tries >= 3) return false;
      } else if (Date.now() >= end || (!started && s.draft)) return tries ? true : undefined;
      await sleep(this.opts.pollMs);
    }
  }

  /** Take the task back when Skydive returned it to its field. Resolves what a person still has to do. */
  private async takeBack(job: Job, pid: number): Promise<string | undefined> {
    const s = await this.look();
    if (!s.draft || s.pid !== pid || (await this.opts.driver.clearDraft({ pid, text: job.prompt! }))) return undefined;
    return "There is still text in the Skydive field. Clear it there.";
  }

  private async stopAndConfirm(pid: number): Promise<boolean> {
    const { driver } = this.opts;
    if (!(await driver.stop(pid))) return false;
    let quiet = 0;
    for (let i = 0; i < 16; i++) {
      await sleep(150);
      const s = await driver.status().catch(() => null);
      quiet = s && !s.working ? quiet + 1 : 0;
      if (quiet >= 2) return true;
    }
    return false;
  }

  /** Send the task without a person. A send that may have gone through is never called failed. */
  private async send(job: Job, targetPid: number, signal: AbortSignal, pid?: number) {
    const { driver } = this.opts;
    try {
      return await driver.send({ text: job.prompt!, targetPid, signal });
    } catch (err) {
      const code = err instanceof DriverError ? err.code : "send_failed";
      if (code === "interrupted_before_return") throw new Fail("cancelled", "cancelled_before_start");
      if (["return_unconfirmed", "helper_timeout", "helper_failed", "send_failed"].includes(code)) {
        // The helper may have died with the microphone on, also in a Skydive it had just opened.
        const { left } = await this.tidy(job, { stopFirst: true, pid });
        throw new Fail("uncertain", code, ["Skydive may have received the task.", left].filter(Boolean).join(" "));
      }
      // Nothing was sent, but text that is not only ours stays in the field.
      const s = await this.look().catch(() => null);
      if (s?.draft) throw new Fail("failed", code, "There is still text in the Skydive field. Clear it there.");
      throw err;
    }
  }

  /** Write the task into the field. A quick person presses Return before the helper has looked at it again. */
  private async draft(job: Job, targetPid: number, pid?: number): Promise<DraftResult> {
    try {
      return await this.opts.driver.draft({ text: job.prompt!, targetPid });
    } catch (err) {
      if (!(err instanceof DriverError) || err.code !== "draft_changed") throw err;
      const s = await this.look();
      if (pid !== undefined && s.pid !== pid) throw new Fail("uncertain", "session_changed", "Skydive restarted while it got the task. Check the Skydive panel.");
      // Sent, or the composer was hidden: either way the job has to keep watching.
      if (s.pid !== undefined && !s.draft) return { pid: s.pid, delivery: "awaiting_return" };
      throw new Fail("failed", err.code, "The text in the Skydive field was changed while it was being written. Clear it there.");
    }
  }

  /** The text is no longer in the field: it was sent. */
  private left(s: SkydiveState): boolean {
    return s.working || (s.open && s.editor !== false && !s.draft);
  }

  /** Resolves once the draft has left Skydive's field. Takes the draft back on cancel or timeout. */
  private async awaitReturn(job: Job, pid: number, signal: AbortSignal) {
    const { driver, pollMs, returnWaitMs } = this.opts;
    const deadline = Date.now() + returnWaitMs;
    for (;;) {
      const s = await this.look();
      // This is a new Skydive and may be doing something for the user, so it is left alone.
      if (s.pid !== undefined && s.pid !== pid)
        throw new Fail("failed", "session_changed", `Skydive restarted before the task was sent.${s.draft ? " There is text in its field." : ""}`);
      if (this.left(s)) return;
      if (signal.aborted || Date.now() >= deadline) {
        // A text the person changed is theirs now, so only the exact task is taken back.
        const cleared = await driver.clearDraft({ pid, text: job.prompt! });
        // No text to see: Return came at the same moment, or the composer was hidden. The task may be on its way,
        // so it is watched and stopped like any other.
        if (!cleared && !(await this.look()).draft) return;
        const warn = cleared ? undefined : "There is still text in the Skydive field. Clear it there.";
        if (signal.aborted) throw new Fail("cancelled", "cancelled_before_start", warn);
        throw new Fail("cancelled", "return_not_pressed", warn);
      }
      await sleep(pollMs);
    }
  }

  private async monitor(job: Job, pid: number, signal: AbortSignal, handedOver: number) {
    const { driver, pollMs, settleMs, startGraceMs } = this.opts;
    const submittedAt = job.submittedAt!;
    const deadline = submittedAt + job.timeoutSeconds * 1000;
    let idleSince: number | null = null;
    let workingFrom: number | null = null;

    for (;;) {
      const s = await this.look();
      const now = Date.now();
      if (s.pid !== undefined && s.pid !== pid) throw new Fail("failed", "session_changed", "Skydive restarted during the task.");
      if (s.voice) throw new Fail("failed", "manual_takeover", "Someone started talking to Skydive.");
      if (s.draft && job.evidence.workingSeen) throw new Fail("failed", "manual_takeover", "Someone typed into Skydive.");

      if (s.working) {
        job.evidence.workingSeen = true;
        workingFrom ??= now;
        idleSince = null;
      } else if (job.evidence.workingSeen) {
        if (workingFrom !== null) {
          job.evidence.workingMs += now - workingFrom;
          workingFrom = null;
        }
        idleSince ??= now;
      }

      if (signal.aborted || now >= deadline) {
        // Not working right now is not the same as over: a task that was just sent starts a moment later.
        // Skydive can also look busy without the task: then it has no record of it.
        const started = job.evidence.workingSeen && (await driver.record({ text: job.prompt!, since: handedOver - 2000 }))?.state !== "none";
        const grace = started ? settleMs - (idleSince ? now - idleSince : 0) : startGraceMs - (now - submittedAt);
        const stopped = await this.halt(pid, grace, started);
        job.stopped = stopped === true;
        const warn = stopped === false ? "Skydive may still be running. Press Stop in Skydive." : started ? undefined : await this.takeBack(job, pid);
        if (signal.aborted) throw new Fail("cancelled", stopped === undefined ? "cancelled" : "cancelled_while_running", warn);
        throw new Fail("timeout", "timeout", warn ?? (stopped === undefined ? "Skydive never went idle in a way the bridge could confirm." : undefined));
      }

      const unseen = !job.evidence.workingSeen && now - submittedAt >= startGraceMs;
      if (unseen || (idleSince !== null && now - idleSince >= settleMs)) {
        // Skydive looks idle. Its own record knows whether the task is really over.
        const rec = await driver.record({ text: job.prompt!, since: handedOver - 2000 });
        // No record at all: what looked like work was Skydive opening its field, and the task may still start.
        // Or someone changed the text before pressing Return, and nobody knows how that task ended.
        if (rec?.state === "none") {
          if (now - submittedAt < startGraceMs) {
            await sleep(pollMs);
            continue;
          }
          throw new Fail("uncertain", "never_started", "Skydive has no record of this exact task. It did not start, or its text was changed. Look at the Skydive panel before trying again.");
        }
        if (rec) job.evidence.skydiveRecord = rec.reason ? `${rec.state} (${rec.reason})` : rec.state;
        if (rec?.state === "done" && rec.reason === "paused")
          throw new Fail("failed", "skydive_paused", "Skydive stopped before it finished the task.");
        if (rec?.state === "done" || (!rec && idleSince !== null)) {
          if (idleSince !== null) job.evidence.settledMs = now - idleSince;
          return;
        }
        if (rec && idleSince !== null && now - idleSince >= this.opts.openTaskMs)
          throw new Fail("uncertain", "skydive_waiting", `Skydive is idle but has not finished (its record says "${rec.state}"). It may be asking something.`);
      }

      if (unseen && !job.evidence.skydiveRecord) {
        throw new Fail(
          "uncertain",
          "never_started",
          "Skydive did not start working. Look at the Skydive panel before trying again.",
        );
      }
      await sleep(pollMs);
    }
  }
}

/** The public face of a job, as tools and the HTTP API return it. */
export function view(job: Job) {
  const done = TERMINAL.has(job.state);
  const end = job.endedAt ?? Date.now();
  return {
    job_id: job.id,
    state: job.state,
    done,
    verified: job.verified,
    task: job.task,
    app: job.target?.name ?? job.app,
    client: job.client,
    error: job.error,
    warning: job.warning,
    stopped: job.stopped,
    elapsed_ms: end - job.createdAt,
    approval: {
      required: job.approval.required,
      status: job.approval.status,
      via: job.approval.via,
      reasons: job.approval.reasons.length ? job.approval.reasons : undefined,
    },
    evidence: {
      delivery: job.evidence.delivery,
      mic_ms: job.evidence.micMs,
      skydive_record: job.evidence.skydiveRecord,
      working_seen: job.evidence.workingSeen,
      working_ms: job.evidence.workingMs,
      settled_ms: job.evidence.settledMs,
      expected_text: job.expectedText,
      expected_text_found: job.evidence.expectedTextFound,
    },
    screenshot: job.screenshotPath,
    next: nextStep(job),
  };
}

/** One plain hint for the calling agent about what to do with this result. */
export function nextStep(job: Job): string {
  switch (job.state) {
    case "awaiting_return":
      return `The task is typed into Skydive. Tell the user: "Press Return in the Skydive field to start." Then call skydive_result with job_id "${job.id}". Never press it for them.`;
    case "queued":
    case "awaiting_approval":
    case "waiting_for_desktop":
    case "submitting":
    case "running":
    case "verifying":
      return `Still ${job.state.replace(/_/g, " ")}. Call skydive_result with job_id "${job.id}" to keep waiting, or skydive_cancel to stop it.`;
    case "completed":
      if (job.verified === true) return "Done and verified. Continue with your next step.";
      if (job.verified === false)
        return "Skydive finished but the expected text did not appear. Check the screen (screenshot or your own tools) before deciding to retry.";
      return "Skydive finished. Nothing was checked automatically: verify the result with your own tools (screenshot, logs, files).";
    case "uncertain":
      if (job.error === "skydive_waiting")
        return "Skydive stopped without finishing, often because it needs an answer. Look at the Skydive panel and ask the user.";
      return "Do not resubmit blindly. Check the screen first: the task may have been delivered.";
    case "timeout":
      return job.stopped
        ? "Timed out and stopped. Break the task into smaller steps or raise timeout_seconds."
        : "Timed out. Skydive may still be running: ask the user to check it before you retry.";
    case "cancelled":
      return job.error === "return_not_pressed"
        ? "Nobody pressed Return in Skydive, so nothing ran. Ask the user whether they are at the Mac before retrying."
        : "Cancelled.";
    case "rejected":
      if (job.approval.via?.endsWith("_failed"))
        return "Nobody answered the approval question, so nothing ran. Ask the user whether they want this task, then run it again.";
      return job.error === "approval_declined"
        ? "The user declined this task. Do not retry it without asking them."
        : "Refused by policy. Do this step another way or ask the user to do it.";
    case "failed":
      return failHint(job.error);
  }
}

export function failHint(code?: string): string {
  switch (code) {
    case "accessibility_required":
      return "Give the app that runs this server Accessibility access in System Settings > Privacy & Security, then retry.";
    case "skydive_not_installed":
    case "skydive_unavailable":
      return "Open Skydive from the ChatGPT Mac app once, then retry.";
    case "skydive_busy":
      return "Skydive is busy with another task. Wait for it to finish, then retry.";
    case "existing_draft":
      return "There is unsent text in the Skydive field. Ask the user to clear it, then retry.";
    case "open_one_target_app_first":
      return "Open exactly one window of the target app first (use skydive_apps to see what is running).";
    case "expected_text_already_present":
      return "expected_text is already on screen, so it cannot prove success. Pick text that only appears after the task.";
    case "desktop_busy":
      return "Another agent is using Skydive. Try again when it finishes.";
    case "simulator_changed":
      return "Bring the simulator back to the front of its window, then retry.";
    case "skydive_paused":
      return "Skydive stopped halfway: the user pressed Stop, or it ran into a limit. Check the screen, then ask before retrying.";
    case "voice_unavailable":
      return "Skydive's voice mode did not start, and automatic sending needs it for a second. Ask the user to check Skydive's microphone permission, or to run `skydive-tandem start return` and press Return themselves.";
    case "voice_stuck":
      return "The bridge could not confirm that Skydive's microphone is off. Ask the user to choose Session > Stop Voice in Skydive now.";
    case "keys_not_accepted":
    case "text_mismatch":
    case "panel_not_ready":
      return "Skydive did not take the typed task, so nothing ran. Retry once. If it fails again, ask the user to run `skydive-tandem start return` and press Return themselves.";
    case "voice_active":
      return "Skydive's voice mode is on. Ask the user to turn it off (Session > Stop Voice), then retry.";
    case "manual_takeover":
      return "The user took over Skydive. Ask them what happened before retrying.";
    case "helper_missing":
      return "Run `npx -y github:junhyeongkim2/skydive-tandem setup` on the Mac to build the native helper.";
    default:
      return "Check skydive_status, fix the reported problem, then retry once.";
  }
}
