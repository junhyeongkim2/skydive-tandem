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

export interface SubmitResult {
  submitted: boolean;
  /** Skydive's pid. */
  pid: number;
  /** draft_cleared: the field emptied after Return. uncertain: it did not. */
  delivery: "draft_cleared" | "uncertain";
}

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
  submit(q: { text: string; targetPid: number }): Promise<SubmitResult>;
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
