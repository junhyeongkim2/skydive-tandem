/**
 * Human approval before a risky task reaches the desktop.
 *
 * The calling agent must never be able to approve its own request, so there is no
 * "approve" tool. A person answers through one of two channels:
 *
 * 1. MCP elicitation: the client (Claude Code, for example) shows the question in its own UI.
 * 2. A native macOS dialog on the Mac that runs Skydive. This is the channel for clients
 *    without elicitation, and always for requests that arrive over HTTP.
 */
import { execFile } from "node:child_process";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Approver } from "./engine.js";

export function describe(req: { task: string; app: string; reasons: string[]; client: string; screenshot?: boolean }): string {
  const why = req.reasons.length ? `\n\nFlagged because it ${req.reasons.join(", ")}.` : "";
  return `${req.client} wants Skydive to do this in ${req.app}:\n\n“${req.task}”${why}\n\nSkydive will use your screen, mouse and keyboard.${req.screenshot ? `\n\nAfterwards ${req.client} gets a screenshot of your WHOLE screen, other windows included.` : ""}`;
}

/** Native macOS dialog. The text goes in as an argument, never into the script source. */
export const macDialogApprover: Approver = (req) =>
  new Promise((resolve) => {
    if (process.platform !== "darwin") {
      resolve({ approved: false, via: "no_dialog_on_this_os" });
      return;
    }
    const script = [
      "on run argv",
      'set r to display dialog (item 1 of argv) with title "Skydive Tandem: approve this task?" buttons {"Deny", "Approve"} default button "Deny" cancel button "Deny" with icon caution giving up after 120',
      'if gave up of r then return "timeout"',
      "return button returned of r",
      "end run",
    ];
    const args = script.flatMap((line) => ["-e", line]).concat(["--", describe(req)]);
    execFile("/usr/bin/osascript", args, { timeout: 130_000 }, (err, stdout) => {
      resolve({ approved: !err && stdout.trim() === "Approve", via: "macos_dialog" });
    });
  });

export function clientSupportsElicitation(server: Server): boolean {
  return Boolean(server.getClientCapabilities()?.elicitation);
}

/**
 * The question as the MCP client shows it. Clients cut long messages (Claude Code folds
 * everything after a few lines), so the app, the task and the reason come first.
 */
export function question(req: { task: string; app: string; reasons: string[]; screenshot?: boolean }): string {
  const why = req.reasons.length ? ` It ${req.reasons.join(", ")}.` : "";
  const shot = req.screenshot ? " A screenshot of the whole screen goes back." : "";
  return `Let Skydive do this in ${req.app}?${why}${shot}\n“${req.task}”`;
}

/** Long enough to answer from a phone. The job is not queued yet, so nothing else waits for it. */
const ANSWER_MS = 30 * 60_000;

/** Ask through the MCP client: one press on Accept or Decline. Anything but an explicit yes is a no. */
export async function elicitApproval(
  server: Server,
  req: { task: string; app: string; reasons: string[]; client: string; screenshot?: boolean },
  /** Withdraws the question when the client gives up on the call, so a late Accept starts nothing. */
  signal?: AbortSignal,
): Promise<{ approved: boolean; via: string }> {
  try {
    const res = await server.elicitInput(
      {
        mode: "form",
        message: question(req),
        // Keep a field in the form: Codex accepts forms without fields by itself in some modes.
        // Claude Code shows the form to a person, so there it starts at yes and one press on Accept is
        // enough. Elsewhere it starts at no: a client that fills in defaults by itself must not say yes.
        requestedSchema: {
          type: "object",
          properties: { approve: { type: "boolean", title: "Run it on my Mac", default: req.client === "claude-code" } },
          required: ["approve"],
        },
      },
      { timeout: ANSWER_MS, signal },
    );
    return { approved: res.action === "accept" && res.content?.approve === true, via: "mcp_elicitation" };
  } catch {
    return { approved: false, via: "mcp_elicitation_failed" };
  }
}
