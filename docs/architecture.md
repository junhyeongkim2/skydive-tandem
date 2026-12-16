# Architecture

```
src/
  cli.ts        commands: setup, doctor, demo, serve [--http], stop, unlock, token, uninstall
  server.ts     MCP tools (stdio and streamable HTTP share it)
  http.ts       REST API, auth, host check, MCP-over-HTTP endpoint
  openapi.ts    OpenAPI 3.1 for the REST API
  engine.ts     queue, job states, approval step, desktop lock, completion monitor, verification
  policy.ts     blocked/risky classification, approval modes, prompt scoping
  approval.ts   MCP elicitation and the native macOS dialog
  lock.ts       cross-process desktop lock (~/.skydive-tandem/desktop.lock)
  driver/mac.ts runs the Swift helper, screencapture for screenshots
  driver/mock.ts simulated Skydive for tests and the demo
native/
  SkydiveAX.swift  macOS Accessibility helper: status, apps, target, submit, stop, hide
recipes/        Agent Skills (SKILL.md) for Claude Code and Codex
```

## A job's life

1. **Policy.** `assessRisk` refuses credentials and card details, and flags tasks that send, delete, pay,
   change settings or touch store consoles.
2. **Approval.** If needed: MCP elicitation when the client supports it (the user answers in their client), otherwise
   the engine shows a native dialog on the Mac before the job runs. No tool lets an agent approve itself.
3. **Queue and lock.** Jobs run one at a time per server, and the lock file serializes servers (Claude Code and Codex
   each run one). A lock whose owner process died is taken over.
4. **Preflight.** Accessibility trusted, Skydive signed by OpenAI's team and idle, no leftover draft, exactly one target
   app, target brought to the front, and `expected_text` not already visible.
5. **Submit.** The helper reopens Skydive, focuses its "Instructions" field, sets the text (or types it with Unicode
   key events when `SKYDIVE_TANDEM_INPUT=type`), re-checks focus and text, and posts Return to Skydive's pid only.
   An emptied field is recorded as `draft_cleared`; otherwise `uncertain`. It never resends.
6. **Monitor.** Poll every 250 ms. Working = the "Working" indicator, or an enabled "Stop Skydive" button with an empty
   field. Done = working was seen, then idle for `settleMs` (1.5 s). Timeout or cancel presses Stop and confirms idle.
   Voice mode or a new draft during the job means someone took over: the job fails as `manual_takeover`.
   Never working within `startGraceMs` (10 s) means `uncertain`.
7. **Verify.** Look for `expected_text` in the target's front window (titles, values, descriptions of text-ish
   elements; secure fields skipped), retrying for ~2 s.
8. **Cleanup.** Optional screenshot (`screencapture -x`, resized with `sips`), hide the composer if it was hidden
   before, release the lock, write the journal line, then mark the job finished.

## Why these choices

- **Accessibility, not screenshots + clicks.** The panel exposes stable roles and labels. It is cheaper and safer than
  OCR, and keystrokes can be aimed at one pid.
- **Signature check.** The helper only types into a process whose code signature matches OpenAI's team, so a look-alike
  app cannot receive prompts.
- **No auto-retry.** A submit whose delivery cannot be proven is `uncertain`. Retrying could run a task twice.
- **Short tool calls, long jobs.** Codex gives MCP calls 60 s; jobs can take minutes. `skydive_run` returns early with a
  `job_id` and `skydive_result` keeps waiting.
