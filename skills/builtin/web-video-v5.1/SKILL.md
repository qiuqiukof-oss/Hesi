---
name: web-video-v5.1
description: 制作「启动页 + 多页内容 + 真实 Edge TTS 旁白 + 逐句淡入淡出字幕 + 满屏实时动态」的浏览器短视频（单文件 HTML，零外部依赖）。适用于产品故事、人物叙事、科普推广类视频，导出后可用 Win+G/F11 录屏。
---

# web-video-v5.1 —— 启动页叙事短视频

> 本 skill 是从实际项目（Hesi 推广片）提炼的可复用制作法。配套 `template.html` 是一份**完整可运行示例**（含 Hesi 文案与全部交互），直接改文案即可复用，不必从零写。

## 一、何时用
- 要一个**能自动朗读旁白**的产品/人物故事视频，且不想接云端 TTS、不想装环境。
- 受众在中文环境，希望旁白自然（Neural 嗓）、字幕跟读、画面持续有动态。
- 单文件 HTML，双击即开，适合录屏发抖音/B站/视频号。

## 二、依赖与硬限制（务必先告知用户）
1. **语音靠浏览器原生 `speechSynthesis`**：实际音色取决于用户电脑已装的「在线神经语音」包（Windows：设置→时间和语言→语音→添加在线语音）。没装方言包就听不到方言。
2. **必须用户点击才能播**：浏览器禁止无手势自动朗读。设计上放一个启动页，点「▶ 开始播放」才进入并朗读。
3. **iOS/Safari 的 `onboundary` 事件不可靠**：卡拉OK 高亮在 Safari 可能不逐字亮，属已知环境差异，不影响朗读。

## 三、制作流程
1. **先写文案**：用「去AI味」原则（第一人称、口语、具体细节、砍营销腔）写 Markdown 故事稿。
2. **拆分页口播**：把稿子切成 N 页，每页正文写进容器元素的 `data-voice="..."` 属性（整页一句话或一段，作为单条语音朗读）。
3. **搭骨架**：启动页（`#start`）+ 舞台（`#stage` 放 `.slide` 绝对定位全屏页）+ 右侧控制面板（`#panel` fixed）+ 底部滚动条（`#ticker`）+ 字幕条（`#subtitle`）+ 波形条（`#wave`）。
4. **填每页实时动态**：终端日志流、浏览器自动填表、圆桌气泡、GPU 压力条等，纯 CSS 动画 + `setInterval` 注入文本，持续在动。
5. **接语音引擎**（见第四节）。
6. **接字幕引擎**（见第五节）。
7. **语法自检**：`node -e "const fs=require('fs');const h=fs.readFileSync('x.html','utf8');new Function([...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x=>x[1]).join('\n'))"`，确保内联 JS 不报错。

## 四、语音引擎（真实 Edge TTS 优化要点）
- **选嗓**：`initVoices()` 遍历 `getVoices()`，过滤 `lang` 以 `zh` 开头，按 `natural|neural` 排序，默认选第一个神经嗓。
- **整页单条朗读**：把一页 `data-voice` 作为**一整条** `SpeechSynthesisUtterance` 播，句号处只是自然短停顿，**不要**按句拆成多条（拆多条会每个句尾加长停顿，听起来一顿一顿）。
- **句间无缝**：靠 `utter.onend` 接下一句/下一页，**不要**用 `setTimeout` 硬等。
- **epoch 代次令牌防不同步**（关键）：
  ```js
  let epoch=0;
  function playNar(){
    epoch++; const my=epoch;
    try{speechSynthesis.cancel();}catch(e){}   // 清掉旧队列
    // ... 朗读循环里每个回调开头:
    // if(my!==epoch)return;  // 旧循环立即退出
  }
  function stopNar(){ epoch++; /* cancel */ }
  ```
  切嗓色/语速/翻页都会重调 `playNar`，没有 epoch 就会新旧两条循环并行 → 字幕和声音错位。
- **点击才播**：启动页按钮 `onclick="hesiStart()"` 里调 `playNar()`，满足用户手势要求。

