#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
agnes_film.py — 本地图 → base64 → Agnes 代理生成 → 下载 → ffmpeg 拼成片
========================================================================
零 URL 托管、零远端鉴权：通过 WorkBuddy 本地 Agnes 插件代理驱动视频生成。
图片在本地转 base64 直接发出，代理注入 apiKey 转发到 Agnes 云端。

两种用法:
  1) Manifest 模式（推荐，可精确控制镜头/字幕/顺序）:
       python agnes_film.py --manifest shots.json
  2) 目录自动模式（每张图生成一段，通用 prompt，无字幕）:
       python agnes_film.py --dir pic/chanpin1 --out output/film.mp4

Manifest JSON 示例:
  {
    "output": "output/film.mp4",
    "size": [1080, 1080],
    "xfade": 0.4,
    "frames": 41, "fps": 16,
    "shots": [
      {"name":"logo","image":"pic/a/logo.png","prompt":"slow zoom-out of logo on black","subtitle":"BRAND"},
      {"name":"hero","image":"pic/a/hero.jpg","prompt":"cinematic push-in on product"}
    ]
  }

环境变量（均可选，避免硬编码）:
  AGNES_BASE     代理基址，默认自动探测 http://127.0.0.1:<port>/api/plugins/agnes-ai
  FFMPEG_PATH    ffmpeg 可执行文件绝对路径（找不到时）
  FONT_PATH      字幕字体（drawtext 用），默认 Windows arialbd，缺失则不用字体框
