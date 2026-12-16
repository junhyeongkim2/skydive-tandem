# Connecting assistants

Skydive Tandem speaks three ways. Pick the first one your assistant supports.

| Way | For | Command |
|---|---|---|
| MCP over stdio | Assistants that run on your Mac | `node ~/.skydive-tandem/cli.js serve` |
| MCP over streamable HTTP | Assistants that can add a remote MCP server | `serve --http` → `POST /mcp` |
| REST + OpenAPI | Everything else that can make HTTP calls | `serve --http` → `/v1/jobs`, `/openapi.json` |

## Claude Code

`setup` runs this for you:

```bash
claude mcp add -s user skydive -- "$(command -v node)" ~/.skydive-tandem/cli.js serve
```

Claude Code supports MCP elicitation, so risky tasks are approved inside Claude Code.
Recipes are installed to `~/.claude/skills/`.

## Codex (CLI, IDE extension, app)

```bash
codex mcp add skydive -- "$(command -v node)" ~/.skydive-tandem/cli.js serve
```

Codex stops waiting for an MCP call after 60 seconds by default. The server never blocks longer than 50 seconds
(`SKYDIVE_TANDEM_MAX_WAIT`) and returns a `job_id` to poll with `skydive_result`. To let one call wait longer, add
`tool_timeout_sec = 120` under `[mcp_servers.skydive]` in `~/.codex/config.toml` and raise `SKYDIVE_TANDEM_MAX_WAIT`.
Recipes are installed to `~/.agents/skills/`, where Codex reads personal skills. If your Codex does not pick them up,
copy [`recipes/skydive-tandem/SKILL.md`](../recipes/skydive-tandem/SKILL.md) into your project's `AGENTS.md`.

## Claude Code and Codex together

Both can be registered at once. Each starts its own server, and a lock file in `~/.skydive-tandem/` makes sure only one
Skydive task runs at a time. The other waits (`waiting_for_desktop`) instead of fighting over the mouse.
A typical split: Claude Code writes and fixes the code, Codex reviews and runs QA, and both hand UI steps to Skydive.

## Claude Desktop, Cursor, Windsurf, Muse Code and other local MCP clients

Use the same stdio entry (see [examples/mcp.json](../examples/mcp.json)):

```json
{ "mcpServers": { "skydive": { "command": "/opt/homebrew/bin/node", "args": ["/Users/YOU/.skydive-tandem/cli.js", "serve"] } } }
```

Muse Code (Meta's terminal agent) reads MCP servers from `~/.config/muse/settings.json` and supports stdio.
Clients without elicitation get the native macOS approval dialog.

## Claude Duet

Duet runs in the cloud and reaches your Mac by starting a Claude Code session there through Remote Control.
That Claude Code session has the `skydive` server like any other, so ask Duet to "start a Claude Code session on my
Mac and use Skydive to …". Nothing on your Mac is exposed to the network.
Requirements: Remote Control running on the Mac (`claude remote-control` in a folder, or the desktop app), and
the Accessibility permission for the app that runs it.

If you prefer a custom connector instead, run HTTP mode behind a tunnel (below) and add `https://<tunnel>/mcp` with
the bearer token. Read the warning first.

## Meta Muse

Muse has no "add MCP server" setting. It builds a small bridge on its own cloud VM that connects to a **remote** MCP
server over streamable HTTP, and it asks for an API key or header through its credential prompt. So:

1. `node ~/.skydive-tandem/cli.js serve --http --allow-host <your-tunnel-host> --public-url https://<your-tunnel-host>`
2. Expose port 7788 with a tunnel you trust (Cloudflare Tunnel, Tailscale Funnel, ngrok).
3. Tell Muse: "Connect to the MCP server at https://<your-tunnel-host>/mcp. It needs the header
   `Authorization: Bearer <token>`." Give the token through Muse's credential prompt, never in chat.

## Pickle

Pickle (the personal AI agent app) does not speak MCP and runs in its own cloud browser. A Pickle mini app can make
HTTP calls, so the REST API is the way in: point the mini app at `https://<your-tunnel-host>/v1/jobs`
(spec at `/openapi.json`), send the bearer token, then poll `GET /v1/jobs/{id}?wait=30`. Replies are asynchronous,
which matches how Pickle works.

## ChatGPT (custom GPT Actions)

Import `https://<your-tunnel-host>/openapi.json`, choose API key auth, type Bearer, and paste the token.

## Your own scripts

See [examples/curl.sh](../examples/curl.sh).

---

## ⚠️ Before you expose HTTP mode

HTTP mode lets something outside your Mac ask Skydive to use your screen, mouse and keyboard.

What protects you:
- Off unless you run `serve --http`. Binds to `127.0.0.1`.
- Every call except `/health` and `/openapi.json` needs the bearer token (`~/.skydive-tandem/http-token`, mode 600).
  Rotate it with `token --rotate`; a running server takes the new token at once.
- Closing the connection during `skydive_run` over MCP, or cancelling that call, stops its job. Jobs from `POST /v1/jobs` keep running
  until they end or you call `/cancel`.
- Unknown `Host` headers are refused (blocks DNS rebinding). Add your tunnel with `--allow-host`.
- No CORS headers, so web pages cannot call it from your browser.
- **Every HTTP job waits for you to click Approve in a native dialog on the Mac** (`SKYDIVE_TANDEM_HTTP_APPROVAL=always`).
  If nobody is at the Mac, nothing runs. With `risky`, a job that returns a screenshot still asks, because the picture
  shows the whole screen. Only `never` turns that off.
- Credentials and card numbers are refused, as everywhere.

What does not:
- Anyone with the token and the URL can make the approval dialog pop up and read job results and screenshots.
- A tunnel makes the URL public. Prefer a private network (Tailscale without Funnel) when your assistant can reach it.

Stop the server (Ctrl-C) when you are done.
