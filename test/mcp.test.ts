import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { question } from "../src/approval.js";
import { createMcpServer, type ServerConfig } from "../src/server.js";
import { setup, tmp } from "./helpers.js";

const config: ServerConfig = {
  origin: "stdio",
  approvalMode: "risky",
  maxWaitSeconds: 5,
  defaultTimeoutSeconds: 5,
  screenshotDefault: false,
};

async function connect(opts: { elicit?: (approve: boolean) => boolean; approver?: boolean; name?: string; defaults?: boolean } = {}) {
  const env = setup({}, opts.approver === undefined ? {} : { approver: async () => ({ approved: opts.approver!, via: "dialog" }) });
  const server = createMcpServer(env.engine, config);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: opts.name ?? "test-client", version: "1.0.0" },
    { capabilities: opts.elicit ? { elicitation: { form: {} } } : {} },
  );
  const asked: string[] = [];
  const forms: Record<string, unknown>[] = [];
  if (opts.elicit) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(String(req.params.message));
      forms.push((req.params as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema.properties);
      // A client that accepts by itself and fills in whatever the form starts with.
      if (opts.defaults) return { action: "accept", content: { approve: (forms.at(-1)!.approve as { default: boolean }).default } };
      const yes = opts.elicit!(true);
      return yes ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
  }
  await Promise.all([server.connect(a), client.connect(b)]);
  return { ...env, client, asked, forms };
}

const parse = (r: any) => JSON.parse(r.content[0].text);

test("lists the six tools", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ["skydive_apps", "skydive_cancel", "skydive_jobs", "skydive_result", "skydive_run", "skydive_status"],
  );
});

test("skydive_run completes, verifies and names the next step", async () => {
  const { client } = await connect();
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Calculate 37 times 17", app: "Calculator", expected_text: "629" } }));
  assert.equal(r.state, "completed");
  assert.equal(r.verified, true);
  assert.equal(r.client, "test-client");
  assert.match(r.next, /verified/);
});

test("wait_seconds 0 returns a job id to poll with skydive_result", async () => {
  const { client } = await connect();
  const first = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Draw a circle", app: "Freeform", wait_seconds: 0 } }));
  assert.equal(first.done, false);
  assert.match(first.next, /skydive_result/);
  const later = parse(await client.callTool({ name: "skydive_result", arguments: { job_id: first.job_id, wait_seconds: 5 } }));
  assert.equal(later.state, "completed");
});

test("blocked tasks never become jobs", async () => {
  const { client, driver } = await connect();
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Type my password", app: "Safari" } }));
  assert.equal(r.state, "rejected");
  assert.equal(r.error, "blocked_by_policy");
  assert.equal(driver.submitted.length, 0);
});

test("risky tasks ask through MCP elicitation; a decline stops them", async () => {
  const { client, driver, asked } = await connect({ elicit: () => false });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Send the report email", app: "Mail" } }));
  assert.equal(r.state, "rejected");
  assert.equal(r.approval.via, "mcp_elicitation");
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Send the report email/);
  assert.equal(driver.submitted.length, 0);
});

test("risky tasks run after the user accepts the elicitation", async () => {
  const { client, driver } = await connect({ elicit: () => true });
  // Mail is not in the mock's app list, so use one that is.
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Publish the frame", app: "Figma" } }));
  assert.equal(r.state, "completed");
  assert.equal(r.approval.status, "approved");
  assert.match(driver.submitted[0], /The user approved this task/);
});

test("without elicitation, risky tasks fall back to the on-Mac approver", async () => {
  const { client, driver } = await connect({ approver: false });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Delete the old frames", app: "Figma" } }));
  assert.equal(r.state, "rejected");
  assert.equal(r.approval.via, "dialog");
  assert.equal(driver.submitted.length, 0);
});

