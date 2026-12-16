/** Builds the engine and server config from the environment. */
import { macDialogApprover } from "./approval.js";
import { Engine } from "./engine.js";
import { DesktopLock } from "./lock.js";
import { MacDriver } from "./driver/mac.js";
import { MockDriver, type MockOutcome } from "./driver/mock.js";
import { paths } from "./paths.js";
import { inputMode } from "./config.js";
import { approvalModeFrom } from "./policy.js";
import type { ServerConfig } from "./server.js";
import type { SkydiveDriver } from "./types.js";

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function makeDriver(kind = process.env.SKYDIVE_TANDEM_DRIVER): SkydiveDriver {
  if (kind === "mock") {
    return new MockDriver({
      outcome: (process.env.SKYDIVE_TANDEM_MOCK_OUTCOME as MockOutcome) || "success",
      workMs: num(process.env.SKYDIVE_TANDEM_MOCK_WORK_MS, 2500),
    });
  }
  return new MacDriver();
}

export function makeEngine(driver: SkydiveDriver = makeDriver()): Engine {
  return new Engine({
    driver,
    lock: new DesktopLock(paths.lock),
    approver: macDialogApprover,
    input: inputMode,
    settleMs: num(process.env.SKYDIVE_TANDEM_SETTLE_MS, 1500),
    returnWaitMs: num(process.env.SKYDIVE_TANDEM_RETURN_WAIT_MS, 10 * 60_000),
    startGraceMs: num(process.env.SKYDIVE_TANDEM_START_GRACE_MS, 10_000),
    journal: paths.journal,
    shotsDir: paths.shots,
  });
}

export function makeConfig(origin: "stdio" | "http"): ServerConfig {
  const env = process.env;
  return {
    origin,
    approvalMode:
      origin === "http"
        ? approvalModeFrom(env.SKYDIVE_TANDEM_HTTP_APPROVAL, "always")
        : approvalModeFrom(env.SKYDIVE_TANDEM_APPROVAL, "risky"),
    // Codex gives an MCP call 60 s by default: stay under it and let the agent poll.
    maxWaitSeconds: num(env.SKYDIVE_TANDEM_MAX_WAIT, 50),
    defaultTimeoutSeconds: num(env.SKYDIVE_TANDEM_TIMEOUT, 120),
    screenshotDefault: env.SKYDIVE_TANDEM_SCREENSHOT === "1",
  };
}