"""
import sys, os, json, base64, time, subprocess, shutil, io, argparse, re
from urllib import request as ureq
from PIL import Image

# ---------- 通用工具：不写死环境特定路径 ----------

def find_agnes_base():
    """优先 env，否则探测常见 WorkBuddy 插件端口。"""
    if os.environ.get("AGNES_BASE"):
        return os.environ["AGNES_BASE"].rstrip("/")
    for port in [4264, 8080, 5173, 3000, 1234, 8787]:
        base = f"http://127.0.0.1:{port}/api/plugins/agnes-ai"
        try:
            with ureq.urlopen(ureq.Request(base + "/config"), timeout=3) as r:
                if r.status == 200:
                    return base
        except Exception:
            pass
    raise RuntimeError("找不到 Agnes 插件代理。请设置 AGNES_BASE 环境变量（如 http://127.0.0.1:4264/api/plugins/agnes-ai）")

def find_ffmpeg():
    p = shutil.which("ffmpeg")
    if p:
        return p
    if os.environ.get("FFMPEG_PATH"):
        return os.environ["FFMPEG_PATH"]
    raise RuntimeError("找不到 ffmpeg，请设置 FFMPEG_PATH 环境变量")

def find_font():
    """字幕字体：env 优先，否则 Windows 默认，缺失返回 None（drawtext 不用字体框）。"""
    if os.environ.get("FONT_PATH") and os.path.exists(os.environ["FONT_PATH"]):
        return os.environ["FONT_PATH"]
    for c in [r"C:/Windows/Fonts/arialbd.ttf", r"/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"]:
        if os.path.exists(c):
            return c
    return None

# ---------- Agnes 代理调用 ----------

def get_config(base):
    with ureq.urlopen(ureq.Request(base + "/config"), timeout=10) as r:
        return json.loads(r.read())

def b64_image(path, max_w=1024):
    """本地图 -> 压缩 JPEG -> base64 data URL（RGB 化，透明转白底）。"""
    im = Image.open(path).convert("RGB")
    if im.width > max_w:
        h = int(im.height * max_w / im.width)
        im = im.resize((max_w, h), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()

def create_task(base, apikey, model, prompt, img_path, frames, fps, retry=5):
    """提交任务；遇 429/5xx 退避重试，避免瞬时并发触发限流。"""
    body = {"model": model, "prompt": prompt, "num_frames": frames, "frame_rate": fps}
    if img_path:
        body["image_url"] = b64_image(img_path)
    data = json.dumps(body).encode()
    delay = 4.0
    for attempt in range(retry):
        try:
            req = ureq.Request(base + "/proxy/v1/videos", data=data,
                               headers={"Authorization": "Bearer " + apikey, "Content-Type": "application/json"})
            with ureq.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except ureq.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                print(f"  HTTP {e.code} (attempt {attempt+1}/{retry}), retry after {delay:.0f}s")
                time.sleep(delay)
                delay = min(delay * 2, 60)
                continue
            raise
    raise RuntimeError("create_task 重试耗尽")

def query_task(base, apikey, vid):
    req = ureq.Request(base + "/proxy/agnesapi?video_id=" + vid,
                       headers={"Authorization": "Bearer " + apikey})
    with ureq.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

def wait_task(base, apikey, vid, timeout=900):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            d = query_task(base, apikey, vid)
        except Exception as e:
            print("   query err:", e); time.sleep(8); continue
        st = d.get("status")
        print("   status:", st, "| raw:", str(d)[:220])
        if st == "completed":
            return d.get("video_url") or d.get("url") or d.get("result_url")
        if st in ("failed", "error"):
            raise RuntimeError("task failed: " + str(d))
        time.sleep(10)
    raise TimeoutError("timeout waiting " + vid)

def download(url, out):
    req = ureq.Request(url)
    with ureq.urlopen(req, timeout=180) as r, open(out, "wb") as f:
        f.write(r.read())
    print("  saved", out, os.path.getsize(out), "bytes")

# ---------- 拼接 ----------

def concat(clips, out_final, W, H, xfade, font):
    print("=== concat ===")
    pre = []
    for i, (name, src) in enumerate(clips):
        dst = os.path.join(os.path.dirname(src), name + "_sq.mp4")
        sub = None
        for n2, _ in clips:  # 字幕在 shots 里已带，传参时并入
            pass
        vf = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
        if name in SUB_MAP and SUB_MAP[name]:
            safe = SUB_MAP[name].replace(":", "\\:").replace("'", "")
            if font:
                vf += (f",drawtext=text='{safe}':fontfile='{font}'"
                       ":fontcolor=white:fontsize=54:box=1:boxcolor=black@0.45:boxborderw=18"
                       ":x=(w-text_w)/2:y=h-text_h-60")
            else:
                vf += (f",drawtext=text='{safe}'"
                       ":fontcolor=white:fontsize=54:box=1:boxcolor=black@0.45:boxborderw=18"
                       ":x=(w-text_w)/2:y=h-text_h-60")
        cmd = [FF, "-y", "-i", src, "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p",
               "-r", "30", "-preset", "medium", dst]
        subprocess.run(cmd, check=True)
        pre.append(dst)
    n = len(pre)
    if n == 1:
        shutil.copy(pre[0], out_final)
        print("=== FINAL:", out_final, os.path.getsize(out_final), "bytes ===")
        return
    durs = []
    for p in pre:
        pr = subprocess.run([FF, "-i", p], capture_output=True, text=True).stderr
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", pr)
        durs.append(int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)))
    print("  segment durations:", [round(d, 2) for d in durs])
    acc = pre[0]; off = 0.0
    for k in range(1, n):
        off = off + durs[k - 1] - xfade
        tmp = os.path.join(os.path.dirname(out_final), "_acc_%d.mp4" % k)
        subprocess.run([FF, "-y", "-i", acc, "-i", pre[k],
                        "-filter_complex",
                        "[0][1]xfade=transition=fade:duration=%.3f:offset=%.3f[v]" % (xfade, off),
                        "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-r", "30", tmp], check=True)
        acc = tmp
    shutil.move(acc, out_final)
    print("=== FINAL:", out_final, os.path.getsize(out_final), "bytes ===")

SUB_MAP = {}  # name -> subtitle，拼接时查询

# ---------- 主流程 ----------

def run(manifest_path, dir_mode, out_arg, frames, fps):
    global FF
    FF = find_ffmpeg()
    base = find_agnes_base()
    cfg = get_config(base)
    apikey = cfg.get("apiKey")
    if not apikey:
        raise RuntimeError("Agnes 插件未配置 apiKey（configured=%s）。请先在 WorkBuddy 里登录 Agnes 插件。" % cfg.get("configured"))
    model = cfg.get("videoModel", "agnes-video-v2.0")
    print(f"[config] base={base} model={model} apiKey={'set' if apikey else 'MISSING'}")

    W, H = 1080, 1080
    xfade = 0.4
    shots = []

    if dir_mode:
        root = dir_mode
        exts = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
        files = sorted([f for f in os.listdir(root) if f.lower().endswith(exts)])
        for f in files:
            shots.append({
                "name": os.path.splitext(f)[0],
                "image": os.path.join(root, f),
                "prompt": "Cinematic slow push-in on the product, soft studio light, "
                          "moody background, premium product showcase, subtle camera move",
                "subtitle": "",
            })
        out_final = out_arg or os.path.join(os.getcwd(), "output", "agnes_film.mp4")
    else:
        with open(manifest_path, "r", encoding="utf-8") as fh:
            m = json.load(fh)
        W, H = m.get("size", [W, H])
        xfade = m.get("xfade", xfade)
        frames = m.get("frames", frames)
        fps = m.get("fps", fps)
        out_final = m.get("output") or out_arg or os.path.join(os.getcwd(), "output", "agnes_film.mp4")
        shots = m.get("shots", [])

    if not shots:
        raise RuntimeError("没有可用的镜头（shots 为空）")

    os.makedirs(os.path.dirname(os.path.abspath(out_final)), exist_ok=True)
    clip_dir = os.path.join(os.path.dirname(os.path.abspath(out_final)), "agnes_clips")
    os.makedirs(clip_dir, exist_ok=True)

    # 全局字幕映射
    global SUB_MAP
    SUB_MAP = {s["name"]: s.get("subtitle", "") for s in shots}

    # 断点续跑：缓存已提交的 task_id，避免重跑时重复提交触发 429
    state_path = os.path.join(clip_dir, ".agnes_state.json")
    state = {}
    if os.path.exists(state_path):
        try:
            state = json.load(open(state_path, encoding="utf-8"))
        except Exception:
            state = {}

    # 1) 逐个提交（带间隔，降低并发），已提交的跳过
    tasks = []
    for i, s in enumerate(shots):
        if s["name"] in state and state[s["name"]].get("video_id"):
            vid = state[s["name"]]["video_id"]
            print(f"=== skip create {s['name']} (cached {vid}) ===")
            tasks.append((s["name"], vid))
            continue
        print("=== create", s["name"], "===")
        res = create_task(base, apikey, model, s["prompt"], s["image"], frames, fps)
        vid = res.get("video_id") or res.get("task_id") or res.get("id")
        print("  video_id:", vid, "| resp:", str(res)[:160])
        state[s["name"]] = {"video_id": vid, "downloaded": False}
        json.dump(state, open(state_path, "w"), ensure_ascii=False, indent=2)
        tasks.append((s["name"], vid))
        if i < len(shots) - 1:
            time.sleep(2.5)  # 提交间隔，规避限流

    # 2) poll + 下载（已下载的跳过）
    clips = []
    for name, vid in tasks:
        out = os.path.join(clip_dir, name + ".mp4")
        if name in state and state[name].get("downloaded") and os.path.exists(out):
            print(f"=== skip download {name} (cached) ===")
            clips.append((name, out))
            continue
        print("wait", name)
        url = wait_task(base, apikey, vid)
        download(url, out)
        state[name]["downloaded"] = True
        json.dump(state, open(state_path, "w"), ensure_ascii=False, indent=2)
        clips.append((name, out))

    # 3) 拼接
    concat(clips, out_final, W, H, xfade, find_font())
    print("DONE ->", out_final)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", help="shots JSON 配置文件")
    ap.add_argument("--dir", help="图片目录（自动模式，每张图一段）")
    ap.add_argument("--out", help="输出 mp4 路径")
    ap.add_argument("--frames", type=int, default=41)
    ap.add_argument("--fps", type=int, default=16)
    a = ap.parse_args()
    if not a.manifest and not a.dir:
        print("用法: agnes_film.py --manifest shots.json | --dir <图片目录> [--out x.mp4]")
        sys.exit(1)
    run(a.manifest, a.dir, a.out, a.frames, a.fps)
