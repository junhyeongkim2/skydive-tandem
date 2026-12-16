---
name: skydive-tandem
description: Hand GUI work on this Mac to OpenAI Skydive and check the result, alternating with your own tools. Use when a step needs clicking, typing or dragging in a desktop app (simulators, Figma, drawing apps, video editors, any app without an API) and the skydive MCP server is available.
---

# Tandem loop: you are the brain, Skydive is the hands

Skydive drives the real screen, mouse and keyboard. It is fast but sees only the screen and
cannot read your files, logs or code. You can. Alternate:

1. **Prepare with your own tools.** Build, generate assets, start the app, open the right file.
   Anything a CLI, API or file edit can do, do it yourself. It is faster and verifiable.
2. **Check the desktop.** `skydive_status` must say `ready: true`. Its `start_mode` tells you who starts a task: `auto`
   means it starts by itself; `return` means the user presses Return in Skydive, so ask them when a job is
   `awaiting_return`, and keep the number of tasks low. `skydive_apps` lists open apps;
   open the target with `open -a "<App>"` if needed.
3. **Hand over one small step.** `skydive_run` with:
   - `task`: one concrete action in plain words, naming the on-screen things to touch.
   - `app`: bundle id or name of the app in front.
   - `expected_text`: text that appears **only** if the step worked (a label, a toast, a value).
   - `screenshot: true` when you need to see the outcome.
4. **Read the result.**
   - `completed` + `verified: true` → move on.
   - `completed` + `verified: null/false` → look (screenshot, logs, files) before deciding.
   - `running` → call `skydive_result` with the `job_id` to keep waiting.
   - `uncertain` → **never resubmit blindly**; look first.
   - `rejected` → the user said no or policy refused: do it another way or ask.
5. **Fix with your own tools**, then hand the next step back. Repeat until done.

## Writing good Skydive tasks

- One goal per task, 1–3 sentences. "Open Settings, turn on Dark Mode, stop." beats a page of steps.
- Name what is visible: button labels, menu names, field placeholders.
- Say when to stop: "…then stop" keeps Skydive from wandering.
- Never include passwords, codes, card numbers or secrets. The bridge refuses them.
- Steps that send, publish, delete, pay or change settings wait for the user's approval.

## Keep the user in the loop

Skydive uses the user's screen and their Skydive allowance. Tell them before a long session,
keep sessions short, and summarize what Skydive did at the end.
