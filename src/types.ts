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
  /** Whether expected text is visible in the target's front window. */
  match?: boolean;
}

export interface DraftResult {
  /** Skydive's pid. */
  pid: number;
  /** The text is in Skydive's field. Skydive only accepts a real Return key, so a person sends it. */
  delivery: "awaiting_return";
}

export interface SpeakResult {
  /** Skydive's pid. */
  pid: number;
  /** The task was said out loud to Skydive's voice mode. Skydive hangs up when it is done. */
  delivery: "spoken";
  /** The microphone was muted right after the task. */
  micMuted: boolean;
}

/**
 * How a task reaches Skydive. `return`: the bridge types it and a person presses Return.
 * `voice`: the bridge says it to Skydive's voice mode, hands-free.
 */
export type InputMode = "return" | "voice";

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
  /** Write the task into Skydive's field and bring Skydive forward. A person presses Return. */
  draft(q: { text: string; targetPid: number }): Promise<DraftResult>;
  /** Remove a draft nobody sent. Only removes exactly this text. */
  clearDraft(q: { pid: number; text: string }): Promise<boolean>;
  /** Say the task to Skydive's voice mode, then mute the microphone. */
  speak(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SpeakResult>;
  /** Turn voice off and press Stop in Skydive. Resolves true when the press went through. */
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