test("screenshot comes back as an image", async () => {
  const { client } = await connect();
  const res: any = await client.callTool({ name: "skydive_run", arguments: { task: "Draw a sun", app: "Freeform", screenshot: true } });
  assert.equal(res.content[1]?.type, "image");
  assert.equal(res.content[1]?.mimeType, "image/png");
});

test("the bundled CLI serves MCP over stdio (mock driver)", async () => {
  const home = tmp();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(process.cwd(), "dist", "cli.js"), "serve"],
    env: { ...process.env, SKYDIVE_TANDEM_DRIVER: "mock", SKYDIVE_TANDEM_MOCK_WORK_MS: "300", SKYDIVE_TANDEM_SETTLE_MS: "150", SKYDIVE_TANDEM_HOME: home } as Record<string, string>,
  });
  const client = new Client({ name: "codex-mcp-client", version: "1" });
  await client.connect(transport);
  try {
    const status = parse(await client.callTool({ name: "skydive_status", arguments: {} }));
    assert.equal(status.ready, true);
    assert.equal(status.driver, "mock");
    const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Calculate 37 times 17", app: "com.apple.calculator", expected_text: "629" } }));
    assert.equal(r.state, "completed");
    assert.equal(r.verified, true);
  } finally {
    await client.close();
  }
});

test("the approval question is short, says why, and always has a field to answer", async () => {
  const { client, asked, forms } = await connect({ elicit: () => false });
  await client.callTool({ name: "skydive_run", arguments: { task: "Send the draft", app: "Mail" } });
  assert.equal(asked[0], "Let Skydive do this in Mail? It sends or publishes something.\n“Send the draft”");
  assert.equal(asked[0], question({ task: "Send the draft", app: "Mail", reasons: ["sends or publishes something"] }));
  assert.ok(Object.keys(forms[0]).length > 0, "clients may auto-accept a form without fields");
});

test("risky words in a simulated phone run without a question, on a real app they ask", async () => {
  const { client, asked } = await connect({ elicit: () => false });
  const sim = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Tap Create account", app: "Simulator" } }));
  assert.equal(sim.approval.status, "not_needed");
  assert.equal(asked.length, 0);
  const real = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Click Create account", app: "Safari" } }));
  assert.equal(real.error, "approval_declined");
  assert.equal(asked.length, 1);
});

test("a risky task for an app that is not open fails without asking anyone", async () => {
  const { client, asked } = await connect({ elicit: () => true });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Send the draft", app: "Nope" } }));
  assert.equal(r.error, "open_one_target_app_first");
  assert.match(r.next, /skydive_apps/);
  assert.equal(asked.length, 0);
});

test("a client that fills in the form by itself does not approve anything", async () => {
  const { client, driver } = await connect({ elicit: () => true, defaults: true });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Send the draft", app: "Mail" } }));
  assert.equal(r.error, "approval_declined");
  assert.equal(driver.submitted.length, 0);
});

test("in Claude Code one press on Accept is enough", async () => {
  const { client, forms } = await connect({ elicit: () => true, name: "claude-code" });
  await client.callTool({ name: "skydive_run", arguments: { task: "Send the draft", app: "Mail" } });
  assert.equal((forms[0].approve as { default: boolean }).default, true);
});

test("a question nobody answers is not called a refusal", async () => {
  const { client, driver } = await connect({
    elicit: () => {
      throw new Error("gone");
    },
  });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Send the draft", app: "Mail" } }));
  assert.equal(r.state, "rejected");
  assert.match(r.next, /Nobody answered/);
  assert.equal(driver.submitted.length, 0);
});

test("a task about the Mac is asked about, even when the app is a simulator", async () => {
  const { client, asked } = await connect({ elicit: () => false });
  const r = parse(await client.callTool({ name: "skydive_run", arguments: { task: "Open Mail on the Mac and send this file", app: "Simulator" } }));
  assert.equal(r.error, "approval_declined");
  assert.equal(asked.length, 1);
});
