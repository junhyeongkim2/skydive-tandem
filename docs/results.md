# What we tried on a real Mac

December 16–17, 2026. macOS 26.6, Skydive 26.1214, Claude Code 2.1.348, `auto` start. The first three runs took one typed
prompt and no clicks. A script handed over the Calculator jobs.

| Run | Result | Time |
|---|---|---|
| Break and fix an iOS app (simulator) | Found all 3 bugs, fixed them, re-ran the same attacks, both passed | about 3 min |
| Draw a house (Excalidraw in Safari) | House, roof, sun, hill, door, windows. 6 of 6 jobs completed | about 3 min |
| Edit a video (CapCut, not signed in) | 2 clips, a transition, a title. It noticed and fixed an invisible title and an oversized one. Export not tried | about 3 min 20 s |
| Draw a house, asked from an Android phone (Claude Code Remote Control) | Finished house. The picture came back to the phone | about 3 min |
| Multiply in Calculator | Verified | 11–18 s |
| Six small jobs in a row | 6 of 6 completed | 10–12 s each |
| Design in Figma | **Not tried.** It needs a login | |

**Conditions.** The app's 3 bugs were planted. Claude was told the app id, where the logs are and example attack types before the run.

**What failed on the way**

- The first drawing attempt spent 10 minutes and finished only the sky: Skydive stalled while typing a hex color. The recipe now uses the basic
  swatches and keyboard shortcuts.
- Skydive sometimes shows "Slow connection" and pauses for 10 seconds or more. The Mac's own network was fine, so the bridge cannot fix it.

## When things break

With the released build we killed the helper at 6 moments of a real hand-over, cancelled 20 times, 13 of them within 2 seconds of
the send, and closed the client while Skydive was working. Every time Skydive ended up idle, with its microphone off and its field empty, and the next job ran.
Tasks with emoji, quotes, HTML and 800 characters also completed.

Earlier builds failed this test, for four reasons that are now fixed:

- A field opened through voice mode keeps its own copy of the text. Emptied in place it looks empty, and the text is back a second
  later or the next time it opens, so every later job stopped at `existing_draft`.
- A helper that died right after typing its test key left one letter behind.
- Stopped right after the send, Skydive drops the task and puts its text back into the field.
- Skydive looks busy for about 5 seconds after its field was closed. The next job was turned away with `skydive_busy`.

`npm test` also runs random jobs against a simulated Skydive that fails at random moments, and checks rules that must always hold:
no microphone left on, no task running without a warning, exactly one ending per job. 3,000 runs passed on December 17.

**Not verified:** whether the approval question also appears on a phone through Claude Code Remote Control. It does appear in Claude Code on the Mac.
