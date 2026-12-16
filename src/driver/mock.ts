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
  type SkydiveState,
  type SpeakResult,
  type TargetInfo,
  type TargetQuery,
} from "../types.js";

export type MockOutcome =
  | "success" // works, then the expected text appears
  | "no_text" // works, but the expected text never appears
  | "stall" // keeps working until stopped
  | "never_start" // Return clears the field, but Skydive never starts
  | "no_return" // nobody presses Return
  | "no_hang_up"; // voice: the work succeeds, but Skydive stays on the line

export interface MockOptions {
  workMs?: number;
  /** How long the simulated person takes to press Return. */
  returnMs?: number;
  outcome?: MockOutcome;
  trusted?: boolean;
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
  private voice = false;
  private pendingText: string | null = null;
  private returnAt: number | null = null;
  readonly submitted: string[] = [];
  stops = 0;

  readonly appList: AppInfo[] = [
    { pid: 101, name: "Simulator", bundleId: "com.apple.iphonesimulator", active: true },
    { pid: 102, name: "Figma", bundleId: "com.figma.Desktop", active: false },
    { pid: 103, name: "Freeform", bundleId: "com.apple.freeform", active: false },
    { pid: 104, name: "iMovie", bundleId: "com.apple.iMovieApp", active: false },
    { pid: 105, name: "Calculator", bundleId: "com.apple.calculator", active: false },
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
        this.working = true;
        this.workingUntil = Date.now() + (this.opts.workMs ?? 1500);
      }
    }
    if (this.working && outcome !== "stall" && Date.now() >= this.workingUntil) {
      const stays = this.voice && outcome === "no_hang_up";
      if (!stays) this.working = this.voice = false;
      if ((outcome === "success" || stays) && this.pendingText) this.revealed.add(this.pendingText);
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
      voice: this.voice,
      editor: true,
      pid: this.pid,
    };
  }

  async apps(): Promise<AppInfo[]> {
    return this.appList;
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

  async speak(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SpeakResult> {
    if (this.working) throw new DriverError("skydive_busy");
    if (this.draft_) throw new DriverError("existing_draft");
    this.submitted.push(q.text);
    this.open = this.working = this.voice = true;
    this.workingUntil = Date.now() + (this.opts.workMs ?? 1500);
    return { pid: this.pid, delivery: "spoken", micMuted: true };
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
    this.working = this.voice = false;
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
