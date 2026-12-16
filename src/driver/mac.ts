/**
 * Driver for the real Skydive app on macOS. Each call runs the small Swift helper
 * (native/SkydiveAX.swift) which talks to the macOS Accessibility API, passing JSON on
 * stdin and reading JSON from stdout. The prompt never touches disk.
 */
import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { paths } from "../paths.js";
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

const run = promisify(execFile);

function helper(command: string, input: object, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const bin = paths.helper;
  if (!existsSync(bin)) {
    return Promise.reject(new DriverError("helper_missing", `Native helper not found at ${bin}. Run: skydive-tandem setup`));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [command], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let settled = false;
    // SIGTERM lets the helper stop speaking and turn the microphone off before it exits.
    const onAbort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("close", () => signal?.removeEventListener("abort", onAbort));
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new DriverError("helper_timeout"));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new DriverError("helper_failed", err.message));
    });
    child.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(out);
      } catch {
        reject(new DriverError("helper_failed"));
        return;
      }
      if (typeof parsed.error === "string") reject(new DriverError(parsed.error));
      else resolve(parsed);
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export class MacDriver implements SkydiveDriver {
  readonly name = "macos";

  async status(): Promise<SkydiveState> {
    return (await helper("status", {}, 5000)) as unknown as SkydiveState;
  }

  async apps(): Promise<AppInfo[]> {
    const r = await helper("apps", {}, 5000);
    return (r.apps as AppInfo[]) ?? [];
  }

  async target(q: TargetQuery): Promise<TargetInfo> {
    return (await helper("target", q, 6000)) as unknown as TargetInfo;
  }

  async draft(q: { text: string; targetPid: number }): Promise<DraftResult> {
    return (await helper("draft", { text: q.text, pid: q.targetPid }, 20000)) as unknown as DraftResult;
  }

  async clearDraft(q: { pid: number; text: string }): Promise<boolean> {
    try {
      return (await helper("clear", q, 5000)).cleared === true;
    } catch {
      return false;
    }
  }

  async speak(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SpeakResult> {
    // Connecting takes up to 10 s; speech runs at roughly 12 characters a second.
    const timeout = 30_000 + q.text.length * 200;
    const r = await helper("speak", { text: q.text, pid: q.targetPid }, timeout, q.signal);
    return { pid: r.pid as number, delivery: "spoken", micMuted: r.mic_muted === true };
  }

  async stop(pid: number): Promise<boolean> {
    try {
      const r = await helper("stop", { pid }, 5000);
      return r.stop_pressed === true;
    } catch {
      return false;
    }
  }

  async hide(pid: number): Promise<boolean> {
    try {
      const r = await helper("hide", { pid }, 5000);
      return r.hide_sent === true;
    } catch {
      return false;
    }
  }

  async screenshot(path: string): Promise<string | null> {
    try {
      // -x: no shutter sound. Needs Screen Recording permission for the host app.
      await run("/usr/sbin/screencapture", ["-x", "-t", "png", path], { timeout: 8000 });
      // Keep it small enough to hand back to the model.
      await run("/usr/bin/sips", ["-Z", "1440", path], { timeout: 8000 }).catch(() => undefined);
      return existsSync(path) ? path : null;
    } catch {
      return null;
    }
  }
}
