/**
 * Driver for the real Skydive app on macOS. Each call runs the small Swift helper
 * (native/SkydiveAX.swift) which talks to the macOS Accessibility API, passing JSON on
 * stdin and reading JSON from stdout. The prompt never touches disk.
 */
import { spawn, execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { paths } from "../paths.js";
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

const run = promisify(execFile);

function helper(command: string, input: object, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const bin = paths.helper;
  if (!existsSync(bin)) {
    return Promise.reject(new DriverError("helper_missing", `Native helper not found at ${bin}. Run: skydive-tandem setup`));
  }
  // An abort that came first never fires the listener below.
  if (signal?.aborted) return Promise.reject(new DriverError("interrupted_before_return"));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [command], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let settled = false;
    // SIGTERM lets the helper turn the microphone off and take its text back before it exits.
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

export function isSimulatorApp(app: string): boolean {
  return ["simulator", "ios simulator", "iphone simulator", "com.apple.iphonesimulator"].includes(app.trim().toLowerCase());
}

/** Device Hub titles its window "<device name> – <OS version>". */
export function showsSimulator(title: string, booted: string[], physical: string[]): boolean {
  const name = title.split(" – ")[0].trim();
  return name !== "" && booted.includes(name) && !physical.includes(name);
}

async function bootedSimulators(): Promise<string[]> {
  const { stdout } = await run("/usr/bin/xcrun", ["simctl", "list", "devices", "booted", "-j"], { timeout: 10_000 });
  const lists = Object.values((JSON.parse(stdout) as { devices: Record<string, { name: string }[]> }).devices);
  return lists.flat().map((d) => d.name);
}

async function physicalDevices(): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "skydive-tandem-"));
  try {
    const file = join(dir, "devices.json");
    await run("/usr/bin/xcrun", ["devicectl", "list", "devices", "--json-output", file], { timeout: 15_000 });
    type Device = { deviceProperties?: { name?: string }; hardwareProperties?: { reality?: string } };
    const { devices } = (JSON.parse(readFileSync(file, "utf8")) as { result: { devices: Device[] } }).result;
    return devices.filter((d) => d.hardwareProperties?.reality !== "simulated").map((d) => d.deviceProperties?.name ?? "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    try {
      return (await helper("target", q, 6000)) as unknown as TargetInfo;
    } catch (err) {
      // Agents still say "Simulator". Xcode 27 replaced that app with Device Hub.
      if ((err as { code?: string }).code !== "open_one_target_app_first" || !isSimulatorApp(q.app)) throw err;
      return (await helper("target", { ...q, app: "com.apple.dt.Devices" }, 6000)) as unknown as TargetInfo;
    }
  }

  async simulator(app: string): Promise<boolean> {
    try {
      const target = await this.target({ app });
      if (target.bundleId === "com.apple.iphonesimulator") return true;
      // Xcode 27's Device Hub shows simulators and real devices in the same window.
      if (target.bundleId !== "com.apple.dt.Devices" || !target.title) return false;
      const [booted, physical] = await Promise.all([bootedSimulators(), physicalDevices()]);
      return showsSimulator(target.title, booted, physical);
    } catch {
      return false; // not provably a simulator: ask as usual
    }
  }

  async draft(q: { text: string; targetPid: number }): Promise<DraftResult> {
    return (await helper("draft", { text: q.text, pid: q.targetPid }, 20000)) as unknown as DraftResult;
  }

  async clearDraft(q: { pid: number; text: string; partial?: boolean }): Promise<boolean> {
    try {
      return (await helper("clear", q, 15_000)).cleared === true;
    } catch {
      return false;
    }
  }

  async send(q: { text: string; targetPid: number; signal?: AbortSignal }): Promise<SendResult> {
    // Launching Skydive and connecting voice can take 15 s each.
    const r = await helper("send", { text: q.text, pid: q.targetPid }, 70_000, q.signal);
    return { pid: r.pid as number, delivery: "sent", micMs: r.mic_ms as number };
  }

  async record(q: { text: string; since: number }): Promise<TaskRecord | null> {
    try {
      const r = await helper("record", { text: q.text, since: q.since / 1000 }, 3000);
      if (r.found === true) return { state: String(r.state), reason: r.reason as string | undefined };
      return r.readable === true ? { state: "none" } : null;
    } catch {
      return null;
    }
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
