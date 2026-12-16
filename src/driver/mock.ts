/**
 * A simulated Skydive for tests and for `skydive-tandem demo --mock`. It follows the same
 * state machine the real panel shows: idle, working after a submit, idle again. Runs on
 * any OS, touches nothing.
 */
import { writeFileSync } from "node:fs";
import {
  DriverError,
  type AppInfo,
  type DraftResult,
  type SkydiveDriver,
  type SendResult,
  type SkydiveState,
  type TargetInfo,
  type TargetQuery,
  type TaskRecord,
} from "../types.js";

export type MockOutcome =
  | "success" // works, then the expected text appears
  | "no_text" // works, but the expected text never appears
  | "stall" // keeps working until stopped
  | "never_start" // Return clears the field, but Skydive never starts
  | "no_return" // nobody presses Return
  | "paused" // Skydive gives up halfway and files the task as paused
  | "waiting"; // Skydive goes idle without finishing the task, e.g. to ask something

export interface MockOptions {
  workMs?: number;
  /** How long the simulated person takes to press Return. */
  returnMs?: number;
  /** For this long after the start there is no record yet, and Stop puts the text back into the field. */
  earlyStopMs?: number;
  /** How long Skydive takes to start working after Return. */
  startMs?: number;
  outcome?: MockOutcome;
  trusted?: boolean;
  /** Pretend the simulator window shows a real phone. */
  realPhone?: boolean;
  /** Pretend Skydive's task store cannot be read. */
  noRecords?: boolean;
  /** Pretend the user already typed something into Skydive. */
  draft?: boolean;
}

// 1x1 transparent PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

export class MockDriver implements SkydiveDriver {
  readonly name = "mock";
  readonly pid = 4242;
  private workingUntil = 0;
  private working = false;
  private draft_: boolean;
  private open = false;
  private revealed = new Set<string>();
  private filed: TaskRecord | null = null;
  private pendingText: string | null = null;
  private returnAt: number | null = null;
  private startAt: number | null = null;
  private workingSince = 0;
  readonly submitted: string[] = [];
  stops = 0;

  readonly appList: AppInfo[] = [
    { pid: 101, name: "Simulator", bundleId: "com.apple.iphonesimulator", active: true },
    { pid: 102, name: "Figma", bundleId: "com.figma.Desktop", active: false },
    { pid: 103, name: "Freeform", bundleId: "com.apple.freeform", active: false },
    { pid: 104, name: "iMovie", bundleId: "com.apple.iMovieApp", active: false },
    { pid: 105, name: "Calculator", bundleId: "com.apple.calculator", active: false },
    { pid: 106, name: "Mail", bundleId: "com.apple.mail", active: false },
    { pid: 107, name: "Safari", bundleId: "com.apple.Safari", active: false },
  ];

  constructor(public opts: MockOptions = {}) {
    this.draft_ = opts.draft ?? false;
  }

  private tick() {
    const outcome = this.opts.outcome ?? "success";
    if (this.returnAt !== null && outcome !== "no_return" && Date.now() >= this.returnAt) {
      this.returnAt = null;
      this.draft_ = false;
      if (outcome !== "never_start") {
        this.filed = { state: "active" };
        this.startAt = Date.now() + (this.opts.startMs ?? 0);
      }
    }
    if (this.startAt !== null && Date.now() >= this.startAt) {
      this.startAt = null;
      this.working = true;
      this.workingSince = Date.now();
      this.workingUntil = Date.now() + (this.opts.workMs ?? 1500);
    }
    if (this.working && outcome !== "stall" && Date.now() >= this.workingUntil) {
      this.working = false;
      if (outcome !== "waiting") this.filed = outcome === "paused" ? { state: "done", reason: "paused" } : { state: "done" };
      if (outcome === "success" && this.pendingText) this.revealed.add(this.pendingText);
    }
  }

  async status(): Promise<SkydiveState> {
    this.tick();
    return {
      trusted: this.opts.trusted ?? true,
      installed: true,
      running: true,
      open: this.open,
      working: this.working,
      draft: this.draft_,
      voice: false,
      editor: true,
      pid: this.pid,
    };
  }

  async apps(): Promise<AppInfo[]> {
    return this.appList;
  }

  async simulator(app: string): Promise<boolean> {
    return !this.opts.realPhone && ["simulator", "com.apple.iphonesimulator"].includes(app.toLowerCase());
  }

  async target(q: TargetQuery): Promise<TargetInfo> {
    this.tick();
    const app = this.appList.find((a) => a.bundleId === q.app || a.name.toLowerCase() === q.app.toLowerCase());
    if (!app) throw new DriverError("open_one_target_app_first");
    const info: TargetInfo = { pid: app.pid, name: app.name, bundleId: app.bundleId };
    if (q.expected) {
      // The pre-submit check (activate: true) tells the mock what a successful task will show.
      if (q.activate) this.pendingText = q.expected;
      info.match = this.revealed.has(q.expected);
    }
    return info;
  }

  /** The text the next successful task will make visible in the target app. */
  expectAfterWork(text: string | undefined) {
    this.pendingText = text ?? null;
  }

  async draft(q: { text: string; targetPid: number }): Promise<DraftResult> {
    if (this.working) throw new DriverError("skydive_busy");
    if (this.draft_) throw new DriverError("existing_draft");
    this.submitted.push(q.text);
    this.open = true;
    this.draft_ = true;
    this.returnAt = Date.now() + (this.opts.returnMs ?? 0);
    return { pid: this.pid, delivery: "awaiting_return" };
  }

  async send(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SendResult> {
    await this.draft(q);
    this.returnAt = Date.now();
    this.tick();
    return { pid: this.pid, delivery: "sent", micMs: 0 };
  }

  async record(): Promise<TaskRecord | null> {
    this.tick();
    if (this.opts.noRecords) return null;
    return this.working && Date.now() - this.workingSince < (this.opts.earlyStopMs ?? 0) ? { state: "none" } : (this.filed ?? { state: "none" });
  }

  async clearDraft(): Promise<boolean> {
    const had = this.draft_;
    this.draft_ = false;
    this.returnAt = null;
    return had;
  }

  async stop(): Promise<boolean> {
    this.tick();
    if (!this.working) return false;
    this.stops++;
    this.working = false;
    // Stopped before the task really began: Skydive drops it and puts the text back into its field.
    if (Date.now() - this.workingSince < (this.opts.earlyStopMs ?? 0)) {
      this.filed = null;
      this.draft_ = true;
    }
    return true;
  }

  async hide(): Promise<boolean> {
    this.open = false;
    return true;
  }

  async screenshot(path: string): Promise<string | null> {
    writeFileSync(path, PNG);
    return path;
  }
}
