---
name: web-video-ppt
description: 给已有的 HTML 幻灯片/演示 deck(swiss 框架、deck-view-model JSON)注入「AI 旁白朗读 + 读完自动翻页 + 浮动控制条」的 TTS 解说功能。Use when 用户拿着现成的多页 HTML 演示(index.html / 单文件 PPT / 宣传 deck)要求「配旁白让 TTS 照着朗读」「讲完自动翻页」,或已有的 narration-copy.md 需要重新注入/换语音语速。零 CDN 依赖,纯 speechSynthesis。
---

# web-video-ppt —— 给 HTML 幻灯片注入 TTS 旁白朗读

> 从真实项目(Hesi 15 页宣传 deck)提炼。把「AI 自动翻页 + 中文旁白朗读」注进**任何** swiss 框架的 HTML 演示,不重建页面。

## 何时用
- 已有 `index.html` 多页演示(每页一张 slide,deck 有 `swiss-slide-change` 事件与 `window.go(n)` 翻页函数),要加中文朗读解说。
- 用户要求:旁白文案能对照修改(生成 `narration-copy.md`)、点按钮开始、读完自动翻页、末页停止。
- 想换语音(默认中文男声 Yunjian/云健,1.25 倍速)或语音在无音频环境挂起时报错。

**不适合**:需要逐字逐句字幕同步、录屏成片的推广视频(用 web-video-v5.1 / v7.1)。

## 快速开始
```bash
# 1) 准备旁白映射 JSON({"slideKey": "旁白", ...}),页序自动从 deck-view-model 读取
# 2) 注入(自动备份 index.orig.html,幂等,重复跑会替换旧模块)
node inject-narrate.mjs path/to/index.html --json narration.json
# 3) 校验
node verify-inject.mjs path/to/index.html
```
不传 `--json` 会注入内置占位文案(仅试跑用)。输出 `narration-copy.md`(旁白对照表,用户改这里再重跑即可)。

## 原理
- **页序**:从 `<script id="deck-view-model">` 的 `vm.slides[]` 取 `key/layout` 生成 `ORDER`,旁白按 `slideKey → 文案` 映射;无映射则按 index 兜底。
- **朗读**:`speechSynthesis` 逐页朗读 → `onend` → 350ms 后 `window.go(idx+1, {animate:true})` 自动翻页 → 末页 `stop(true)`。
- **控制条**:fixed 底部胶囊条(▶ 解说 / ⏸ 暂停 / ⏹ 停止 + `N / total` 进度)。
- **API**:`window.__hesiNarrate = {start, pause, resume, stop, index, state}`。

## 关键坑(都踩过,必须遵守)

| 坑 | 根因 | 修复 |
|---|---|---|
| **翻页后不播下一页** | deck 用**裸 `dispatchEvent()`(= window.dispatchEvent)派发 `swiss-slide-change`**,自身监听也在 window;若模块监听 `document` 永远收不到 | 模块必须 **`window.addEventListener('swiss-slide-change', ...)`**(speak 与进度条两处都挂 window;document 那份多余可留) |
| **Online 神经语音挂起**(Yunyang/Yunjian Online Natural 在 headless/无音频 CDP 环境不触发 onend) | 无音频输出设备时在线语音流卡死 | 内置 **90s watchdog**:`setTimeout` 到点强制 `cancel()+翻页`(最长旁白 ~25s@1.25x,90s 安全);真实浏览器不触发 |
| **语音没选对** | `getVoices()` 首帧可能为空,且 Yunjian 要等 `voiceschanged` 后才出现 | `onvoiceschanged = pickVoice` + 300ms 兜底重试;回退链 Yunjian→Yunyang→Kangkang→任意 zh-CN |
| **倒灌旧回调** | utterance 的 onend/onerror 异步回调用旧状态 | **epoch token**:speak 时捕获 `token`,回调里 `t !== token` 直接丢弃;stop/start 时 `token++` |
| **重复注入叠加** | 跑多次脚本生成多份模块 | 注入前正则移除旧 `<script id="hesi-narrate">` 块(幂等) |
| **文本为空页卡死** | 某页无旁白文案 | 空文案直接 `scheduleAdvance` 跳过,不朗读 |

## 语音与语速
- 默认 `rate = 1.25`(用户要求),改 `u.rate` 一行即可。
- 男声优先:Yunjian(云健)→ Yunyang(云扬)→ Kangkang(小康)→ 女声/其他神经音 → 任意 zh-CN。
- Windows Edge 的 `speechSynthesis.getVoices()` 在页面加载**后**才完整(onvoiceschanged),验证时要等 voiceschanged 后再点解说。

## 验证(浏览器,非 headless 才可靠)
1. 静态:`node verify-inject.mjs` 检查注入块唯一、在 `</body>` 前、语法 OK、备份存在。
2. 动态(Edge CDP 9222 + 静态服务):导航 → 检测 `__hesiNarrate` 存在 → 布防探针(包装 `window.go` 记录 `go(n)` 调用、加 `window` 级 `swiss-slide-change` 日志)→ `go(0)` 回首页 → 点「▶ 解说」→ 等最长旁白时长后确认 `slideIdx` 递增 + `speaking:true`。
3. **headless 判定**:旁白 40s 以上仍不翻页且 `speaking:true` = Online 语音在无音频环境挂起(环境问题,非代码问题),watchdog 会在 90s 兜底推进;真实浏览器不受影响。

## 文件
- `scripts/inject-narrate.mjs` —— 注入脚本(含完整模块代码与旁白映射处理,用法见文件头注释)
- `scripts/verify-inject.mjs` —— 静态校验脚本