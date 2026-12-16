# What we tried on a real Mac

December 16–17, 2026. macOS 26.6, Skydive 26.1214, Claude Code 2.1.348, `auto` start. The first three runs took one typed prompt and no clicks. A script handed over the
Calculator jobs.

| Run | Result | Time |
|---|---|---|
| Break and fix an iOS app (simulator) | Found all 3 bugs, fixed them, re-ran the same attacks, both passed | about 3 min |
| Draw a house (Excalidraw in Safari) | House, roof, sun, hill, door, windows. 6 of 6 jobs completed | about 3 min |
| Edit a video (CapCut, not signed in) | 2 clips, a transition, a title. It noticed and fixed an invisible title and an oversized one. Export not tried | about 3 min 20 s |
| Multiply in Calculator | Verified | 13–18 s |
| Design in Figma | **Not tried.** It needs a login | |

**Conditions.** The app's 3 bugs were planted. Claude was told the app id, where the logs are and example attack types before the run.

**What failed on the way**

- The first drawing attempt spent 10 minutes and finished only the sky: Skydive stalled while typing a hex color. The recipe now uses the basic
  swatches and keyboard shortcuts.
- Skydive sometimes shows "Slow connection" and pauses for 10 seconds or more. The Mac's own network was fine, so the bridge cannot fix it.

**Not verified:** whether the approval question also appears on a phone through Claude Code Remote Control. It does appear in Claude Code on the Mac.
