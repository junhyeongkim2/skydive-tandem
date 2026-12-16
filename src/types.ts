/** Shared types for the Skydive driver layer. */

export interface SkydiveState {
  /** Accessibility permission granted to the process running the bridge. */
  trusted: boolean;
  /** Skydive app found and its code signature checked. */
  installed: boolean;
  /** A Skydive process is running. */
  running: boolean;
  /** The Skydive Launcher panel is on screen. */
  open: boolean;
  /** Skydive is executing a task. */
  working: boolean;
  /** The text field holds unsent text. */
  draft: boolean;
  /** Voice mode is listening. */
  voice: boolean;
  /** The text field was found. */
  editor?: boolean;
  pid?: number;
}

export interface AppInfo {
  pid: number;
  name: string;
  bundleId?: string;
  active: boolean;
}

export interface TargetInfo {
  pid: number;
  name: string;
  bundleId?: string;
  /** Title of the front window. */
  title?: string;
  /** Whether expected text is visible in the target's front window. */
  match?: boolean;
}

export interface DraftResult {
  /** Skydive's pid. */
  pid: number;
  /** The text is in Skydive's field. Skydive only accepts a real Return key, so a person sends it. */
  delivery: "awaiting_return";
}

export interface SendResult {
  /** Skydive's pid. */
  pid: number;
  /** The task was typed and Return was accepted, without a person. */
  delivery: "sent";
  /** How long the microphone was on while the field was being opened. */
  micMs?: number;
}

/** How Skydive itself filed a task. */
export interface TaskRecord {
  /** "done" once the task is over, "none" when Skydive has no record of it. */
  state: string;
  /** "paused" when it ended before it was finished. */
  reason?: string;
}

/**
 * How a task starts. `return`: a person presses Return in Skydive. `auto`: the bridge sends it,
 * which turns Skydive's voice mode (and the microphone) on for about a second.
 */
export type StartMode = "return" | "auto";

export interface TargetQuery {
  /** Bundle id (com.apple.calculator) or app name (Calculator). */
  app: string;
  pid?: number;
  activate?: boolean;
  expected?: string;
}

export interface SkydiveDriver {
  readonly name: string;
  status(): Promise<SkydiveState>;
  apps(): Promise<AppInfo[]>;
  target(q: TargetQuery): Promise<TargetInfo>;
  /** Whether this app is showing a simulated phone right now, and not a real one. */
  simulator(app: string): Promise<boolean>;
  /** Write the task into Skydive's field and bring Skydive forward. A person presses Return. */
  draft(q: { text: string; targetPid: number }): Promise<DraftResult>;
  /** Remove a draft nobody sent. Only removes exactly this text. */
  clearDraft(q: { pid: number; text: string; partial?: boolean }): Promise<boolean>;
  /** Open Skydive's field through voice mode, turn voice off, type the task and press Return. */
  send(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SendResult>;
  /** Skydive's own record of exactly this task, or null when it cannot be read. */
  record(q: { text: string; since: number }): Promise<TaskRecord | null>;
  /** Press Stop in Skydive. Resolves true when the press went through. */
  stop(skydivePid: number): Promise<boolean>;
  /** Hide the composer when it was closed before the job. */
  hide(skydivePid: number): Promise<boolean>;
  /** Save a screenshot of the whole screen. Resolves the path or null. */
  screenshot(path: string): Promise<string | null>;
}

export class DriverError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "DriverError";
  }
}
