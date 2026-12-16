# Promo video scripts — drafts

Shot by shot. Record at 60 fps, crop to 9:16 for Threads/Shorts/Reels and 16:9 for X/README.
Layout for every video: the coding agent's terminal on the left third, the target app on the right two thirds,
a small status overlay (🧠 / 🖐 / ✅) top-right. Speed up waiting parts 4–8×, never the moment of the fix.
Captions burned in, Korean and English versions.

Before recording: hide private windows and notifications (Do Not Disturb), use a test app and a test Figma file,
and keep `SKYDIVE_TANDEM_SCREENSHOT=1` so the agent's screenshots show up in the terminal.

---

## 1. Phone fuzz QA — "it found the bug, fixed it, and proved it" (25 s) ⭐ main video

| # | Time | Shot | Caption (EN / KO) |
|---|---|---|---|
| 1 | 0–2 s | Black, then the iOS Simulator with a sign-up screen. | "My agent is about to break my app." / "에이전트가 제 앱을 부수러 갑니다" |
| 2 | 2–4 s | Terminal: user types `fuzz the sign-up flow and fix what breaks`. | — |
| 3 | 4–9 s (6×) | Skydive panel slides in, taps fields, pastes a wall of emoji into Name, taps Create twice. Overlay 🖐. | "Skydive does the tapping" / "누르는 건 Skydive" |
| 4 | 9–11 s | Simulator shows the broken label / crash. Freeze 0.5 s, red outline. | "Bug." / "버그 발견" |
| 5 | 11–15 s (4×) | Terminal: Claude Code reads the screenshot + log, diff appears, rebuild. Overlay 🧠. | "Claude Code reads the log and fixes it" / "Claude Code가 로그 보고 고침" |
| 6 | 15–19 s | Same attack again in the simulator, now clean. Overlay ✅ "verified". | "Same attack. Fixed." / "같은 공격, 해결" |
| 7 | 19–22 s | `qa/REPORT.md` scrolls: {N} attacks, {M} bugs fixed. Use real numbers. | "{M} bugs, zero clicks from me" / "버그 {M}개, 저는 클릭 0번" |
| 8 | 22–25 s | Title card: 🪂 Skydive Tandem · `npx -y github:junhyeongkim2/skydive-tandem setup` | "Claude Code = brain. Skydive = hands." / "Claude Code는 두뇌, Skydive는 손" |

## 2. Figma — "spec to screens" (20 s)

| # | Time | Shot | Caption (EN / KO) |
|---|---|---|---|
| 1 | 0–3 s | Terminal: `design a 3-screen onboarding in Figma, dark mode`. `spec.md` appears. | "I asked for onboarding screens" / "온보딩 화면 3장 부탁" |
| 2 | 3–12 s (8×) | Figma canvas: frames appear, text, buttons, auto layout. Overlay switches 🧠/🖐 between steps. | "One small step at a time, checked each time" / "작은 단계로, 매번 확인하며" |
| 3 | 12–15 s | Agent spots a misaligned button from the screenshot, Skydive fixes it. | "It caught its own mistake" / "자기 실수도 잡음" |
| 4 | 15–18 s | Zoom out: three finished screens side by side. | — |
| 5 | 18–20 s | Title card + install line. | "Works with Claude Code, Codex, any AI" / "Claude Code, Codex, 아무 AI나" |

## 3. Painting — "paint a sunset over Seoul" (15 s, satisfying loop)

| # | Time | Shot | Caption (EN / KO) |
|---|---|---|---|
| 1 | 0–2 s | Terminal prompt: `paint a sunset over Seoul in Freeform`. | — |
| 2 | 2–12 s (8×) | Freeform: sky gradient, sun, Namsan Tower silhouette, river, lights. Layer list from the agent's plan on the left. | "Back to front, layer by layer" / "뒤에서 앞으로, 레이어별로" |
| 3 | 12–15 s | Finished picture, slow zoom. Title card. | "Painted by two AIs taking turns" / "AI 둘이 번갈아 그린 그림" |

## 4. Video editing — "the promo video edited itself" (20 s, meta)

| # | Time | Shot | Caption (EN / KO) |
|---|---|---|---|
| 1 | 0–3 s | Folder of raw clips. Terminal: `cut a 20 second promo from these, captions in Korean`. | "This video edited itself" / "이 영상, 스스로 편집됨" |
| 2 | 3–8 s (4×) | Terminal: ffmpeg trims, loudness pass, `ffprobe` check. Overlay 🧠. | "Exact cuts with ffmpeg" / "정확한 컷은 ffmpeg" |
| 3 | 8–15 s (6×) | iMovie/CapCut: Skydive arranges clips, adds transitions and the title. Overlay 🖐. | "Timeline by Skydive" / "타임라인은 Skydive" |
| 4 | 15–20 s | The exported video plays, it is this video's opening shot. Title card. | — |

## 5. Claude Code + Codex tag team (15 s)

| # | Time | Shot | Caption (EN / KO) |
|---|---|---|---|
| 1 | 0–3 s | Split terminal: Claude Code left, Codex right. Both ask Skydive for a step. | "Two agents, one screen" / "에이전트 둘, 화면 하나" |
| 2 | 3–9 s | Codex shows `waiting_for_desktop` while Claude Code's job runs, then Codex's runs. | "They take turns. No fighting over the mouse." / "마우스 쟁탈전 없이 번갈아" |
| 3 | 9–13 s | Claude Code fixes, Codex reviews, Skydive re-tests ✅. | — |
| 4 | 13–15 s | Title card + install line. | — |

## 6. "Works with any assistant" (10 s, for the README and pinned post)

Quick cuts, 1.5 s each: Claude Code → Codex → Claude Duet on a phone starting a Mac session → Muse → `curl` → title card.
Caption: "Any AI. Your Mac's hands." / "어떤 AI든, 내 Mac의 손이 됩니다".
Only show assistants you actually connected while recording.
