/** User settings in ~/.skydive-tandem/config.json. An environment variable wins over the file. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tandemHome } from "./paths.js";
import type { InputMode } from "./types.js";

const file = () => join(tandemHome(), "config.json");

function read(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file(), "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** "return" unless the user chose voice: voice opens the microphone, so it is never a default. */
export function inputMode(): InputMode {
  return (process.env.SKYDIVE_TANDEM_INPUT ?? read().input) === "voice" ? "voice" : "return";
}

export function setInputMode(mode: InputMode): void {
  mkdirSync(tandemHome(), { recursive: true, mode: 0o700 });
  writeFileSync(file(), JSON.stringify({ ...read(), input: mode }, null, 2) + "\n", { mode: 0o600 });
}
