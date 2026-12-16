/**
 * `skydive-tandem setup`: one command that installs the bridge for Claude Code and Codex.
 *
 * It shows the plan, asks once, then:
 *   1. copies the bundled server to ~/.skydive-tandem/cli.js (a stable path for MCP configs)
 *   2. builds the native helper with the Xcode command line tools
 *   3. copies the recipe skills to ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex)
 *   4. registers the MCP server with `claude mcp add` and `codex mcp add`
 * Nothing is sent anywhere. `skydive-tandem uninstall` reverses steps 3 and 4.
 * A "skydive" server or a same-named skill that came from somewhere else is left alone.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, copyFileSync, chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { setStartMode, startMode } from "./config.js";
import { paths } from "./paths.js";

export const SERVER_NAME = "skydive";

const c = {
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};
export { c as color };

/** Where recipes/ and native/ live: next to the installed cli.js, or one level above dist/. */
export function packageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return existsSync(join(here, "recipes")) ? here : resolve(here, "..");
}

export function onPath(cmd: string): boolean {
  return spawnSync("/bin/sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;
}

const CHATGPT_RESOURCES = "/Applications/ChatGPT.app/Contents/Resources";

/** The Skydive copy that ships inside the ChatGPT app. It is only usable after the user turns Skydive on. */
export const BUNDLED_SKYDIVE = join(CHATGPT_RESOURCES, "Skydive.app");

/**
 * The Codex CLI to use: the one on PATH, or the one inside the ChatGPT app. Everyone with
 * Skydive has the second one, usually without a `codex` on PATH.
 */
export function codexCommand(bundled = join(CHATGPT_RESOURCES, "codex-cli", "bin", "codex")): string | null {
  if (onPath("codex")) return "codex";
  return existsSync(bundled) ? bundled : null;
}

/**
 * A node path that survives upgrades. process.execPath is the resolved binary, which for Homebrew
 * is /opt/homebrew/Cellar/node/<version>/bin/node and disappears on `brew upgrade`. Prefer a
 * `node` on PATH that is the same binary.
 */
export function stableNode(exec = process.execPath, path = process.env.PATH ?? ""): string {
  let real: string;
  try {
    real = realpathSync(exec);
  } catch {
    return exec;
  }
  if (!/\/Cellar\//.test(real)) return exec;
  for (const dir of path.split(delimiter)) {
    if (!dir.startsWith("/") || /\/Cellar\//.test(dir)) continue;
    const candidate = join(dir, "node");
    try {
      if (realpathSync(candidate) === real) return candidate;
    } catch {
      /* no node here */
    }
  }
  return exec;
}

/** Make sure this package.json says "module", keeping whatever else is in it. */
export function markAsModule(file: string): void {
  let have: Record<string, unknown> = { private: true };
  try {
    have = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* none yet */
  }
  if (have.type !== "module") writeFileSync(file, JSON.stringify({ ...have, type: "module" }, null, 2) + "\n");
}

function sh(cmd: string, args: string[], dry: boolean, quiet = false): boolean {
  console.log(c.dim(`  $ ${[cmd, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`));
  if (dry) return true;
  const r = spawnSync(cmd, args, { stdio: quiet ? "ignore" : "inherit" });
  return r.status === 0;
}

export function recipeNames(root = packageRoot()): string[] {
  const dir = join(root, "recipes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => existsSync(join(dir, n, "SKILL.md")));
}

/** Left in every skill folder that setup makes, with the files it put there. Uninstall removes those and nothing else. */
const MARK = ".skydive-tandem";

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Who made this skill folder: nobody yet, this tool (the mark, or exactly our text), or someone else. */
export function skillOwner(dir: string, recipe: string): "nobody" | "us" | "other" {
  if (!existsSync(dir)) return "nobody";
  if (existsSync(join(dir, MARK))) return "us";
  const have = readText(join(dir, "SKILL.md"));
  return have !== null && have === readText(join(recipe, "SKILL.md")) ? "us" : "other";
}

/** Every file below `dir`, as paths relative to it. */
function filesIn(dir: string, below = ""): string[] {
  return readdirSync(join(dir, below), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesIn(dir, join(below, e.name)) : [join(below, e.name)],
  );
}

const hash = (file: string) => (existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "");

/** What the mark says setup put there: path → hash of what it wrote. Null without a mark. */
function installed(dir: string): Map<string, string> | null {
  const mark = readText(join(dir, MARK));
  if (mark === null) return null;
  const lines = [...mark.matchAll(/^([0-9a-f]{64}) {2}(.+)$/gm)];
  return new Map(lines.filter(([, , file]) => !file.split(/[\\/]/).includes("..")).map(([, made, file]) => [file, made]));
}

/** Copy a recipe into a skill folder. Text somebody wrote or changed there is kept next to it as .bak. */
export function installSkill(from: string, to: string): void {
  const before = installed(to);
  const files = filesIn(from);
  mkdirSync(to, { recursive: true });
  for (const file of files) {
    const now = hash(join(to, file));
    if (!now || now === before?.get(file) || now === hash(join(from, file))) continue;
    let bak = join(to, `${file}.bak`);
    for (let i = 2; existsSync(bak); i++) bak = join(to, `${file}.bak${i}`);
    copyFileSync(join(to, file), bak);
  }
  cpSync(from, to, { recursive: true });
  writeFileSync(join(to, MARK), files.map((f) => `${hash(join(to, f))}  ${f}\n`).join(""));
}

/** Remove what setup put into a skill folder and nobody changed, and the folder when it is empty then. False when setup did not make it. */
export function removeSkill(dir: string): boolean {
  const made = installed(dir);
  if (made === null) return false;
  for (const file of [...[...made].filter(([f, h]) => hash(join(dir, f)) === h).map(([f]) => f), MARK]) {
    rmSync(join(dir, file), { force: true });
    for (let d = dirname(join(dir, file)); d.startsWith(dir) && existsSync(d) && !readdirSync(d).length; d = dirname(d)) rmdirSync(d);
  }
  return true;
}

/** What `mcp get` printed. Only a server that runs the copy setup made is ours. When in doubt it is not. */
export function ownerFrom(status: number | null, output: string, cli = paths.cli): "nobody" | "us" | "other" {
  if (/no mcp server (?:named|found)/i.test(output)) return "nobody";
  // Claude Code shows the nearest scope, and setup only writes the user's. Behind a project's entry may be somebody else's.
  if (/^\s*scope:(?!.*\buser\b)/im.test(output)) return "other";
  return status === 0 && (output.includes(`${cli} serve`) || /\/\.skydive-tandem\/cli\.js serve\b/.test(output)) ? "us" : "other";
}

function serverOwner(bin: string): "nobody" | "us" | "other" {
  const r = spawnSync(bin, ["mcp", "get", SERVER_NAME], { encoding: "utf8", timeout: 30_000 });
  return ownerFrom(r.status, `${r.stdout}${r.stderr}`);
}

export interface SetupFlags {
  yes: boolean;
  dryRun: boolean;
  claude: boolean;
  codex: boolean;
  skills: boolean;
  force: boolean;
  auto: boolean;
  /** Take over a "skydive" server or skills that came from somewhere else. */
  replace?: boolean;
}

/** Skills go only to the clients that were asked for. */
export function skillTargets(flags: Pick<SetupFlags, "claude" | "codex">, found: { claude: boolean; codex: boolean }, home = homedir()): string[] {
  return [
    ...(flags.claude && (found.claude || existsSync(join(home, ".claude"))) ? [join(home, ".claude", "skills")] : []),
    // Codex reads personal skills from ~/.agents/skills.
    ...(flags.codex && (found.codex || existsSync(join(home, ".codex"))) ? [join(home, ".agents", "skills")] : []),
  ];
}

export async function setup(flags: SetupFlags): Promise<number> {
  const root = packageRoot();
  const mac = process.platform === "darwin";
  console.log(c.bold("\n🪂 Skydive Tandem setup\n"));
  if (!mac && !flags.force) {
    console.log(c.yellow("Skydive only runs in the ChatGPT app on macOS, so there is nothing to install here."));
    console.log(`Try the flow anyway with a simulated Skydive:  ${c.cyan("npx -y github:junhyeongkim2/skydive-tandem demo --mock")}\n`);
    return 1;
  }
  const node = stableNode();
  const cli = paths.cli;
  const claude = flags.claude && onPath("claude");
  const codex = flags.codex ? codexCommand() : null;
  const recipes = flags.skills ? recipeNames(root) : [];
  const skillDirs = skillTargets(flags, { claude, codex: Boolean(codex) });
  const clients = [claude && (["Claude Code", "claude", ["-s", "user"]] as const), codex && (["Codex", codex, []] as const)].filter((x) => !!x);
  const owners = new Map(clients.map(([name, bin]) => [name, serverOwner(bin)] as const));
  const taken = new Set(flags.replace ? [] : clients.map(([name]) => name).filter((name) => owners.get(name) === "other"));

  console.log("This will:");
  console.log(`  1. Copy the server to ${c.cyan(cli)}`);
  console.log(`  2. Build the native helper at ${c.cyan(paths.helper)} ${mac ? "" : c.yellow("(skipped: not macOS)")}`);
  if (recipes.length && skillDirs.length)
    console.log(`  3. Add ${recipes.length} recipe skills (${recipes.join(", ")}) to ${skillDirs.join(" and ")}`);
  console.log(`  4. Register the MCP server "${SERVER_NAME}" with ${clients.map(([name]) => name).filter((n) => !taken.has(n)).join(" and ") || c.yellow(taken.size ? "no client" : "no client found on PATH")}`);
  for (const name of taken)
    console.log(c.yellow(`     ${name} seems to have another server called "${SERVER_NAME}". It stays. Use --replace to take its place.`));
  console.log("");

  if (!flags.yes && !flags.dryRun) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("Continue? [y/N] ")).trim().toLowerCase();
    rl.close();
    if (answer !== "y" && answer !== "yes") {
      console.log("Nothing changed.");
      return 1;
    }
  }

  // 1. Server
  console.log(c.bold("\n1. Server"));
  if (!flags.dryRun) {
    mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    const self = fileURLToPath(import.meta.url);
    if (resolve(self) !== resolve(cli)) copyFileSync(self, cli);
    chmodSync(cli, 0o755);
    // cli.js is an ES module. Without this, node asks the nearest package.json above, and a
    // CommonJS one in the home folder would stop the server from starting.
    markAsModule(join(paths.home, "package.json"));
    for (const dir of ["native", "recipes"]) {
      if (resolve(root, dir) !== resolve(paths.home, dir)) cpSync(join(root, dir), join(paths.home, dir), { recursive: true });
    }
  }
  console.log(c.green(`  ✓ ${cli}`));

  // 2. Native helper
  if (mac) {
    console.log(c.bold("\n2. Native helper"));
    if (!onPath("xcrun") && !onPath("swiftc")) {
      console.log(c.red("  ✗ Swift compiler not found. Run: xcode-select --install, then setup again."));
      return 1;
    }
    if (!flags.dryRun) mkdirSync(dirname(paths.helper), { recursive: true });
    const compiler = onPath("xcrun") ? ["xcrun", "swiftc"] : ["swiftc"];
    const ok = sh(
      compiler[0],
      [...compiler.slice(1), "-O", "-o", paths.helper, join(paths.home, "native", "SkydiveAX.swift")],
      flags.dryRun,
    );
    if (!ok) {
      console.log(c.red("  ✗ The helper did not build. Check the Swift output above."));
      return 1;
    }
    console.log(c.green(`  ✓ ${paths.helper}`));
  }

  // 3. Skills
  if (recipes.length && skillDirs.length) {
    console.log(c.bold("\n3. Recipe skills"));
    for (const dir of skillDirs) {
      for (const name of recipes) {
        const to = join(dir, name);
        const from = join(root, "recipes", name);
        if (!flags.replace && skillOwner(to, from) === "other") {
          console.log(c.yellow(`  • kept your own ${to} (use --replace to take its place)`));
          continue;
        }
        if (!flags.dryRun) {
          installSkill(from, to);
        }
      }
      console.log(c.green(`  ✓ ${dir}`));
    }
  }

  // 4. Registration
  console.log(c.bold("\n4. MCP registration"));
  for (const [name, bin, scope] of clients) {
    if (taken.has(name)) {
      console.log(c.yellow(`  • ${name} keeps its own "${SERVER_NAME}" server`));
      continue;
    }
    if (owners.get(name) !== "nobody") sh(bin, ["mcp", "remove", SERVER_NAME, ...scope], flags.dryRun, true);
    const ok = sh(bin, ["mcp", "add", ...scope, SERVER_NAME, "--", node, cli, "serve"], flags.dryRun);
    console.log(ok ? c.green(`  ✓ ${name}`) : c.red(`  ✗ ${name} registration failed`));
  }
  if (!claude && !codex) {
    console.log(c.yellow("  No Claude Code or Codex found. Add this to any MCP client:"));
    console.log(manualConfig(node, cli));
  }

  if (flags.auto && !flags.dryRun) setStartMode("auto");
  console.log(c.bold("\nHow tasks start"));
  if (flags.auto || startMode() === "auto") {
    console.log("  By themselves. Skydive's microphone turns on for about a second before each task.");
    console.log(`  Prefer to press Return yourself? ${c.cyan(`node ${cli} start return`)}`);
  } else {
    console.log("  You press Return in Skydive to start each task.");
    console.log(`  Hands-free instead: ${c.cyan(`node ${cli} start auto`)} (turns Skydive's microphone on for about a second before each task)`);
  }

  console.log(c.bold("\nLast step: permissions (once)"));
  console.log("  System Settings → Privacy & Security:");
  console.log("  • Accessibility: turn on the app you run Claude Code / Codex in (Terminal, iTerm, Ghostty, VS Code, …)");
  console.log("  • Screen Recording: same app, only if you want screenshots back");
  console.log("  • Open Skydive once from the ChatGPT app and try a typed request by hand");
  console.log(`\nThen check everything with ${c.cyan(`node ${cli} doctor`)}`);
  console.log(`and ask your agent: ${c.cyan('"Use skydive_status and tell me if Skydive is ready."')}\n`);
  return 0;
}

export function manualConfig(node: string, cli: string): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: node, args: [cli, "serve"] } } }, null, 2);
}

export async function uninstall(flags: { dryRun: boolean; purge: boolean }): Promise<number> {
  const root = packageRoot();
  if (onPath("claude") && serverOwner("claude") === "us") sh("claude", ["mcp", "remove", SERVER_NAME, "-s", "user"], flags.dryRun);
  const codex = codexCommand();
  if (codex && serverOwner(codex) === "us") sh(codex, ["mcp", "remove", SERVER_NAME], flags.dryRun);
  for (const base of [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills")]) {
    for (const name of recipeNames(root)) {
      const dir = join(base, name);
      if (!existsSync(join(dir, MARK))) continue;
      console.log(c.dim(`  rm ${dir}`));
      if (!flags.dryRun && removeSkill(dir) && existsSync(dir)) console.log(c.yellow(`  • kept ${dir}: it has files of yours`));
    }
  }
  if (flags.purge) {
    console.log(c.dim(`  rm -r ${paths.home}`));
    if (!flags.dryRun) rmSync(paths.home, { recursive: true, force: true });
  }
  console.log(c.green("Removed. The ChatGPT and Skydive apps are untouched."));
  return 0;
}
