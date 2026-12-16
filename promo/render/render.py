#!/usr/bin/env python3
"""Renders the promo animation (an illustration of the tandem loop, not screen footage).

    python3 promo/render/render.py --lang ko --size 1080x1920 --out promo/videos/tandem-ko-vertical.mp4
Needs Pillow and ffmpeg. Fonts: WenQuanYi Zen Hei (Korean), DejaVu Sans / Sans Mono.
"""
import argparse, math, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

FPS = 30
DUR = 30.0
CJK = "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"
SANS_B = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_B = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"

BG = (11, 13, 18); PANEL = (22, 25, 33); EDGE = (44, 49, 62); TEXT = (230, 233, 240); DIM = (130, 137, 152)
BRAIN = (167, 139, 250); HANDS = (251, 146, 60); OK = (52, 211, 153); BAD = (248, 113, 113); SKY = (96, 165, 250)

T = {
  "en": {
    "hook": ["My AI agent is about to", "break my app."],
    "cap": [(3, 8, "Claude Code is the brain"), (8, 13, "OpenAI Skydive is the hands"), (13, 15.2, "Bug found"),
            (15.2, 18.2, "It reads the screenshot and fixes the code"), (18.2, 22.5, "Same attack again"),
            (22.5, 24.6, "Fixed. Verified.")],
    "end1": "Skydive Tandem", "end2": "Claude Code · Codex · any AI assistant", "note": "Illustration of the loop · Skydive simulated",
    "form": ["Create your account", "Name", "Email", "Create account", "Welcome, "],
  },
  "ko": {
    "hook": ["AI 에이전트가", "내 앱을 부수러 갑니다"],
    "cap": [(3, 8, "Claude Code가 두뇌"), (8, 13, "OpenAI Skydive가 손"), (13, 15.2, "버그 발견"),
            (15.2, 18.2, "스크린샷 보고 코드를 고침"), (18.2, 22.5, "같은 공격 다시"), (22.5, 24.6, "해결. 검증 완료.")],
    "end1": "Skydive Tandem", "end2": "Claude Code · Codex · 어떤 AI든", "note": "루프 설명용 애니메이션 · Skydive 시뮬레이션",
    "form": ["계정 만들기", "이름", "이메일", "가입하기", "환영해요, "],
  },
}

TERM = [  # (start, kind, text, end_of_spinner or None)
  (3.3, "prompt", "fuzz the sign-up flow and fix what breaks", None),
  (4.9, "brain", "build app · boot Simulator · capture logs", None),
  (6.1, "brain", "attack 1: 300-char name, tap Create twice", None),
  (7.4, "hands", "skydive_run → Simulator", None),
  (8.0, "run", "completed · verified · 6.2s · screenshot", 11.6),
  (13.0, "bad", "screenshot: name overflows the card", None),
  (15.2, "brain", "fix SignUpView.swift", None),
  (15.8, "minus", "- Text(greeting + name)", None),
  (16.3, "plus", "+ Text(greeting + name).lineLimit(1)", None),
  (16.8, "plus", "+   .truncationMode(.tail)", None),
  (17.4, "brain", "rebuild · relaunch", None),
  (18.3, "hands", "skydive_run → same attack", None),
  (18.9, "run", "completed · verified · 5.8s", 21.6),
  (22.2, "ok", "fixed · committed · qa/REPORT.md", None),
]
NAME = "ㅋ" * 40 + "WWWWWWWWWWWWWWWWWWWW"

def ease(x): x = max(0.0, min(1.0, x)); return x * x * (3 - 2 * x)
def lerp(a, b, x): return a + (b - a) * x
def mix(c1, c2, x): return tuple(int(lerp(a, b, x)) for a, b in zip(c1, c2))