## 五、字幕引擎（逐句淡入淡出，去滚动）
- **容器**：`#subtitle` 绝对定位 `bottom:3.2vh`（在 `#ticker` 顶 3.4vh 之上、不压波形条），`overflow:hidden`，固定单行高。
- **强制单行**：`#subInner{white-space:nowrap; flex-wrap:nowrap; line-height:1}`，长句**不换行不省略**。
- **fitSub 自动缩字**（杜绝两行/溢出）：显示每句时测 `subInner.scrollWidth > sub.clientWidth` 就逐步减字号（每次 -0.5px，最小 10px）直到塞进一行。
- **淡入淡出**：维护 `curSegIdx`；`showSeg(i)` 先把 `#subInner` 加 `.fade`（opacity→0，240ms），`setTimeout(commitSeg,i?240:0)` 再换内容并去掉 `.fade`（淡入）。
- **卡拉OK 高亮**：`onboundary` 算当前字 index → `paint()` 给 `.ch-now/.ch-done/.ch-pending` 上色（用 `splitSeg`+`buildOff` 把句子拆词并记录每个词字符偏移）。
- **不要在字幕里做滚动**（旧方案 `#subTrack` 滚动长句会裁切且当前字飘边），淡入淡出体验更稳。

## 六、方言预设（可选）
```js
const DIALECTS=[
  {label:'东北话（辽宁·晓北）',uri:'zh-CN-liaoning-XiaobeiNeural'},
  {label:'广西话·南宁白话（粤语 XiaoMin）',uri:'yue-CN-XiaoMinNeural'},
  {label:'广西话·桂柳话（西南官话）',uri:'zh-CN-sichuan-YunxiSichuanNeural'},
  {label:'上海话（吴语·晓晓）',uri:'wuu-CN-XiaoxiaoNeural'}
];
```
- `changeVoice()` 按 `voiceURI===d.uri || name===d.label` 命中，不依赖系统枚举，下拉框永远显示。
- 初始化时检测系统是否装该 URI：未装则在面板显示黄字提示「请到 Windows 设置添加在线语音」，并回退上一嗓色试听。
- 注意：微软**没有**单一「广西话」voice；南宁/梧州白话用 `yue-CN`，桂柳话（西南官话）近似用 `zh-CN-sichuan`。"广谱广西"就是这两个组合。

## 七、控制面板必做（否则点击无效）
- `#panel` **必须** `position:fixed; top:0; right:0; z-index:70`，并 `pointer-events:auto`。
- 原因：全屏 `.slide` 是 `position:absolute; inset:0` 定位层，按 CSS 堆叠规则会盖在非定位的面板之上，导致点击穿透。这是「面板按钮点了没反应」的头号原因。
- 按钮绑定用 `addEventListener`（如 `voiceSel.addEventListener('change',changeVoice)`），别只写函数不绑定。

## 八、已知坑速查
| 现象 | 根因 | 修复 |
|---|---|---|
| 点了播放既没声也没字幕 | `playNar` 首行调了未定义的 `stopAuto()` → ReferenceError | 补 `function stopAuto(){}` |
| 面板按钮全点不动 | 面板缺 `position:fixed`，被全屏 slide 盖住 | 加 `position:fixed;z-index:70` |
| 切换嗓色没反应 | `changeVoice` 没绑到 `select` 的 change | `voiceSel.addEventListener('change',changeVoice)` |
| 字幕压住底部滚动条 | `#subtitle` 与 `#ticker` 垂直区间重叠 | 字幕 `bottom` 高于 ticker 顶（3.2vh） |
| 字幕出两行 | `flex-wrap:wrap` + 长句 | `nowrap` + `fitSub` 缩字 |
| 字幕/语音不同步 | 切嗓色旧循环未 cancel | epoch 令牌 + 开头 `cancel()` |
| 进页面自己响（不符合点击才播） | 有 `setTimeout(playNar,3000)` 自动播放 | 删掉定时器 |

## 九、文件
- `template.html`：完整可运行示例（Hesi 推广片），含启动页、13 页、真实 TTS、淡入淡出字幕、方言预设、实时动态、fixed 面板。复制后改 `data-voice` 与每页 DOM 即可。
