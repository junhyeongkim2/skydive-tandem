import { homedir } from "node:os";
import { join } from "node:path";

/** Everything the bridge keeps on disk lives here. Override with SKYDIVE_TANDEM_HOME. */
export function tandemHome(): string {
  return process.env.SKYDIVE_TANDEM_HOME || join(homedir(), ".skydive-tandem");
}

export const paths = {
  get home() {
    return tandemHome();
  },
  get lock() {
    return join(tandemHome(), "desktop.lock");
  },
  get helper() {
    return process.env.SKYDIVE_TANDEM_HELPER || join(tandemHome(), "bin", "skydive-ax");
  },
  get journal() {
    return join(tandemHome(), "jobs.jsonl");
  },
  get shots() {
    return join(tandemHome(), "shots");
  },
  get token() {
    return join(tandemHome(), "http-token");
  },
  get cli() {
    return join(tandemHome(), "cli.js");
  },
};
