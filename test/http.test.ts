import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpServer } from "../src/http.js";
import type { ServerConfig } from "../src/server.js";
import { setup } from "./helpers.js";

const config: ServerConfig = { origin: "http", approvalMode: "always", maxWaitSeconds: 5, defaultTimeoutSeconds: 5, screenshotDefault: false };
const TOKEN = "skt_test_token_123";

const { engine, driver } = setup({}, { approver: async (r) => ({ approved: !/decline/.test(r.task), via: "macos_dialog" }) });
const server = createHttpServer(engine, config, { host: "127.0.0.1", port: 0, token: TOKEN, allowedHosts: [] });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

test("health and the OpenAPI spec are public", async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
  const spec = await (await fetch(`${base}/openapi.json`)).json();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/v1/jobs"].post);
});

test("everything else needs the token", async () => {
  assert.equal((await fetch(`${base}/v1/status`)).status, 401);
  assert.equal((await fetch(`${base}/v1/status`, { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await fetch(`${base}/v1/status`, { headers: auth })).status, 200);
});

test("an unknown Host header is refused (DNS rebinding)", async () => {
  const { request } = await import("node:http");
  const status = await new Promise<number>((resolve) => {
    const req = request(`${base}/health`, { headers: { host: "evil.example" } }, (res) => resolve(res.statusCode!));
    req.end();
  });
  assert.equal(status, 421);
});

test("REST: create a job, approve on the Mac, poll the result", async () => {
  const created = await fetch(`${base}/v1/jobs`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ task: "Calculate 37 times 17", app: "Calculator", expected_text: "629", client: "pickle" }),
  });
  assert.equal(created.status, 202);
  const job = await created.json();
  assert.equal(job.client, "http:pickle");
  assert.equal(job.approval.required, true, "http jobs always need approval by default");
  const done = await (await fetch(`${base}/v1/jobs/${job.job_id}?wait=5`, { headers: auth })).json();
  assert.equal(done.state, "completed");
  assert.equal(done.verified, true);
  assert.equal(done.approval.via, "macos_dialog");
});

test("REST: a declined approval never reaches Skydive", async () => {
  const before = driver.submitted.length;
  const res = await fetch(`${base}/v1/jobs`, { method: "POST", headers: auth, body: JSON.stringify({ task: "decline me", app: "Freeform", wait_seconds: 5 }) });
  const job = await res.json();
  assert.equal(job.state, "rejected");
  assert.equal(driver.submitted.length, before);
});

test("REST: blocked tasks get 403, bad input 400", async () => {
  const blocked = await fetch(`${base}/v1/jobs`, { method: "POST", headers: auth, body: JSON.stringify({ task: "enter the credit card number", app: "Safari" }) });
  assert.equal(blocked.status, 403);
  const bad = await fetch(`${base}/v1/jobs`, { method: "POST", headers: auth, body: JSON.stringify({ app: "Safari" }) });
  assert.equal(bad.status, 400);
});

test("MCP over streamable HTTP with the token", async () => {
  const client = new Client({ name: "muse", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === "skydive_run"));
  const r: any = await client.callTool({ name: "skydive_run", arguments: { task: "Draw a tree", app: "Freeform" } });
  assert.equal(JSON.parse(r.content[0].text).state, "completed");
  await client.close();
});
