/**
 * The MCP face of the bridge. The same tools serve Claude Code, Codex and any other MCP
 * client, over stdio or (opt-in) streamable HTTP.
 */
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { clientSupportsElicitation, elicitApproval } from "./approval.js";
import { failHint, TERMINAL, view, type ApprovalPlan, type Engine, type Job } from "./engine.js";
import { assessRisk, MAX_TASK_CHARS, namesTheMac, needsApproval, oneLine, type ApprovalMode } from "./policy.js";
import { VERSION } from "./version.js";

export interface ServerConfig {
  approvalMode: ApprovalMode;
  /** Longest a single tool call blocks. Codex cancels MCP calls after 60 s by default. */
  maxWaitSeconds: number;
  defaultTimeoutSeconds: number;
  screenshotDefault: boolean;
  /** stdio may ask through the client. http always asks on the Mac itself. */
  origin: "stdio" | "http";
}

export const INSTRUCTIONS = `Skydive Tandem hands desktop work to OpenAI Skydive on this Mac and reports back.
You are the brain, Skydive is the hands. Use it for UI work your own tools cannot do: clicking through apps, simulators, Figma, drawing and video editors.

How to work in tandem:
1. Do everything you can with your own tools first (code, CLI, files, APIs).
2. Make sure the target app is open (skydive_apps lists running apps).
3. skydive_status shows start_mode. "auto": tasks start by themselves. "return": a person starts each task, so tell the user to stay at the Mac and ask them to press Return in Skydive when a job is "awaiting_return". Never press it yourself.
4. Call skydive_run with ONE small, concrete UI task and, when you can, expected_text that only appears on success.
5. Read the result. If state is not "completed" with verified true, check with your own tools (screenshot, logs, files) before you continue.
6. Fix what you found with your own tools, then hand the next small step back to Skydive.

Rules: one task at a time; never put passwords, codes or card numbers in a task; never retry an "uncertain" job without looking first; a task that sends, deletes, pays or publishes waits for the user's approval.`;

const runShape = {
  task: z
    .string()
    .min(1)
    .max(MAX_TASK_CHARS)
    .describe("One concrete UI task in plain words, e.g. 'In the Simulator, tap Sign up and type a 300-character name'."),
  app: z
    .string()
    .min(1)
    .max(200)
    .describe("Target app: macOS bundle id (com.apple.iphonesimulator) or app name (Simulator). It must already be open."),
  expected_text: z
    .string()
    .max(200)
    .optional()
    .describe("Text that appears in the target window only when the task succeeded. Used to verify the result."),
  timeout_seconds: z.number().int().min(5).max(1800).optional().describe("Stop Skydive after this long. Default 120."),
  wait_seconds: z
    .number()
    .int()
    .min(0)
    .max(600)
    .optional()
    .describe("How long this call waits for the result. If the job is still running, call skydive_result later."),
  screenshot: z.boolean().optional().describe("Attach a screenshot of the screen when the job ends."),
  require_approval: z.boolean().optional().describe("Ask the user before running, even if the task looks harmless."),
};

function render(job: Job | undefined, extra?: Record<string, unknown>): CallToolResult {
  if (!job) return { content: [{ type: "text", text: JSON.stringify({ error: "unknown_job" }) }], isError: true };
  const body = { ...view(job), ...extra };
  const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(body, null, 2) }];
  if (TERMINAL.has(job.state) && job.screenshotPath) {
    try {
      content.push({ type: "image", data: readFileSync(job.screenshotPath).toString("base64"), mimeType: "image/png" });
    } catch {
      /* the file may have been cleaned up */
    }
  }
  return { content };
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

/** A picture of the whole screen that leaves this Mac is asked about, unless the owner turned questions off. */
export function remoteScreenshot(config: ServerConfig, screenshot: boolean): boolean {
  return config.origin === "http" && screenshot && config.approvalMode !== "never";
}

