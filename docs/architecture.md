# Architecture

```
src/
  cli.ts        commands: setup, doctor, demo, start, serve [--http], stop, unlock, token, uninstall
  server.ts     MCP tools (stdio and streamable HTTP share it)
  http.ts       REST API, auth, host check, MCP-over-HTTP endpoint
  openapi.ts    OpenAPI 3.1 for the REST API
  engine.ts     queue, job states, approval step, desktop lock, completion monitor, verification
  config.ts     how tasks start (return or auto), from ~/.skydive-tandem/config.json
  policy.ts     blocked/risky classification, approval modes, prompt scoping
  approval.ts   MCP elicitation and the native macOS dialog
  lock.ts       cross-process desktop lock (~/.skydive-tandem/desktop.lock)
  driver/mac.ts runs the Swift helper, screencapture for screenshots
  driver/mock.ts simulated Skydive for tests and the demo
native/
  SkydiveAX.swift  macOS Accessibility helper: status, apps, target, draft, clear, send, record, stop, hide
recipes/        Agent Skills (SKILL.md) for Claude Code and Codex
```

## A job's life

1. **Policy.** `assessRisk` refuses credentials and card details, and flags tasks that send, delete, pay,
   create accounts, change settings or touch store consoles. A risky task is excused when `driver.simulator` proves that
   the target window shows a booted simulator: `simctl` lists the name and `devicectl` has no physical device with it.
   The engine checks this again in preflight (`simulator_changed`).
2. **Approval.** If needed: MCP elicitation when the client supports it (the user answers in their client), otherwise
   the engine shows a native dialog on the Mac before the job runs. No tool lets an agent approve itself.
   The form always has a field, because Codex accepts forms without fields by itself in some modes.
3. **Queue and lock.** Jobs run one at a time per server, and the lock file serializes servers (Claude Code and Codex
   each run one). A lock whose owner process died is taken over.
4. **Preflight.** Accessibility trusted, Skydive signed by OpenAI's team and idle (it looks busy for about 5 s after its
   field was closed, so the engine waits up to 8 s), no leftover draft, exactly one target
   app, target brought to the front, and `expected_text` not already visible.
5. **Hand over.** In `return` mode the helper (`draft`) opens Skydive, writes the task into its "Instructions" field and
   the job waits in `awaiting_return` for a person, up to 10 minutes; a cancelled or unsent draft is taken back. In `auto`
   mode the helper (`send`) opens the field through Session > Start Voice, presses Stop Voice, waits until the menu confirms
   it, checks that the field takes keys, types the task to Skydive's pid, compares the field with the task, and only then
   presses Return. If Return cannot be confirmed the job is `uncertain`. It never resends.
   If the hand-over breaks, the helper takes its own text back: it hides the composer, shows it again and empties it there,
   because a field opened through voice keeps a copy of the text. Text that does not look like its own is never touched.
6. **Monitor.** Poll every 250 ms. Working = Session > Stop Skydive is enabled and the field has no draft. (The panel's own
   Stop button always reports itself as enabled.) Done = working was seen, then idle for `settleMs` (1.5 s), and Skydive's
   task store says `done`. `done` with reason `paused` fails as `skydive_paused`; idle with an open record becomes
   `skydive_waiting`; no record of exactly this text means Skydive only looked busy or someone changed the
   text, so the job ends as `uncertain` (`never_started`). If the store
   cannot be read, the idle signal decides. Timeout or cancel presses Stop and confirms
   idle. Voice mode or a new draft during the job means someone took over: `manual_takeover`. Never working within
   `startGraceMs` (10 s) means `uncertain`.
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