class R:
  def __init__(s, W, H, lang):
    s.W, s.H, s.lang, s.t = W, H, lang, T[lang]
    s.u = min(W, H) / 1080
    s.vertical = H > W
    s.fc = {}
  def font(s, path, size, index=0):
    k = (path, int(size), index)
    if k not in s.fc: s.fc[k] = ImageFont.truetype(path, int(size), index=index)
    return s.fc[k]
  def ui(s, size, bold=True):
    return s.font(CJK if s.lang == "ko" else (SANS_B if bold else SANS), size * s.u)

  def frame(s, t):
    im = Image.new("RGB", (s.W, s.H), BG); d = ImageDraw.Draw(im)
    if t < 3.0: s.hook(d, t)
    elif t < 24.6: s.main(im, d, t)
    else: s.end(d, t)
    return im

  def center(s, d, y, text, font, fill):
    w = d.textlength(text, font=font); d.text(((s.W - w) / 2, y), text, font=font, fill=fill)

  def chute(s, d, cx, cy, r, color):
    d.pieslice([cx - r, cy - r * 0.8, cx + r, cy + r * 0.8], 180, 360, fill=color)
    for k in (-1, -0.33, 0.33, 1):
      d.line([cx + k * r, cy, cx, cy + r * 1.2], fill=color, width=max(2, int(r / 18)))
    d.ellipse([cx - r * 0.16, cy + r * 1.15, cx + r * 0.16, cy + r * 1.47], fill=color)

  def hook(s, d, t):
    a = ease(t / 0.6); col = mix(BG, TEXT, a)
    f = s.ui(92 if s.vertical else 86)
    lines = s.t["hook"]; lh = f.size * 1.3; y0 = s.H / 2 - lh * len(lines) / 2 + (1 - a) * 40 * s.u
    for i, ln in enumerate(lines): s.center(d, y0 + i * lh, ln, f, col)
    s.chute(d, s.W / 2, y0 - 170 * s.u, 70 * s.u, mix(BG, SKY, a))

  def end(s, d, t):
    a = ease((t - 24.6) / 0.6)
    s.chute(d, s.W / 2, s.H / 2 - 300 * s.u, 80 * s.u, mix(BG, SKY, a))
    s.center(d, s.H / 2 - 120 * s.u, s.t["end1"], s.font(SANS_B, 110 * s.u), mix(BG, TEXT, a))
    s.center(d, s.H / 2 + 30 * s.u, s.t["end2"], s.ui(44, False), mix(BG, DIM, a))
    b = ease((t - 25.6) / 0.6)
    cmd = "npx -y github:junhyeongkim2/skydive-tandem setup"
    f = s.font(MONO_B, (30 if s.vertical else 36) * s.u)
    w = d.textlength(cmd, font=f); pad = 28 * s.u; y = s.H / 2 + 150 * s.u
    d.rounded_rectangle([(s.W - w) / 2 - pad, y - pad * 0.7, (s.W + w) / 2 + pad, y + f.size + pad * 0.7],
                        radius=16 * s.u, fill=mix(BG, PANEL, b), outline=mix(BG, EDGE, b), width=2)
    d.text(((s.W - w) / 2, y), cmd, font=f, fill=mix(BG, OK, b))
    s.center(d, s.H - 90 * s.u, s.t["note"], s.ui(24, False), mix(BG, DIM, b))

  def main(s, im, d, t):
    u = s.u
    if s.vertical:
      phone = (s.W / 2 - 290 * u, 140 * u, 580 * u, 960 * u)
      term = (40 * u, 1270 * u, s.W - 80 * u, 540 * u); cap_y = 1150 * u
    else:
      term = (60 * u, 90 * u, s.W * 0.58 - 90 * u, 830 * u)
      phone = (s.W * 0.6 + 50 * u, 80 * u, 540 * u, 840 * u); cap_y = 958 * u
    slide = ease((t - 3.0) / 0.5)
    s.terminal(d, t, term, slide)
    s.phone(im, d, t, phone, slide)
    for a0, a1, txt in s.t["cap"]:
      if a0 <= t < a1:
        k = min(ease((t - a0) / 0.25), ease((a1 - t) / 0.25))
        col = BAD if a0 == 13 else (OK if a0 == 22.5 else TEXT)
        f = s.ui(60 if s.vertical else 54)
        w = d.textlength(txt, font=f); pad = 26 * u; y = cap_y
        d.rounded_rectangle([(s.W - w) / 2 - pad, y - pad * 0.5, (s.W + w) / 2 + pad, y + f.size + pad * 0.6],
                            radius=18 * u, fill=mix(BG, (0, 0, 0), k))
        d.text(((s.W - w) / 2, y), txt, font=f, fill=mix(BG, col, k))
    d.text((24 * u, s.H - 44 * u), s.t["note"], font=s.ui(20, False), fill=(70, 75, 88))

  def pill(s, d, x, y, label, color, f):
    w = d.textlength(label, font=f); h = f.size * 1.35
    d.rounded_rectangle([x, y - 2, x + w + 18 * s.u, y + h - 2], radius=h / 2, fill=color)
    d.text((x + 9 * s.u, y + f.size * 0.12), label, font=f, fill=BG)
    return w + 30 * s.u

  def terminal(s, d, t, box, k):
    u = s.u; x, y, w, h = box; y += (1 - k) * 60 * u
    d.rounded_rectangle([x, y, x + w, y + h], radius=22 * u, fill=mix(BG, PANEL, k), outline=mix(BG, EDGE, k), width=2)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
      d.ellipse([x + (24 + i * 30) * u, y + 22 * u, x + (40 + i * 30) * u, y + 38 * u], fill=mix(BG, c, k))
    d.text((x + 130 * u, y + 17 * u), "claude — ~/my-app", font=s.font(MONO, 24 * u), fill=mix(BG, DIM, k))
    if k < 1: return
    fs = (27 if s.vertical else 30) * u
    f = s.font(MONO, fs); fb = s.font(MONO_B, fs * 0.72); lh = fs * 1.55
    shown = [ln for ln in TERM if t >= ln[0]]
    maxl = int((h - 80 * u) / lh); shown = shown[-maxl:]
    cy = y + 70 * u
    for st, kind, text, sp_end in shown:
      cx = x + 26 * u
      if kind == "prompt":
        n = int(len(text) * ease((t - st) / 1.2)); d.text((cx, cy), "› " + text[:n], font=f, fill=TEXT)
      elif kind in ("brain", "hands", "ok", "bad"):
        lab = {"brain": "BRAIN", "hands": "HANDS", "ok": "DONE", "bad": "SEE"}[kind]
        col = {"brain": BRAIN, "hands": HANDS, "ok": OK, "bad": BAD}[kind]
        cx += s.pill(d, cx, cy + 2 * u, lab, col, fb)
        n = int(len(text) * ease((t - st) / 0.5)); d.text((cx, cy), text[:n], font=f, fill=BAD if kind == "bad" else TEXT)
      elif kind == "run":
        if t < sp_end:
          dots = "-\\|/"[int(t * 10) % 4]
          d.text((cx + 20 * u, cy), f"{dots} running  {t - st:4.1f}s", font=f, fill=HANDS)
        else:
          d.text((cx + 20 * u, cy), "✓ " + text, font=f, fill=OK)
      elif kind in ("minus", "plus"):
        d.text((cx + 20 * u, cy), text, font=f, fill=BAD if kind == "minus" else OK)
      cy += lh

  def phone(s, im, d0, t, box, k):
    u = s.u; x, y, w, h = box; x += (1 - k) * 80 * u
    d0.rounded_rectangle([x, y, x + w, y + h], radius=70 * u, fill=mix(BG, (30, 32, 40), k), outline=mix(BG, EDGE, k), width=4)
    sx, sy, sw, sh = x + 22 * u, y + 22 * u, w - 44 * u, h - 44 * u
    flash = 0.0
    if 17.4 <= t < 17.9: flash = 1 - abs(t - 17.65) / 0.25
    scr = mix(mix(BG, (246, 247, 250), k), (255, 255, 255), flash)
    d0.rounded_rectangle([sx, sy, sx + sw, sy + sh], radius=52 * u, fill=scr)
    if k < 1: return
    layer = Image.new("RGB", (s.W, s.H), scr); d = ImageDraw.Draw(layer)
    mask = Image.new("L", (s.W, s.H), 0)
    ImageDraw.Draw(mask).rounded_rectangle([sx, sy, sx + sw, sy + sh], radius=52 * u, fill=255)
    cur = None
    d.rounded_rectangle([sx + sw / 2 - 70 * u, sy + 14 * u, sx + sw / 2 + 70 * u, sy + 46 * u], radius=16 * u, fill=(20, 20, 24))
    ink = (20, 22, 28); f_t = s.ui(36); f_l = s.ui(24, False); f_in = s.font(CJK, 28 * u)
    form = s.t["form"]
    first = t < 17.65
    rel = t - (8.0 if first else 18.9)  # time inside this attack
    created = rel >= 2.9
    cx0 = sx + 40 * u; card_w = sw - 80 * u
    if not created or t >= 17.65 and rel < 2.9:
      d.text((cx0, sy + 110 * u), form[0], font=f_t, fill=ink)
      fy = sy + 210 * u
      typed = 0
      if rel >= 0.8: typed = int(len(NAME) * ease((rel - 0.8) / 1.0))
      for i, lab in enumerate(form[1:3]):
        d.text((cx0, fy), lab, font=f_l, fill=(110, 114, 124))
        fb = [cx0, fy + 36 * u, cx0 + card_w, fy + 100 * u]
        d.rounded_rectangle(fb, radius=14 * u, fill=(255, 255, 255), outline=(210, 214, 222), width=2)
        if i == 0 and typed:
          txt = NAME[:typed]; d.text((cx0 + 18 * u, fy + 52 * u), txt, font=f_in, fill=ink)  # overflows the field
        fy += 140 * u
      by = fy + 30 * u
      press = 0.0
      for tp in (2.2, 2.6):
        if 0 <= rel - tp < 0.18: press = 1
      d.rounded_rectangle([cx0, by, cx0 + card_w, by + 80 * u], radius=18 * u, fill=mix(SKY, (37, 99, 235), press))
      s.center_in(d, cx0, card_w, by + 22 * u, form[3], s.ui(30), (255, 255, 255))
      targets = [(-0.2, (sx + sw * 0.8, sy + sh * 0.9)), (0.4, (cx0 + 120 * u, sy + 270 * u)),
                 (1.9, (cx0 + card_w / 2, by + 40 * u)), (3.0, (cx0 + card_w / 2, by + 40 * u))]
      cur = (rel, targets)
    else:
      # welcome card after "create"
      cy = sy + 260 * u
      d.rounded_rectangle([cx0, cy, cx0 + card_w, cy + 220 * u], radius=24 * u, fill=(255, 255, 255), outline=(220, 224, 232), width=2)
      greet = form[4] + NAME
      f_g = s.font(CJK, 34 * u)
      if first:
        d.text((cx0 + 26 * u, cy + 40 * u), greet, font=f_g, fill=ink)  # runs off the card and the screen
        if t >= 13.0:
          pulse = 0.5 + 0.5 * math.sin((t - 13) * 10)
          d.rounded_rectangle([cx0 - 10 * u, cy - 10 * u, cx0 + card_w + 10 * u, cy + 230 * u], radius=28 * u,
                              outline=mix((255, 255, 255), BAD, 0.6 + 0.4 * pulse), width=int(7 * u))
          s.badge(d, cx0 + card_w - 90 * u, cy - 40 * u, "BUG", BAD)
      else:
        avail = card_w - 52 * u; txt = greet
        while d.textlength(txt + "…", font=f_g) > avail: txt = txt[:-1]
        d.text((cx0 + 26 * u, cy + 40 * u), txt + "…", font=f_g, fill=ink)
        if t >= 21.6:
          s.badge(d, cx0 + card_w - 120 * u, cy - 40 * u, "✓ PASS", OK)
    im.paste(layer, (0, 0), mask)
    d = d0
    if cur: s.cursor(d, *cur)
    # Skydive working pill
    working = (8.0 <= t < 11.6) or (18.9 <= t < 21.6)
    if working:
      f = s.font(SANS_B, 22 * u); lab = "Skydive · Working"
      wv = d.textlength(lab, font=f); px = x + w / 2 - wv / 2 - 22 * u; py = y - 54 * u if not s.vertical else y - 60 * u
      d.rounded_rectangle([px, py, px + wv + 44 * u, py + 42 * u], radius=21 * u, fill=HANDS)
      d.text((px + 22 * u, py + 8 * u), lab, font=f, fill=BG)

  def center_in(s, d, x0, w, y, text, f, fill):
    tw = d.textlength(text, font=f); d.text((x0 + (w - tw) / 2, y), text, font=f, fill=fill)

  def badge(s, d, x, y, text, color):
    f = s.font(SANS_B, 26 * s.u); w = d.textlength(text, font=f)
    d.rounded_rectangle([x, y, x + w + 28 * s.u, y + 44 * s.u], radius=22 * s.u, fill=color)
    d.text((x + 14 * s.u, y + 8 * s.u), text, font=f, fill=(255, 255, 255))

  def cursor(s, d, rel, targets):
    if rel < -0.2 or rel > 3.2: return
    pts = targets
    pos = pts[0][1]
    for (t0, p0), (t1, p1) in zip(pts, pts[1:]):
      if t0 <= rel:
        pos = (lerp(p0[0], p1[0], ease((rel - t0) / 0.55)), lerp(p0[1], p1[1], ease((rel - t0) / 0.55)))
    u = s.u; cx, cy = pos
    for tp in (0.95, 2.2, 2.6):
      a = rel - tp
      if 0 <= a < 0.35:
        r = (20 + 60 * a / 0.35) * u
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=HANDS, width=int(5 * u))
    d.polygon([(cx, cy), (cx, cy + 44 * u), (cx + 12 * u, cy + 33 * u), (cx + 22 * u, cy + 52 * u),
               (cx + 30 * u, cy + 48 * u), (cx + 20 * u, cy + 30 * u), (cx + 34 * u, cy + 30 * u)],
              fill=(20, 20, 24), outline=(255, 255, 255))

def main():
  ap = argparse.ArgumentParser()
  ap.add_argument("--lang", default="en"); ap.add_argument("--size", default="1920x1080")
  ap.add_argument("--out", required=True); ap.add_argument("--fps", type=int, default=FPS)
  ap.add_argument("--still", type=float)
  a = ap.parse_args(); W, H = map(int, a.size.split("x")); r = R(W, H, a.lang)
  if a.still is not None:
    r.frame(a.still).save(a.out); return
  cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(a.fps),
         "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", a.out]
  p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
  for i in range(int(DUR * a.fps)):
    p.stdin.write(r.frame(i / a.fps).tobytes())
  p.stdin.close(); sys.exit(p.wait())

if __name__ == "__main__":
  main()
