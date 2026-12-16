import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, type ApprovalPlan, type Approver, type JobSpec } from "../src/engine.js";
import type { StartMode } from "../src/types.js";
import { DesktopLock } from "../src/lock.js";
import { MockDriver, type MockOptions } from "../src/driver/mock.js";

export function tmp(): string {
  return mkdtempSync(join(tmpdir(), "skt-test-"));
}

export function setup(mock: MockOptions = {}, extra: { approver?: Approver; lockFile?: string; start?: StartMode } = {}) {
  const dir = tmp();
  const driver = new MockDriver({ workMs: 300, ...mock });
  const engine = new Engine({
    driver,
    lock: new DesktopLock(extra.lockFile ?? join(dir, "desktop.lock")),
    approver: extra.approver,
    start: () => extra.start ?? "return",
    openTaskMs: 300,
    busyWaitMs: 400,
    pollMs: 20,
    settleMs: 120,
    returnWaitMs: 800,
    startGraceMs: 600,
    lockWaitMs: 1500,
    journal: join(dir, "jobs.jsonl"),
    shotsDir: join(dir, "shots"),
  });
  return { dir, driver, engine };
}

export const noApproval: ApprovalPlan = { required: false, reasons: [], status: "not_needed" };

export function spec(over: Partial<JobSpec> = {}): JobSpec {
  return {
    task: "Calculate 37 times 17",
    app: "Calculator",
    expectedText: "629",
    timeoutSeconds: 5,
    screenshot: false,
    client: "test",
    approval: { ...noApproval },
    ...over,
  };
}
