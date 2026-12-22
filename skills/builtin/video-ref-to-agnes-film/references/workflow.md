# 工作流方法论：从参考视频到 Agnes 真 AI 产品片

本 skill 把「反推参考视频 → 按实际素材优化提示词 → Agnes 代理生成 → ffmpeg 拼成片」
固化成可复用流程。下面按阶段展开，供 WorkBuddy 在执行时查阅。

## 阶段 0：环境前置（一次性）

1. **WorkBuddy 已安装 Agnes 插件**且登录（config 返回 `configured: true`，含 apiKey）。
   代理基址默认 `http://127.0.0.1:4264/api/plugins/agnes-ai`，脚本会自动探测。
2. **ffmpeg** 在 PATH 或 `FFMPEG_PATH` 环境变量。
3. **Python + Pillow**：用于本地图转 base64。建议用 WorkBuddy 管理的 venv
   （`C:/Users/<you>/.workbuddy/binaries/python/envs/video`，已装 opencv/Pillow）。
   安装命令：`python -m venv <env> && <env>/Scripts/python.exe -m pip install pillow`。

> 关键点：Agnes 图生视频**只接受图片**，且本地插件代理接受 **base64 data URL**，
> 因此本地图无需托管到公开图床——直接 `Image.open → JPEG 压缩 → base64` 发出即可，
> 代理注入 apiKey 转发云端。这正是本 skill 比「网页端手动传图」高效的原因。

## 阶段 1：反推参考视频提示词

目标：把一段参考广告片（或脑中想要的风格）拆成可复用的「视觉 DNA」。

步骤：
1. 抽帧：`ffmpeg` 或 `cv2` 每 1.5–2s 抽 1 帧，用 PIL 拼 **contact sheet**（7×4 蒙太奇）
   一次读完全片；再对关键镜头单独高分辨率读取。
2. 记录四要素：
   - **调色板**：主色 / 背景 / 暗部 / 点缀（如 Alienware 荧光绿 `#00FF66` + 暗黑 `#0E1014`）。
   - **镜头语言**：焦段（50–100mm 微距）、光圈（浅景深 T1.4–T2.8）、运镜（推/拉/摇/rack focus）、
     转场（dissolve / cut / flash）。
   - **字体**：无衬线全大写宽字距（DIN / Bebas / Impact）。
   - **VFX 关键词**：液体注入、hologram 线框、体积烟雾、LED 灯环等。
3. 输出：**一句话英文主 prompt**（Sora/Kling/Veo 直用）+ **中文长 prompt**（图生视频用）+
   **Negative Prompt** + **分镜表**（每镜：画面 / 运镜 / 字幕 / VFX）。

> 本项目已有实例：
> - `Alienware_51M_R2_反推提示词.md`（笔记本广告完整反推）
> - `HITBOX_产品视频_提示词方案.md`（把 Alienware 结构对位到 HITBOX 键盘素材）

## 阶段 2：按实际素材优化提示词

把阶段 1 的「通用 DNA」落到用户**真实素材**上——这一步决定成片不像「套模板」。

1. **读素材**：用 PIL 缩图拼 contact sheet，确认每张图内容（避免像本项目踩过的坑：
   把顶视图 `z.png` 和 logo `图片1.png` 识别反了——凭文件大小 53KB vs 6.3MB 即可区分）。
2. **替换映射**：逐维度把参考风格换成素材属性。
   | 维度 | 参考（Alienware） | 实际（HITBOX） |
   |---|---|---|
   | 主色 | 荧光绿 | PUNK 红 `#ff2d55` |
   | 背景 | 柔灰棚白 | 哑光黑 |
   | 字体 | DIN | Bebas + graffiti |
   | 转场 | dissolve | cut + flash |
3. **写每镜 prompt**：每图一句英文运镜指令（见下方模板），并决定字幕文案。
   - 运镜模板：`Cinematic slow {push-in|pull-out|orbit} on {subject}, {light}, {mood}, premium product showcase`
   - 缺失特写的 3 条补法：① AI 图生图补（拿 hero 当 reference）② digital zoom 裁剪放大伪特写
     ③ 实拍微距红光 LED。本项目用 ①+② 最省事。
4. **产出 manifest**（喂给 `scripts/agnes_film.py`）：
   ```json
   {
     "output": "output/HITBOX_AGNES_15s.mp4",
     "size": [1080, 1080], "xfade": 0.4, "frames": 41, "fps": 16,
     "shots": [
       {"name":"logo","image":"pic/chanpin1/图片1.png","prompt":"slow zoom-out reveal of logo on black, red glow","subtitle":"PUNK WORKSHOP"},
       {"name":"top","image":"pic/chanpin1/z.png","prompt":"slow push-in on top view of arcade fightstick, white surface","subtitle":""}
     ]
   }
   ```

## 阶段 3：Agnes 代理生成（本地图 → base64 → 代理 → 下载）

驱动 `scripts/agnes_film.py`：
- 读插件 `/config` 拿 apiKey + videoModel（默认 `agnes-video-v2.0`），**不硬编码**。
- 每张图：`b64_image()` 压到 ≤1024 宽 JPEG → base64 data URL → `POST {base}/proxy/v1/videos`
  （body: `model, prompt, num_frames, frame_rate, image_url`）。
- 返回 `video_id` → 轮询 `{base}/proxy/agnesapi?video_id=xxx` 直到 `completed` → 下载 `video_url`。
- **异步并行提交**：先循环提交全部任务，再逐个 poll，显著省时（7 张图并行 ~35s/张，总 ~2 分钟）。
- 经验值：验证单张约 34s（queued→in_progress→completed）；输出约 1088×832 / 16fps / 1–2s / h264 + AAC。

> 失败排查：① config `configured:false` → 先在 WorkBuddy 登录 Agnes 插件；
> ② 端口非 4264 → 设 `AGNES_BASE`；③ ffmpeg 缺失 → 设 `FFMPEG_PATH`。

## 阶段 4：ffmpeg 拼成片

`agnes_film.py` 的 `concat()` 自动完成：
1. 每段 `scale + crop` 统一到 `size`（默认 1080×1080 方形，适配朋友圈/抖音/IG）。
2. 有字幕的段叠加 `drawtext`（红/白字 + 半透明黑底框，保证白底图可读）。
3. `xfade=transition=fade:duration=0.4` 两两交叉淡入淡出，`offset` 按各段真实时长动态计算
   （`off += dur[k-1] - xfade`），避免写死导致黑屏或重影。
4. 可选起止 `fade` 淡入淡出。

成品：约 15s 1080×1080 h264 30fps 2–4Mbps，零 credits、零联网（仅 Agnes 云端算 AI 运镜）。

## 与「HTML 复刻版」的关系

- `video-ref-to-film-html` skill：把参考片做成 HTML/CSS 动画（低保真、可交互、无真 AI 运动）。
- 本 skill：生成**真 AI 运镜 + 音效**的 mp4（高保真）。两者可并行：HTML 给领导看低保真对照，
  Agnes 出最终成片。
