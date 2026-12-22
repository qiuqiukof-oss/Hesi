---
name: video-ref-to-agnes-film
description: "Reverse-engineer a reference product video into generation prompts, optimize those prompts for the user's actual images (or description), then generate real AI-motion video clips via the local Agnes WorkBuddy plugin proxy (local image to base64 to proxy to download) and concat them with ffmpeg into a finished short film. Use when the user wants to turn product images or a reference video into a polished AI-generated product film (HITBOX/keyboard, laptop, gadget, etc.) without a paid video model, and mentions Agnes, image-to-video, or 本地图生成视频."
agent_created: true
---

# Video Ref → Agnes Film

Turn a reference ad film or product images into a finished short product video
using **real AI camera motion + audio**, with **zero paid video-model credits**.

The whole pipeline runs locally except the Agnes cloud render: product images are
read from disk, converted to base64, sent through the **WorkBuddy Agnes plugin
proxy** (which injects the API key), downloaded, then stitched with ffmpeg.

## When to use

- User has product images and wants a cinematic short film (≈15s) from them.
- User references a reference video and wants a similar style applied to their assets.
- User mentions Agnes, image-to-video, or "本地图生成视频 / 用 Agnes 做产品片".
- User wants an alternative to the `video-ref-to-film-html` (HTML animation) approach
  that uses genuine AI motion instead of CSS animation.

Do **not** use for: pure HTML/CSS mockups (use `video-ref-to-film-html`); cases where
the Agnes WorkBuddy plugin is not installed/logged-in.

## Prerequisites (verify first)

1. WorkBuddy has the **Agnes plugin** installed and logged in
   (`GET {base}/config` returns `configured: true`). Default base
   `http://127.0.0.1:4264/api/plugins/agnes-ai`; the script auto-detects the port.
2. `ffmpeg` available (PATH or `FFMPEG_PATH` env).
3. Python with Pillow (managed venv recommended).

## Workflow

Follow the four stages in `references/workflow.md`. In short:

### Stage 1 — Reverse-engineer the reference
Extract frames with ffmpeg/cv2, build a contact sheet (PIL montage), read key
shots at high-res. Capture the "visual DNA": color palette, lens language
(focal length, aperture, camera moves, transitions), typography, and VFX keywords.
Output a one-line English master prompt + Chinese long prompt + negative prompt +
per-shot table.

### Stage 2 — Optimize prompts for the actual assets
Read the user's images (contact sheet), then map the reference style onto the real
materials: replace color / background / font / transition per asset. Write one
English camera-move prompt per image and decide subtitles. Produce a **manifest**
(JSON) listing each shot's `name`, `image`, `prompt`, optional `subtitle`.

Avoid the classic pitfall: confirm each image's real content (e.g. a 53KB file may
be the logo while a 6.3MB file is the product top view — file size is a quick tell).

### Stage 3 — Generate via Agnes proxy
Run `scripts/agnes_film.py`:
- Reads plugin `/config` for apiKey + videoModel (no hardcoding).
- For each shot: local image → JPEG (≤1024w) → base64 data URL →
  `POST {base}/proxy/v1/videos` (body: model, prompt, num_frames, frame_rate, image_url).
- Poll `{base}/proxy/agnesapi?video_id=xxx` until `completed`, then download `video_url`.
- Submits all tasks first, then polls — parallel async, ~35s per clip.
- A single image can be smoke-tested by temporarily using one shot.

### Stage 4 — Concat with ffmpeg
`agnes_film.py` already stitches: scale+crop each clip to a uniform size
(default 1080×1080 square), overlay subtitles via `drawtext`, then
`xfade=transition=fade:duration=0.4` between segments with dynamic offsets
(`off += dur[k-1] - xfade`) to avoid black frames. Output ≈15s h264 30fps mp4.

## Script usage

```bash
# Manifest mode (recommended — precise control of shots/subtitles/order)
python scripts/agnes_film.py --manifest shots.json

# Directory auto mode (one generic clip per image, no subtitles)
python scripts/agnes_film.py --dir pic/chanpin1 --out output/film.mp4
```

Manifest JSON shape:
```json
{
  "output": "output/film.mp4",
  "size": [1080, 1080], "xfade": 0.4, "frames": 41, "fps": 16,
  "shots": [
    {"name":"logo","image":"pic/a/logo.png","prompt":"slow zoom-out reveal on black, red glow","subtitle":"BRAND"},
    {"name":"hero","image":"pic/a/hero.jpg","prompt":"cinematic push-in on product, moody"}
  ]
}
```

Environment overrides (avoid hardcoding): `AGNES_BASE`, `FFMPEG_PATH`, `FONT_PATH`.

## Tips
- Keep each clip short (num_frames ~41 @ 16fps ≈ 2.5s); 6–7 clips + 0.4s xfades ≈ 15s.
- Use `size: [1080,1080]` for social, `[1920,1080]` for 16:9, `[1080,1920]` for 9:16.
- If Agnes rate-limits parallel submits, the poll loop still completes them in order.
- Always build a contact sheet of the final mp4 (PIL montage) and visually verify
  no clipping / black frames / unreadable subtitles before delivering.
