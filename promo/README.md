# Promo drafts

Drafts only. Nothing here has been posted.

## Before you post

1. Make the repository public (it starts private).
2. Record the real GIFs/videos on your Mac (scripts in [video-scripts.md](video-scripts.md)) and replace
   the animated `docs/media/hero.gif` with a real recording.
3. Run the phone fuzz demo on a real app at least once and use **real numbers** (how many attacks, what broke).
   Replace every `{…}` placeholder in the drafts. Do not post numbers you did not see.
4. Check that `npx -y github:junhyeongkim2/skydive-tandem setup` works from a clean Mac.

## Ready-made animation

`promo/videos/` has a 30-second animation of the loop in Korean and English, 16:9 (X, YouTube) and 9:16
(Threads, Reels, Shorts). It is an illustration with a simulated Skydive, labeled as such on screen. Use it as a teaser
or a fallback; a real screen recording from your Mac is stronger. Re-render with
`python3 promo/render/render.py --lang ko --size 1080x1920 --out out.mp4` (Pillow + ffmpeg).

## The viral hooks (what each draft leans on)

| Hook | Why it spreads |
|---|---|
| "Claude Code is the brain, OpenAI Skydive is the hands" | Two rival labs' tools working together is a story by itself. Quote-tweet bait. |
| Skydive launched days ago and has no API | Timeliness. People are searching for "Skydive API / MCP" right now. |
| Phone fuzz QA that fixes its own bugs | The before/after (crash → fix → re-test green) is a 15-second video that needs no explanation. |
| "Works with any AI assistant" (Claude Code, Codex, Duet, Muse, Pickle, ChatGPT) | Every assistant's fans can share it. |
| One-line install + a `--mock` demo that runs anywhere | Lowers the cost of a star: people can try it in 10 seconds without a Mac. |
| Safety built in (approval step, no passwords) | Pre-empts the "this is dangerous" reply that kills computer-use posts. |

## Timing and format

- X: post the thread with the video in tweet 1 (native upload, not a link). Repo link goes in the **last** tweet or
  the first reply, because link posts get less reach.
- Threads: one post with the video, repo link in the first reply.
- Post in Korean and English separately, a few hours apart, rather than mixing languages in one post.
- Reply to people asking "how" with the exact recipe link, not a generic "check the repo".

Files: [x-thread.en.md](x-thread.en.md) · [x-thread.ko.md](x-thread.ko.md) · [threads.en.md](threads.en.md) ·
[threads.ko.md](threads.ko.md) · [video-scripts.md](video-scripts.md)
