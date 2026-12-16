/**
 * `skydive-tandem demo`: watch the tandem loop in the terminal.
 *
 * --mock runs on any OS with a simulated Skydive: good for trying the flow and for recording
 * the README GIF. Without --mock it runs one harmless real task on the Mac: Calculator
 * multiplies 37 by 17 and the bridge checks that 629 appears (idea from 1510207073/skydive-bridge).
 */
import { spawnSync } from "node:child_process";
import { Engine, TERMINAL, view, type JobState } from "./engine.js";
import { DesktopLock } from "./lock.js";
import { MockDriver } from "./driver/mock.js";
import { MacDriver } from "./driver/mac.js";
import { inputMode } from "./config.js";
import { paths } from "./paths.js";
import { color as c } from "./setup.js";
import { join } from "node:path";
import { tmpdir } from "node:os";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const icon: Partial<Record<JobState, string>> = {
  queued: "📥",
  awaiting_approval: "🙋",
  waiting_for_desktop: "⏳",
  submitting: "⌨️ ",
  awaiting_return: "⏎ ",
  speaking: "🗣️ ",
  running: "🪂",
  verifying: "🔍",
  completed: "✅",
  failed: "❌",
  timeout: "⏰",
  cancelled: "🛑",
  uncertain: "❓",
  rejected: "🚫",
};

interface Step {
  brain: string;
  task: string;
  app: string;
  expected?: string;
  after?: string;
}

const MOCK_SCRIPT: Step[] = [
  {
    brain: "Claude Code builds the sign-up screen and boots the iOS Simulator.",
    task: "In the Simulator, open the Sign up screen, type a 300-character name with emoji, and tap Create account.",
    app: "Simulator",
    expected: "Account created",
    after: "Claude Code reads the crash log: none. The 300-char name overflows the label. It fixes the layout.",
  },
  {
    brain: "Claude Code rebuilds and asks Skydive to try the nastiest input it can think of.",
    task: "In the Simulator, rotate to landscape, paste 5,000 zero-width spaces into Name, background the app and reopen it.",
    app: "Simulator",
    expected: "Name is too long",
    after: "Validation message shows. Claude Code commits the fix and opens a PR.",
  },
];

async function runSteps(engine: Engine, steps: Step[], mock?: MockDriver) {
  for (const [i, step] of steps.entries()) {
    console.log(`\n${c.bold(`🧠 Brain (step ${i + 1})`)}  ${step.brain}`);
    console.log(`${c.bold("🖐  Hands")}  ${c.cyan(step.task)}`);
    if (mock) mock.opts.workMs = 2200;
    const job = engine.submit({
      task: step.task,
      app: step.app,
      expectedText: step.expected,
      timeoutSeconds: 60,
      screenshot: false,
      client: "demo",
      approval: { required: false, reasons: [], status: "not_needed" },
    });
    let last: JobState | undefined;
    const started = Date.now();
    while (!TERMINAL.has(engine.get(job.id)!.state)) {
      const s = engine.get(job.id)!.state;
      if (s !== last) {
        if (s === "awaiting_return" && !mock) console.log(c.yellow("   Press Return in the Skydive field to start."));
        console.log(`   ${icon[s] ?? "•"} ${s.replace(/_/g, " ")} ${c.dim(`+${((Date.now() - started) / 1000).toFixed(1)}s`)}`);
        last = s;
      }
      await sleep(100);
    }
    const v = view(engine.get(job.id)!);
    const ok = v.state === "completed" && v.verified !== false;
    console.log(`   ${icon[v.state]} ${c.bold(v.state)}${v.verified ? c.green(" · verified") : ""} ${c.dim(`${(v.elapsed_ms / 1000).toFixed(1)}s`)}`);
    if (v.evidence.expected_text) console.log(c.dim(`   evidence: "${v.evidence.expected_text}" ${v.evidence.expected_text_found ? "appeared" : "did not appear"} on screen`));
    if (!ok) {
      console.log(c.yellow(`   next: ${v.next}`));
      return 1;
    }
    if (step.after) console.log(`${c.bold("🧠 Brain")}  ${step.after}`);
  }
  console.log(c.green(c.bold("\n🪂 Landed. Brain and hands, in tandem.\n")));
  return 0;
}

export async function demo(flags: { mock: boolean }): Promise<number> {
  console.log(c.bold("\n🪂 Skydive Tandem demo") + c.dim(flags.mock ? "  (simulated Skydive)" : "  (real Skydive)"));
  if (flags.mock) {
    const mock = new MockDriver({ workMs: 2200 });
    const engine = new Engine({
      driver: mock,
      lock: new DesktopLock(join(tmpdir(), `skydive-tandem-demo-${process.pid}.lock`)),
      settleMs: 600,
    });
    return runSteps(engine, MOCK_SCRIPT, mock);
  }
  if (process.platform !== "darwin") {
    console.log(c.yellow("The real demo needs macOS with Skydive. Run it with --mock here."));
    return 1;
  }
  spawnSync("/usr/bin/open", ["-a", "Calculator"]);
  await sleep(1500);
  const engine = new Engine({ driver: new MacDriver(), input: inputMode, lock: new DesktopLock(paths.lock), journal: paths.journal });
  return runSteps(engine, [
    {
      brain: "Your agent wants a number it cannot compute itself (pretend).",
      task: "Calculate 37 times 17 in Calculator, show the result, then stop.",
      app: "com.apple.calculator",
      expected: "629",
      after: "The bridge saw 629 in Calculator's window. The agent continues.",
    },
  ]);
}
