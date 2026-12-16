/**
 * Opt-in HTTP mode for assistants that live outside this Mac (Meta Muse, a Pickle mini app,
 * ChatGPT Actions, Claude custom connectors, your own scripts).
 *
 *   GET  /health                       no auth
 *   GET  /openapi.json                 no auth
 *   GET  /v1/status                    bearer token
 *   GET  /v1/apps
 *   POST /v1/jobs                      { task, app, expected_text?, timeout_seconds?, screenshot? }
 *   GET  /v1/jobs?limit=10
 *   GET  /v1/jobs/{id}?wait=30
 *   POST /v1/jobs/{id}/cancel
 *   GET  /v1/jobs/{id}/screenshot      image/png
 *   POST /mcp                          MCP streamable HTTP (stateless)
 *
 * Safety: off unless started with `serve --http`; binds 127.0.0.1 by default; every call but
 * /health and /openapi.json needs the bearer token; no CORS headers, so web pages cannot call
 * it; and every job that arrives here waits for a person to click Approve in a native dialog
 * on the Mac, unless SKYDIVE_TANDEM_HTTP_APPROVAL=risky says otherwise.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { view, TERMINAL, type ApprovalPlan, type Engine } from "./engine.js";
import { assessRisk, MAX_TASK_CHARS, namesTheMac, needsApproval, oneLine } from "./policy.js";
import { createMcpServer, remoteScreenshot, type ServerConfig } from "./server.js";
import { openApiSpec } from "./openapi.js";

export function loadOrCreateToken(file: string): string {
  if (process.env.SKYDIVE_TANDEM_TOKEN) return process.env.SKYDIVE_TANDEM_TOKEN;
  const saved = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (saved) return saved;
  mkdirSync(dirname(file), { recursive: true });
  const token = "skt_" + randomBytes(24).toString("base64url");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return token;
}

/** The token that counts right now, so a rotated one stops working at once. Empty when there is none. */
export function currentToken(file: string): string {
  if (process.env.SKYDIVE_TANDEM_TOKEN) return process.env.SKYDIVE_TANDEM_TOKEN;
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body, null, 2));
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("body_too_large");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export interface HttpOptions {
  host: string;
  port: number;
  /** The bearer token, or a function that looks it up for every request. No token lets nobody in. */
  token: string | (() => string);
  /** Hostnames accepted in the Host header, e.g. a tunnel's name. localhost is always accepted. */
  allowedHosts: string[];
  publicUrl?: string;
}

