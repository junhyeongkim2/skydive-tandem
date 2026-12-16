/** User settings in ~/.skydive-tandem/config.json. An environment variable wins over the file. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tandemHome } from "./paths.js";
import type { StartMode } from "./types.js";

const file = () => join(tandemHome(), "config.json");

function read(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file(), "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** "return" unless the user chose auto: auto starts tasks on its own and briefly opens the microphone. */
export function startMode(): StartMode {
  return (process.env.SKYDIVE_TANDEM_START ?? read().start) === "auto" ? "auto" : "return";
}

export function setStartMode(start: StartMode): void {
  mkdirSync(tandemHome(), { recursive: true, mode: 0o700 });
  writeFileSync(file(), JSON.stringify({ ...read(), start }, null, 2) + "\n", { mode: 0o600 });
}
