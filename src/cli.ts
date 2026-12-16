/**
 * skydive-tandem: hand desktop work from Claude Code, Codex or any AI assistant to OpenAI Skydive.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHttpServer, currentToken, loadOrCreateToken } from "./http.js";
import { setStartMode, startMode } from "./config.js";
import { DesktopLock } from "./lock.js";
import { paths } from "./paths.js";
import { makeConfig, makeDriver, makeEngine } from "./runtime.js";
import { createMcpServer } from "./server.js";
import { BUNDLED_SKYDIVE, codexCommand, color as c, onPath, setup, uninstall, SERVER_NAME } from "./setup.js";
import { demo } from "./demo.js";
import { VERSION } from "./version.js";

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
const has = (flag: string) => argv.includes(flag);
const opt = (flag: string) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const opts = (flag: string) => argv.flatMap((a, i) => (a === flag && argv[i + 1] ? [argv[i + 1]] : []));

const HELP = `${c.bold("🪂 skydive-tandem")} ${VERSION}
Hand desktop work from Claude Code, Codex or any AI assistant to OpenAI Skydive.

  setup            Install for Claude Code + Codex on this Mac (asks first; --auto: hands-free)
  start [mode]     Show or set how tasks start: return (you press it) or auto (hands-free)
  doctor           Check permissions, Skydive and registrations
  demo [--mock]    Watch the tandem loop (--mock runs on any OS)
  serve            MCP server over stdio (what Claude Code / Codex run)
  serve --http     Serve REST + MCP over HTTP instead for other assistants (token required)
  stop             Press Stop in Skydive right now
  unlock           Free the desktop lock after a crash
  token [--rotate] Print the HTTP bearer token
  uninstall        Remove registrations and skills (--purge also deletes ~/.skydive-tandem)

Docs: https://github.com/junhyeongkim2/skydive-tandem`;

async function serve(): Promise<number> {
  const engine = makeEngine();
  // Run until the client leaves or someone presses Ctrl-C. Nobody would watch a job after that, so stop Skydive first.
  const untilLeft = (also: (leave: () => void) => void, close?: () => void) =>
    new Promise<number>((resolve) => {
      const leave = () => {
        close?.();
        void engine.shutdown().then(() => resolve(0));
      };
      also(leave);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, leave);
    });
  if (has("--http")) {
    const host = opt("--host") ?? "127.0.0.1";
    const port = Number(opt("--port") ?? 7788);
    loadOrCreateToken(paths.token);
    const config = makeConfig("http");
    const server = createHttpServer(engine, config, {
      host,
      port,
      token: () => currentToken(paths.token),
      allowedHosts: opts("--allow-host"),
      publicUrl: opt("--public-url"),
    });
    server.listen(port, host, () => {
      console.error(c.bold(`\n🪂 Skydive Tandem HTTP on http://${host}:${port}`));
      console.error(`   REST: /v1/jobs   MCP: /mcp   Spec: /openapi.json`);
      console.error(`   Token: ${c.dim(paths.token)} (send as "Authorization: Bearer …")`);
      console.error(`   Approval: ${config.approvalMode === "always" ? "every job asks you on this Mac" : config.approvalMode}`);
      if (host !== "127.0.0.1" && host !== "localhost")
        console.error(c.yellow("   ⚠ Listening beyond this Mac. Anyone with the token can ask to drive your desktop."));
    });
    return untilLeft(() => undefined, () => server.close());
  }
  const mcp = createMcpServer(engine, makeConfig("stdio"));
  await mcp.connect(new StdioServerTransport());
  return untilLeft((leave) => {
    for (const event of ["end", "close"] as const) process.stdin.once(event, leave);
  });
}

async function doctor(): Promise<number> {
  const line = (ok: boolean | null, label: string, hint = "") =>
    console.log(`  ${ok === null ? c.yellow("•") : ok ? c.green("✓") : c.red("✗")} ${label}${hint ? c.dim("  " + hint) : ""}`);
  console.log(c.bold("\n🪂 skydive-tandem doctor\n"));
  line(process.platform === "darwin", `macOS`, process.platform === "darwin" ? "" : `this is ${process.platform}: only demo --mock works here`);
  line(Number(process.versions.node.split(".")[0]) >= 20, `Node ${process.versions.node}`);
  line(existsSync(paths.helper), "Native helper", paths.helper);
  let bad = 0;
  if (existsSync(paths.helper)) {
    try {
      const s = await makeDriver().status();
      line(s.trusted, "Accessibility permission", s.trusted ? "" : "System Settings → Privacy & Security → Accessibility → your terminal app");
      const hint = existsSync(BUNDLED_SKYDIVE)
        ? "it is in your ChatGPT app but not set up yet: open Skydive from ChatGPT and finish its first-run steps"
        : "update the ChatGPT app, then open Skydive from it once";
      line(s.installed, "Skydive app found and signed by OpenAI", s.installed ? "" : hint);
      if (s.installed) {
        // Not running is fine: the bridge opens Skydive when it submits a task.
        line(s.running || null, "Skydive running", s.running ? "" : "starts with the first task");
        if (s.running) line(!s.working && !s.draft && !s.voice, "Skydive idle", s.draft ? "clear the text in its field" : "");
      }
      line(null, startMode() === "auto" ? "Tasks start by themselves" : "Tasks start when you press Return in Skydive", "change with: start auto | start return");
      if (!s.trusted || !s.installed) bad++;
    } catch (err) {
      line(false, "Helper status", (err as { code?: string }).code ?? String(err));
      bad++;
    }
  } else bad++;
  for (const [label, bin] of [
    ["Claude Code", onPath("claude") ? "claude" : null],
    ["Codex", codexCommand()],
  ] as const) {
    if (!bin) line(null, `${label} not found`);
    else {
      const ok = spawnSync(bin, ["mcp", "get", SERVER_NAME], { stdio: "ignore" }).status === 0;
      line(ok, `${label} has "${SERVER_NAME}"`, ok ? "" : "run setup again");
    }
  }
  const holder = new DesktopLock(paths.lock).read();
  line(!holder, "Desktop lock free", holder ? `held by ${holder.client} (pid ${holder.pid}) since ${holder.since}` : "");
  console.log("");
  return bad ? 1 : 0;
}

async function main(): Promise<number> {
  switch (cmd) {
    case "serve":
      return serve();
    case "setup":
      return setup({
        yes: has("--yes") || has("-y"),
        dryRun: has("--dry-run"),
        claude: !has("--no-claude"),
        codex: !has("--no-codex"),
        skills: !has("--no-skills"),
        force: has("--force"),
        auto: has("--auto"),
        replace: has("--replace"),
      });
    case "start": {
      const mode = argv[1];
      if (mode !== undefined) {
        if (mode !== "auto" && mode !== "return") {
          console.log('Use "start auto" or "start return".');
          return 1;
        }
        setStartMode(mode);
      }
      console.log(
        startMode() === "auto"
          ? "auto: tasks start by themselves. Skydive's microphone turns on for about a second before each one."
          : "return: you press Return in Skydive to start each task.",
      );
      return 0;
    }
    case "uninstall":
      return uninstall({ dryRun: has("--dry-run"), purge: has("--purge") });
    case "doctor":
      return doctor();
    case "demo":
      return demo({ mock: has("--mock") || process.platform !== "darwin" });
    case "stop": {
      const d = makeDriver();
      const s = await d.status().catch(() => null);
      const ok = s?.pid ? await d.stop(s.pid) : false;
      console.log(ok ? "Pressed Stop in Skydive." : "Skydive was not running a task (or could not be reached).");
      return ok ? 0 : 1;
    }
    case "unlock": {
      const holder = new DesktopLock(paths.lock).forceRelease();
      console.log(holder ? `Released the lock held by ${holder.client} (pid ${holder.pid}).` : "The desktop was not locked.");
      return 0;
    }
    case "token": {
      if (has("--rotate")) {
        if (process.env.SKYDIVE_TANDEM_TOKEN) {
          console.error("The token comes from SKYDIVE_TANDEM_TOKEN. Change it there.");
          return 1;
        }
        const { rmSync } = await import("node:fs");
        rmSync(paths.token, { force: true });
      }
      console.log(loadOrCreateToken(paths.token));
      return 0;
    }
    case "version":
      console.log(VERSION);
      return 0;
    default:
      console.log(HELP);
      return cmd === "help" ? 0 : 1;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