export function createMcpServer(engine: Engine, config: ServerConfig): McpServer {
  const mcp = new McpServer({ name: "skydive-tandem", version: VERSION }, { instructions: INSTRUCTIONS });
  const clientName = () => mcp.server.getClientVersion()?.name ?? (config.origin === "http" ? "http-client" : "mcp-client");
  const clampWait = (s: number | undefined) => Math.min(s ?? config.maxWaitSeconds, config.maxWaitSeconds);

  mcp.registerTool(
    "skydive_status",
    {
      title: "Skydive status",
      description: "Check whether Skydive is installed, permitted, idle and ready. Changes nothing on screen.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      let skydive: unknown;
      let ready = false;
      try {
        const s = await engine.driver.status();
        skydive = s;
        ready = s.trusted && s.installed && !s.working && !s.draft && !s.voice;
      } catch (err) {
        skydive = { error: (err as { code?: string }).code ?? String(err) };
      }
      const active = engine.list(50).filter((j) => !TERMINAL.has(j.state));
      return json({
        ready,
        skydive,
        driver: engine.driver.name,
        start_mode: engine.opts.start(),
        desktop_lock: engine.opts.lock.read(),
        active_jobs: active.map((j) => ({ job_id: j.id, state: j.state, task: j.task })),
        approval_mode: config.approvalMode,
        max_wait_seconds: config.maxWaitSeconds,
        version: VERSION,
      });
    },
  );

  mcp.registerTool(
    "skydive_apps",
    {
      title: "List open apps",
      description: "List the apps open on this Mac with their bundle ids, to pick the `app` for skydive_run.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json({ apps: await engine.driver.apps() });
      } catch (err) {
        return { ...json({ error: (err as { code?: string }).code ?? String(err) }), isError: true };
      }
    },
  );

  mcp.registerTool(
    "skydive_run",
    {
      title: "Hand a task to Skydive",
      description:
        "Hand one UI task to OpenAI Skydive, which uses the real screen, mouse and keyboard of this Mac. " +
        "In start_mode return, the user presses Return in Skydive to start it; in auto it starts by itself. Queues the task, waits up to wait_seconds, and returns the job with its state, verification and next step. " +
        "Tasks that send, publish, delete, pay or change settings wait for the user's approval. Uses the user's Skydive allowance.",
      inputSchema: runShape,
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (args, extra) => {
      const task = oneLine(args.task);
      if (!task) return json({ state: "rejected", error: "empty_task" });
      const client = clientName();
      const signal = (extra as Extra)?.signal;
      const risk = assessRisk(`${task} ${args.app}`, args.expected_text);
      if (risk.level === "blocked") {
        return json({
          state: "rejected",
          done: true,
          error: "blocked_by_policy",
          reasons: risk.reasons,
          next: "Never hand credentials or card details to Skydive. Ask the user to do this step themselves.",
        });
      }
      const simulated = risk.level === "risky" && !namesTheMac(task) && (await engine.driver.simulator(args.app));
      const screenshot = args.screenshot ?? config.screenshotDefault;
      const required = needsApproval(config.approvalMode, risk, args.require_approval || remoteScreenshot(config, screenshot), args.app, undefined, simulated);
      const approval: ApprovalPlan = { required, reasons: risk.reasons, status: required ? "pending" : "not_needed" };
      if (required) {
        // Do not bother a person about a task that cannot start.
        const code = await engine.driver.target({ app: args.app }).then(() => "", (err) => (err as { code?: string }).code);
        if (code === "open_one_target_app_first")
          return json({ state: "failed", done: true, verified: null, error: code, next: failHint(code) });
      }
      if (required && config.origin === "stdio" && clientSupportsElicitation(mcp.server)) {
        const answer = await elicitApproval(mcp.server, { task, app: args.app, reasons: risk.reasons, client, screenshot }, signal);
        approval.status = answer.approved ? "approved" : "declined";
        approval.via = answer.via;
      }
      if (signal?.aborted) return json({ state: "cancelled", done: true, error: "cancelled_before_start", next: "Cancelled." });
      const job = engine.submit({
        task,
        app: args.app,
        expectedText: args.expected_text?.trim() || undefined,
        timeoutSeconds: args.timeout_seconds ?? config.defaultTimeoutSeconds,
        screenshot,
        client,
        approval,
        simulated,
      });
      // The caller gave up on this call and never learned the job id, so nobody could stop the job later.
      const giveUp = () => engine.cancel(job.id);
      signal?.addEventListener("abort", giveUp, { once: true });
      try {
        return render(await waitWithProgress(engine, job.id, clampWait(args.wait_seconds), extra));
      } finally {
        signal?.removeEventListener("abort", giveUp);
      }
    },
  );

  mcp.registerTool(
    "skydive_result",
    {
      title: "Get a Skydive job result",
      description: "Get a job's state and result. Waits up to wait_seconds for it to finish.",
      inputSchema: {
        job_id: z.string().min(1),
        wait_seconds: z.number().int().min(0).max(600).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) => render(await waitWithProgress(engine, args.job_id, clampWait(args.wait_seconds), extra)),
  );

  mcp.registerTool(
    "skydive_cancel",
    {
      title: "Cancel a Skydive job",
      description: "Cancel a queued job, or press Stop in Skydive for a running one. Finished actions are not undone.",
      inputSchema: { job_id: z.string().min(1) },
    },
    async (args) => {
      const ok = engine.cancel(args.job_id);
      const job = await engine.waitFor(args.job_id, 5000);
      return render(job, { cancel_requested: ok });
    },
  );

  mcp.registerTool(
    "skydive_jobs",
    {
      title: "Recent Skydive jobs",
      description: "List recent jobs from this session, newest first.",
      inputSchema: { limit: z.number().int().min(1).max(50).optional() },
      annotations: { readOnlyHint: true },
    },
    async (args) => json({ jobs: engine.list(args.limit ?? 10).map(view) }),
  );

  return mcp;
}

type Extra = {
  _meta?: { progressToken?: string | number };
  sendNotification: (n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;
  signal?: AbortSignal;
};

async function waitWithProgress(engine: Engine, id: string, seconds: number, extra: unknown) {
  const ex = extra as Extra;
  const token = ex?._meta?.progressToken;
  let timer: NodeJS.Timeout | undefined;
  if (token !== undefined) {
    let tick = 0;
    timer = setInterval(() => {
      const job = engine.get(id);
      if (!job) return;
      tick++;
      ex.sendNotification({
        method: "notifications/progress",
        params: { progressToken: token, progress: tick, message: `Skydive job ${id}: ${job.state.replace(/_/g, " ")}` },
      }).catch(() => undefined);
    }, 2000);
  }
  try {
    return await engine.waitFor(id, seconds * 1000);
  } finally {
    if (timer) clearInterval(timer);
  }
}
