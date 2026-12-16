---
name: skydive-video-edit
description: Edit a video by doing the precise work (cuts, captions, audio levels, encoding) yourself with ffmpeg and handing the GUI-only work (timeline arrangement, transitions, titles, templates, export dialogs) to Skydive in iMovie, CapCut, Final Cut Pro or DaVinci Resolve. Use when the user asks to edit or make a video on their Mac.
---

# Video editing in tandem

ffmpeg is exact and scriptable. Editors are visual. Split the work that way.

## 1. You (ffmpeg, files)

- Inspect sources: `ffprobe -v error -show_entries format=duration:stream=width,height,r_frame_rate -of json in.mp4`.
- Rough cut: `ffmpeg -ss 00:00:05 -to 00:00:18 -i in.mp4 -c copy clip1.mp4` (re-encode if cuts must be frame-exact).
- Captions: transcribe if a tool is available, write `captions.srt`, check timings.
- Loudness: `ffmpeg -i clip.mp4 -af loudnorm=I=-14:TP=-1.5:LRA=11 -c:v copy clip_norm.mp4`.
- Vertical for Shorts/Reels/TikTok: `-vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"`.
- Put everything in `video/build/` with clear names (01_hook.mp4, 02_demo.mp4, …).

## 2. Skydive (the editor GUI)

Open the editor yourself (`open -a iMovie` / `open -a CapCut`). One step per `skydive_run`, `screenshot: true`:
1. "In iMovie, create a new Movie project and import all files from video/build in name order, then stop."
2. "Put the clips on the timeline in name order with no gaps, then stop."
3. "Add a Cross Dissolve of 0.5 seconds between clips 1 and 2, then stop."
4. "Add the title 'Skydive Tandem' using the Standard title over the first 2 seconds, then stop."
5. "Export with File > Share > File at 1080p High quality to the Desktop as final.mp4, then stop."

In CapCut (works without signing in):
- The first step should also say "close any promo window and dismiss the yellow tips".
- Give full file paths and say "use Command+Shift+G in the file dialog to type the folder path".
- Ask for a transition "without a Pro icon". New titles are white at size 15: on a light first shot, name a dark color in the same step.
  Size 40 already runs off the frame.

## 3. You again (verify)

- `ffprobe` the export: duration, resolution, audio stream present.
- Extract frames to spot-check titles: `ffmpeg -ss 1 -i final.mp4 -frames:v 1 check_title.png`.
- If wrong, fix with a small corrective step or with ffmpeg directly.

Report the output path, duration and what was done where.
