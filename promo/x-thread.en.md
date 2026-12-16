# X thread (English) — draft, not posted

**1/** (attach: phone fuzz video, 20–30 s)
I made Claude Code and OpenAI's new Skydive work as a tag team.

Claude Code is the brain. Skydive is the hands.

It fuzzed my iOS app, found {N} bugs, fixed them, and re-tested until everything passed. I didn't touch the mouse. 🪂

**2/**
Skydive (launched this week) drives your real Mac screen, up to 300 clicks a minute.
But it's a chat panel. No API. Your coding agent can't use it.

Coding agents can read code and logs, but they can't tap a simulator.

So I bridged them.

**3/**
The loop:
🧠 Claude Code builds the app and plans an attack
🖐 Skydive does it on screen ("paste 300 chars of emoji into Name, tap Create twice")
📸 Claude Code gets a verified result + screenshot
🧠 reads the crash log, fixes the code
🖐 same attack again → ✅

**4/** (attach: Figma clip)
Same loop, different apps:
• Figma: it writes a spec, Skydive draws the frames, Claude checks each step
• Freeform: plans the layers, Skydive paints them
• Video: ffmpeg for exact cuts, Skydive for the timeline

**5/**
It works with whatever you use:
Claude Code, Codex (at the same time, it locks the screen so they take turns), Claude Desktop, Cursor, Claude Duet, Muse, ChatGPT Actions, Pickle mini apps, or plain curl.

**6/**
The boring parts I actually cared about:
• job queue, knows when Skydive is done, real timeouts that press Stop
• checks the result is really on screen
• asks you before it sends, deletes or pays
• refuses passwords and card numbers outright

**7/**
One line:
npx -y github:junhyeongkim2/skydive-tandem setup

No Mac? See the loop in 10 seconds:
npx -y github:junhyeongkim2/skydive-tandem demo --mock

Open source, MIT. A ⭐ helps a lot 🙏
github.com/junhyeongkim2/skydive-tandem

(Unofficial, not affiliated with OpenAI or Anthropic.)