export function createHttpServer(engine: Engine, config: ServerConfig, opts: HttpOptions) {
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", ...opts.allowedHosts.map((h) => h.toLowerCase())]);
  const maxWait = config.maxWaitSeconds;
  /** Open MCP requests by client and id. Every request has its own server, so a cancellation has to be brought to the right one. */
  const open = new Map<string, Set<{ transport: StreamableHTTPServerTransport; res: ServerResponse }>>();

  return createServer(async (req, res) => {
    try {
      const host = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
      if (!hosts.has(host)) return send(res, 421, { error: "host_not_allowed", hint: "Add it with --allow-host" });
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && path === "/openapi.json")
        return send(res, 200, openApiSpec(opts.publicUrl ?? `http://${opts.host}:${opts.port}`));
      if (!authorized(req, typeof opts.token === "function" ? opts.token() : opts.token)) return send(res, 401, { error: "unauthorized" });

      if (path === "/mcp") {
        const body = req.method === "POST" ? await readBody(req, 256 * 1024) : undefined;
        const message = body as { id?: string | number; method?: string; params?: { requestId?: string | number } } | undefined;
        // Clients count their requests from the same number, so each gets a name with its first answer and sends it along.
        if (message?.method === "initialize") res.setHeader("mcp-session-id", randomUUID());
        const key = (id: string | number) => JSON.stringify([req.headers["mcp-session-id"] ?? "", id]);
        if (message?.method === "notifications/cancelled") {
          const asked = open.get(key(message.params?.requestId ?? ""));
          // Clients that send no name can share an id. Then nobody knows which one is meant, and `skydive_cancel` still works.
          if (asked?.size === 1)
            for (const call of asked) {
              call.transport.onmessage?.(body as JSONRPCMessage);
              // A cancelled request gets no answer from its server, and an open one would block the client's next.
              if (!call.res.headersSent) send(call.res, 200, { jsonrpc: "2.0", id: message.params?.requestId, error: { code: -32800, message: "Request cancelled" } });
            }
          res.writeHead(202).end();
          return;
        }
        const mcp = createMcpServer(engine, config);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        const mine = message?.id === undefined ? undefined : key(message.id);
        const call = { transport, res };
        if (mine) open.set(mine, (open.get(mine) ?? new Set()).add(call));
        res.on("close", () => {
          const same = mine ? open.get(mine) : undefined;
          if (same?.delete(call) && !same.size) open.delete(mine!);
          void transport.close();
          void mcp.close();
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === "GET" && path === "/v1/status") {
        const status = await engine.driver.status().catch((e) => ({ error: e.code ?? String(e) }));
        return send(res, 200, { skydive: status, desktop_lock: engine.opts.lock.read(), driver: engine.driver.name });
      }
      if (req.method === "GET" && path === "/v1/apps") {
        return send(res, 200, { apps: await engine.driver.apps() });
      }
      if (req.method === "GET" && path === "/v1/jobs") {
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 10) || 10, 1), 50);
        return send(res, 200, { jobs: engine.list(limit).map(view) });
      }
      if (req.method === "POST" && path === "/v1/jobs") {
        const body = (await readBody(req)) as Record<string, unknown> | undefined;
        const task = oneLine(String(body?.task ?? ""));
        const app = String(body?.app ?? "").trim();
        if (!task || task.length > MAX_TASK_CHARS || !app || app.length > 200)
          return send(res, 400, { error: "invalid_request", hint: "task (1-1200 chars) and app are required" });
        const timeout = Number(body?.timeout_seconds ?? config.defaultTimeoutSeconds);
        if (!Number.isInteger(timeout) || timeout < 5 || timeout > 1800) return send(res, 400, { error: "invalid_timeout" });
        const risk = assessRisk(`${task} ${app}`, String(body?.expected_text ?? ""));
        if (risk.level === "blocked") return send(res, 403, { state: "rejected", error: "blocked_by_policy", reasons: risk.reasons });
        const simulated = risk.level === "risky" && !namesTheMac(task) && (await engine.driver.simulator(app));
        const required = needsApproval(config.approvalMode, risk, body?.require_approval === true || remoteScreenshot(config, body?.screenshot === true), app, undefined, simulated);
        const approval: ApprovalPlan = { required, reasons: risk.reasons, status: required ? "pending" : "not_needed" };
        const expected = typeof body?.expected_text === "string" ? body.expected_text.trim().slice(0, 200) : undefined;
        const client = typeof body?.client === "string" ? `http:${body.client.slice(0, 40)}` : "http";
        const job = engine.submit({
          task,
          app,
          expectedText: expected || undefined,
          timeoutSeconds: timeout,
          screenshot: body?.screenshot === true,
          client,
          approval,
          simulated,
        });
        const wait = Math.min(Number(body?.wait_seconds ?? 0) || 0, maxWait);
        const after = await engine.waitFor(job.id, wait * 1000);
        return send(res, TERMINAL.has(after!.state) ? 200 : 202, view(after!));
      }
      const m = path.match(/^\/v1\/jobs\/(sky_[a-f0-9]+)(\/cancel|\/screenshot)?$/);
      if (m) {
        const [, id, action] = m;
        const job = engine.get(id);
        if (!job) return send(res, 404, { error: "unknown_job" });
        if (req.method === "POST" && action === "/cancel") {
          const ok = engine.cancel(id);
          return send(res, 200, { cancel_requested: ok, ...view((await engine.waitFor(id, 5000))!) });
        }
        if (req.method === "GET" && action === "/screenshot") {
          if (!job.screenshotPath || !existsSync(job.screenshotPath)) return send(res, 404, { error: "no_screenshot" });
          res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
          return res.end(readFileSync(job.screenshotPath));
        }
        if (req.method === "GET" && !action) {
          const wait = Math.min(Number(url.searchParams.get("wait") ?? 0) || 0, maxWait);
          return send(res, 200, view((await engine.waitFor(id, wait * 1000))!));
        }
      }
      return send(res, 404, { error: "not_found" });
    } catch (err) {
      if (!res.headersSent) send(res, 400, { error: (err as Error).message || "bad_request" });
    }
  });
}
