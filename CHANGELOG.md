# Changelog

All notable changes to **Hesi（合思）** are documented here. This project follows
a lightweight [Keep a Changelog](https://keepachangelog.com/) convention; versions
use `vMAJOR.MINOR.PATCH-<tag>`.

> **版本号纪律（Versioning Discipline）**
> - **单一事实源（single source of truth）**：`package.json` 的 `version` 字段。改版本只走 `node scripts/bump-version.mjs <新版本>`。
> - **人类可读留痕**：本文件顶部 `## [vX]` heading 必须与 `package.json` 一致；`bump-version.mjs` 会自动同步顶部 heading。
> - **不可变快照**：git tag `vX` 在发版时打，是发布的冻结点。
> - **发版前自检**：`npm run check:version`（= `node scripts/check-version.mjs`）会校验 ① package.json 与 CHANGELOG 顶部一致 ② tag 是否存在，不一致直接报错拦下。
> - 三者任一对不上都会被 `check:version` 拦住，避免再次出现 `0.8.2-fix` vs `0.8.3-fix` 这类漂移。

> **完整历史发布记录**：`v0.1.0-optimized` → `v0.10.0` 共 96 个版本的逐条发布说明（含未在本文件展开的历史补丁版）见
> [`CHANGELOG-ARCHIVE.md`](./CHANGELOG-ARCHIVE.md)。本文件保留当前版本与精选里程碑。

---

## [v0.10.1] — 2026-12-22

> 开源发布：许可证改为 MIT，并拆分公开仓库（不含第三方连接器/专家库、便携运行时与证书）。

### 📄 许可证与合规

- **许可证改为 MIT**：`LICENSE`、`package.json`、`package-lock.json`、README 徽章与许可章节统一为 MIT。历史版本曾以 Elastic License 2.0 发布；自本版本起，本仓库全部代码按 MIT 授权。
- **新增开源文档**：`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`THIRD-PARTY-NOTICES.md`、`.github/PULL_REQUEST_TEMPLATE.md`；重写 `SECURITY.md` 与 `security.txt`。
- **公开仓库精简**：不再提交 `vendor/`（第三方连接器与专家库）、`node/`（便携 Node）、`tray/traybin/`（托盘原生二进制）、`hesi-certs/*.pem` 与 `mkcert.exe`、`.env`、内部 `plans/*.md` 与 `plans/*.sh`、未标明许可证的 `skills/builtin/personal-homepage/`。
- **Node 版本基线**：`engines` 与 CI 对齐为 Node.js >= 20（原 README 写 >= 18，但 doctor 实际要求 >= 20）。
- **安全清理**：`kb-bridge/lib/license.js` 的 `issueLicense()` 不再内置默认密钥，改用 `KB_LICENSE_SECRET` 环境变量。

## [v0.10.0] — 2026-12-16

> 云端指挥官闭环（M1 协议 + M2 传输）+ CDP 浏览器 profile 持久化（登录态不再被清空）+ 版本纪律修复。

### 🆕 云端指挥官（cloud-commander）

网页版 Gemini / ChatGPT（免费层）当指挥官、本地 Agent 当执行官的闭环：网页只做规划与下发结构化指令，本地负责执行、验收、如实回报，直到 `<<<PROJECT_DONE>>>` 或触发熔断。

- **传输层 `lib/web-commander.js`**：双引擎适配（Gemini / ChatGPT，含 2026-12 ChatGPT 新界面 `[data-dil-response]` 选择器）、页面状态读取、模拟人工发送（`keyboard.insertText` 优先，兼容多行与中文）、完成判定（停止按钮消失 + 文本稳定 2.5s + 协议哨兵三条件）、正文提取、协议解析与指令校验、异常识别（`login_required` / `captcha` / `rate_limited` / `ui_changed` / `empty_reply`）。不依赖 MCP / express，可纯单测。
- **HTTP 路由 `routes/browser/routes-commander.js`**：`POST /api/browser/commander/{open,ask,new_chat,screenshot}` + `GET .../status`。页面选择优先复用已成对打开的引擎标签，新建 tab 绝不触碰 Hesi 管理页；逻辑状态一律 HTTP 200 + `success:false`，避免 AI 侧 JSON.parse 失败。
- **MCP 工具 `mcp/tools/commander.js`**：`commander_open / commander_ask / commander_new_chat / commander_screenshot / commander_status` 五个工具注册进 `mcp/tools/index.js`。
- **Skill `skills/builtin/cloud-commander/`**：参数、六阶段闭环流程、安全门（L0–L3 指令分级、workspace 牢笼、发送前脱敏、熔断）、落盘产物（STATE / PLAN / DECISIONS / TRANSCRIPT / REPORT / artifacts）；`references/` 含固定协议提示词、任务卡、回报与状态模板。
- **设计文档 `docs/cloud-commander-design.md`**：三层架构（传输 / 协议 / 安全）、完成判定与异常矩阵、里程碑 M0–M4 与本次落地状态。
- **单测 `test/web-commander.test.js`**：14 项（协议解析 / 指令校验 / 状态识别 / 完成判定 / 截断 / skill 扫描）。

### 🔧 CDP 浏览器 profile 持久化

- **`lib/cdp-profile.js`（新）**：拉起 CDP 浏览器（托盘窗口 / 服务内 headless 兜底）前不再整份删除 `data/cdp-profile`，只清会话恢复文件（`Current Session` / `Current Tabs` / `Last Session` / `Sessions`），保留 Cookie、网站登录态、localStorage 与设置；退出标记改写 `Normal`，避免 Chromium 弹「要恢复页面吗」气泡。
- **`lib/browser-profiles.js`（新）**：浏览器农场持久化会话——按名字把 Playwright `storageState`（cookies + localStorage）落盘 `data/browser-profiles/<key>.json`，创建同名会话时自动恢复，做到「登录一次、以后 AI 直接复用」；会话名做稳定安全 key 映射（中文可用）。
- **接线**：`routes/browser/manager.js`、`routes/browser/routes-farm.js`（farm `persist` 参数）、`mcp/tools/browser.js`、`server.js`、`tray/tray.js`、`lib/cdp-auto-launch.js`、`lib/disk-cleanup.js` 同步改造。
- **单测**：`test/cdp-profile.test.js`、`test/browser-profiles.test.js`。

### 🐛 修复

- **版本纪律**：`package.json` 停在 0.9.11 而 CHANGELOG 顶部仍是 v0.9.10（0.9.11 发版漏写条目），`npm run check:version` 在 main 上本就是红的——本次统一到 v0.10.0 并补条目。
- **license 元数据对齐（历史）**：当时将 `package.json` 的 `license` 与仓库 `LICENSE` 统一为 Elastic-2.0；本次开源整理已全部改为 [MIT](./LICENSE)。

### ⚠️ 已知

- 技能库 catalog 是缓存：往 `skills/builtin/` 新增目录后需点技能库「🔄 重新扫描」（`POST /api/skills/ingest`）才进 AI 检索池。本次已对 `cloud-commander` 执行过一次；registry 的 mtime 漂移自动重建尚未实现。

## [v0.9.12] — 2026-08-28

> 玻璃拟态视觉风格 + 主题编辑器。

### ✨ 新功能

- **玻璃拟态视觉风格**：新增 `[data-style="glass"]` 作用域（Glassmorphism 光源光斑 + 噪点纹理 + 香槟金强调色）；全局 DOM 自动 glass 化（侧栏 / 右面板 / 弹窗 / 气泡 / 输入框 / 终端区 / 抽屉面板）；视觉风格切换集成到主题选择器，6 套配色 × 2 种风格可自由组合。
- **主题编辑器**：6 组颜色选择器（背景 / 文字 / 强调色 / 边框 / 终端 / 语义色）+ 实时预览卡片与消息气泡，自定义主题保存到 `localStorage`。
- **导入 / 导出**：当前主题可导出为 JSON 文件，导入 JSON 注册为新主题。
- 主要文件：`theme-editor.js` / `theme-editor.css`（新增）、`theme-registry.js`、`theme-switcher.js`、`theme-selector.js`。

## [v0.9.11] — 2026-08-27

> Hesigit 结构化日志与任务回放黑匣子。

### ✨ 新增 Hesigit

- **四路埋点**：`terminal` / `tool.call` / `agent.turn` / 全局错误，JSONL 追加写入 `data/hesigit/`，零原生依赖；埋点均以 `try/catch` 包裹，采集失败不影响宿主运行。
- **组织层**：Issue / Label / Milestone / Lesson（GitHub 模式本地化）+ Lesson 失败案例库 + Jaccard 相似失败推荐（UI 手动触发，不注入 prompt）；旧 `.workbuddy/memory/*.md` 可一次性幂等导入为 Lesson。
- **保留策略**：热数据 10 天 JSONL + 超期 gzip 冷归档 + Lessons / Issues 永久保留，透明读写归档。
- **安全与性能**：敏感字段脱敏（apikey 等）+ 大文本 side-file offload。
- **`/hesigit` 回放页**：三栏紧凑布局（任务列表 / 时间轴播放器 / 详情抽屉），Mermaid 模板风格导航；时间戳按浏览器本地时区显示；未授权访问显式展示 401/403/5xx 错误横幅。
- **开关**：`HESIGIT_ENABLED=0` 关闭采集；`HESIGIT_KEEP_DAYS`（默认 10 天）/ `HESIGIT_KEEP_MAX`（默认 3000 条）；`HESIGIT_AUTO_PRUNE=0` 关闭自动归档。

### 🐛 附带修复

- `routes/shared-cli.js`：`isAdmin` 判断增加 `req.user` 空值保护，未登录请求不再 500。

## [v0.9.10-fix] — 2026-08-25

> 防御性修复「邀请 AI 协作」。

- **根因**：`routes/shared-cli.js` 的 isAdmin 判断直接读取 `req.user.role`，未登录请求 `req.user` 为 `undefined` 时抛 `TypeError` → 500。
- **修复**：改为 `!!(req.user && req.user.role === 'admin')` 短路保护；已登录用户无感知，未登录请求不再 500。

## [v0.9.10] — 2026-08-25

> DSH 完整集成（零 C 盘依赖、provider 通用化）+ 共享终端协作 + web-grounding 对齐 + 版本纪律修正。

- **DSH 集成**：DSH_HOME 锚定项目 `data/dsh-home`（路径修复，不再共享 H 盘根）；凭证通用化（内置/自定义 provider 均写入）；init 幂等静默；provider 从 Hesi「模型服务」`_default` 读取（不再硬编码 deepseek）；韩文注释中文化。
- **版本纪律**：0.9.9-fix6 → 0.9.10 统一（package.json / lock / CHANGELOG，check:version 通过）；CHANGELOG 补 fix7/fix8 章节。
- **web-grounding**：plugin.json 版本 0.1.0 → 0.1.1（对齐事实源）。


### ✨ 新功能：共享终端「邀请 AI 协作」
- 用户在 Hesi 打开的任意 CLI（含 WSL）会话 hover「邀请 AI 协作」→ AI 半路接入**同一个真实 PTY**（非新建、非外部窗口）。
- **Phase 0 桥**：userId↔tabId 共享映射 + `POST /api/cli/:tabId/share|unshare` 登记接口；ws-handler 常驻 200KB 环形输出缓冲 + `readTabOutput/writeTab`；MCP 工具 `session_collab`（tail 硬限、单次任务制、非行式屏蔽 vi/top/less 等）。
- **P1 安全闸闭环**：敏感命令二次确认（rm/sudo/kill/git push/curl -X DELETE/format… → `confirmRequired` + 一次性 confirmToken，凭 `session_collab_confirm` 才真写）；并发写锁（10s TTL 自动释放）；用户 typing 信号（1.5s 内敲键 → AI 暂缓写入）。
- **P1b/P1c AI 感知打通**：`session_collab`/`session_collab_confirm` 进入主聊天工具表（`ALLOWED_TOOL_NAMES` + `MCP_TOOL_NAMES` 双白名单），主聊天 system prompt 注入能力引导，userId 可省略（自动回退当前共享会话）。
- **P1d `/cli <指令>` 斜杠命令**：自动接管「激活中的 CLI」执行一条指令（免 hover 邀请），独立一轮返回输出、不入通用历史省 token；敏感命令同样二次确认。
- **P2 `/cli` 语义修正**：前端 `/cli` 菜单选中 CLI = **接管已开同名终端**（切过去 + 自动邀请协作）而非新建空终端；后端 `/cli` 定位改为「优先已共享 tab → 回退最近激活 tab」。

### ✨ cli-collab-v2
- 执行历史记录与回放；命令执行智能等待（非固定 2.5s）；结构化上下文返回；`/cli` 升级为三级模式；防循环（无休止来回保护）。
- refactor：清理冗余代码、修复内存泄漏、补充非行式程序列表、`.gitignore` 补全。

### 验证
- 逻辑测试全过：P1 闸门 10/10、P1b 4/4、P1d 7/7、P2 接管语义 5/5；后端 `node --check` 全过；`public/bundle.js` 已重建。
- 已知项：`runRoundtable` 无 key 测试在常驻本地 LLM 环境下为环境假阳性（非回归）。

## [v0.9.9-fix7] — 2026-08-24

> 减法冲刺（debt sprint）。基于 `baseline-0.9.9-fix6` 的纯减法重构，导出契约 100% 不变，全量回归零新增失败。

- **P0 绿基线**：`npm ci` 锁定依赖（619 包 / 0 漏洞）。
- **P1 legacy 清理**：移除 `LEGACY_MARK_*` / `stripLegacyBlock`；`LEGACY_COMPACT_THRESHOLD`/`LEGACY_MAX_OUTPUT` → `SAFETY_CAP_*`（数值语义不变）。
- **P2 插件测试补齐**：`test/plugins-manifest.test.js`（validateManifest 校验 5 插件）+ `test/plugins-web-grounding.test.js`（cleanText/formatResult）。
- **P3 解耦 shim**：`plan-policy.js` 删 `_pathTokens` 转发 / `isSystemPath` 薄包装，直连 `lib/command-path-tokens.js`。
- **P4 run-plan 模块化**：`runStepViaChatLLM` 抽至 `routes/ai-tools/run-step-chatllm.js`；`run-plan.js` 1784 → 1729 行，导出契约零变更。
- **验证**：Tier0 模块加载 ✅ / Tier1 隔离单测（plan 20/20、plugins 11/11、scope 10/10）✅ / Tier2 全量回归零新增失败 ✅（闸门 1 个疑似新增为 `runRoundtable` 环境假阳性，非回归）。

## [v0.9.9-fix3] — 2026-08-19

> AI 讨论链路两处修复 + logi-pay 物流收支插件接入（企业版）。

### 🐛 修复（AI 讨论链路）
- **AI 讨论模型回落 gpt-4o-mini**：`routes/chat/discuss.js` `resolveConfig` 此前丢弃
  `resolveForChat` 解析出的 provider 默认模型（如 agnes-2.5-flash），非 anthropic 一律
  硬回落 `gpt-4o-mini`——现接回 `resolvedModel`，决议链与主聊 `index.js` 对齐；注释明确
  讨论不读取 DSH 模型通道，与 DSH 完全分离。
- **收藏夹 CLI 无法识别为讨论伙伴**：`public/components/partner-store.js` 此前仅纳入
  `category==='agent'` 的 CLI，被 registry 误归为 `tool` 的收藏 Agent 在讨论下拉不渲染、
  不自动勾选——现建全量 registry 索引，凡存在于 registry 且非 `directory` 的收藏项均纳入
  伙伴候选（与 roundtable-view 范式一致）。

### ✨ 新增（logi-pay 模块接入）
- **`plugins/dulizhan/`**：物流+收支一体化插件（快递鸟/快递100 物流 + 微信支付 V3/支付宝/
  PayPal 支付；core 零外部依赖；独立服务 + Hesi 插件壳双形态；凭证 AES-256-GCM 加密保险库；
  `node --test` 23/23 全绿）。同源独立仓库：qiuqiukof-oss/hesi-logi-pay。
- **规划文档**：`docs/logi-pay-module-plan.md`（v2 定稿：渠道矩阵/适配器契约/分阶段路线图/决策点）。

## [v0.9.9-fix] — 2026-08-16

> 员工端局域网访问 DSH/Mesh 全链路修复发版（企业版，叠加 a768cca + d18d88a）。

### 🐛 修复（DSH 内嵌面板，员工端 http/https 局域网访问）
- **`crypto.randomUUID` polyfill**：http 局域网 IP（不可信 origin）下 `randomUUID`
  缺失导致选工作区/设置页报错——代理层注入 getRandomValues 版 UUID v4 polyfill
  （第一版 try 缺 catch 被浏览器静默丢弃，已修正语法）。
- **`/plugins/*` 回源**：DSH 前端 HMR 的 `EventSource("/plugins/events")` 绝对路径
  打到 Hesi 自身 404——新增 pluginsFallback 中间件，插件列表/设置页恢复。
- **WebSocket 握手透传**：`forwardUpgrade` 曾漏透传 `Connection: Upgrade` 头，
  浏览器判定握手失败导致 `retry #N` 循环——现完整透传。
- **连接中止不再杀全服务**：员工刷新/关闭 DSH 页面时 `ECONNABORTED` 曾被全局
  `uncaughtException` 当 FATAL 优雅关停整个服务——源头 try-catch + 白名单降级。
- **DSH 用户隔离**：不再信任客户端传的 `cwd`，按 `req.user` 经 `resolveToolBaseDir`
  计算沙箱（admin→全局，其余→个人沙箱）；agent 缓存 key 加 userId 双因子防
  跨用户复用（local 降级保持旧行为）。

### 🔒 Mesh 加密通讯（依赖 WebCrypto secure context）
- **https 落地修正**：`hesi-certs/server-key.pem` 私钥不入库，新部署缺失会静默
  回退 http 导致员工访问 https 握手失败——文档 §5 补生成方法与自检命令；
  明确 mesh 的 `crypto.subtle` 无法 polyfill，https 是唯一解（实测证书不受信任
  的 https 仍是安全上下文）。

### 📄 文档
- 新增 `docs/governance/DSH-员工端访问边界.md`：安全上下文边界、COOP 警告、
  WebSocket 事件流、https 落地坑、验证方法。

## [v0.9.9] — 2026-08-16

> 界面与授权微调（叠加前次 AI 会话的修改一并发版）。

### ✨ UI / 交互
- **左侧栏导航**：保留入口按钮大图标，去除中文导航标签里自带的 emoji 字符（成员与权限 / 连接器 / 人设 / 待审批 / 多维表格 / Mesh 通讯 等），仅保留纯文字标签。
- **DSH 引擎模式提示**：输入框占位提示改为无背景、蓝色加粗、呼吸式淡入淡出动画；并隐藏原生 placeholder，避免两行文字重叠。
- **DSH 引擎状态**：移除顶部状态条，改为输入区「🐋 ON」药丸按钮；GitHub 支持入口与分类标题前的小图标去除。

### ⚖️ 授权
- **许可证变更为 Elastic License 2.0（半开源）**：源码可见，但限制作为托管/云服务对外提供商业竞品；替换原 MIT LICENSE。

## [v0.9.8] — 2026-08-15

> Windows → Linux 迁移整合版：git 历史重建（784 commits 接入）+ 跨平台 node-pty 预编译 + Linux 一键部署 + 权限平衡方案落地 + 若干运行时 bug 修复。

### 🚀 部署与平台（本次整合核心）
- **git 历史重建**：私有仓库 `qiuqiukof-oss/Hesi` 完整历史（784 commits / 84 tags）接入本地，v0.9.8 起恢复版本控制。
- **跨平台 node-pty 预编译**（Terminal unavailable 根治）：`node-pty` 改为 npm alias → `@lydell/node-pty@^1.2.0-beta.15`，按当前平台自动安装预编译二进制（linux-x64 / win32-x64 / darwin-*），**免本机 C/C++ 编译工具链**，`require('node-pty')` 代码零改动。Linux 服务器 / Windows 托盘各自拉起对应平台构建。
- **Linux 便携 Node**：`node-linux/`（v24.14.1 linux-x64，与 Windows 便携包同版本），`start-all.sh` 自动检测优先使用。
- **一键拉起脚本 `scripts/start-all.sh`**：前置检查（node ≥18 / 依赖缺失提示 / 端口占用）→ 拉起 `server.js --with-mcp`（含 MCP 子进程 + CDP 浏览器）+ 可选 kb-bridge → 健康检查 / 优雅停止 / 后台模式 / status。
- **systemd 沙箱部署**（`docs/deploy/hesi.service`）：ProtectSystem=strict + ProtectHome + 低权账号 + NoNewPrivileges，OS 级兜底。

### ⚖️ 权限平衡方案（内网部署、OS 层兜底前提）
- 员工视角：个人工作区 + 团队共享区（`HESI_SHARED_ROOTS`）内自由读写，看不到他人沙箱 / Hesi 源码 / 系统目录；AI 助手与 CLI Agent 工具调用不受影响。
- 应用层收紧放开（内网受控 + systemd 沙箱兜底）：终端全开 `HESI_ALLOW_INTERACTIVE_TERMINAL=1`、browser evaluate 放开 `HESI_BROWSER_EVALUATE=1`、权限档位放开 `HESI_PERM_TIER_MAX=open`、上传扩展 zip/docx/xlsx/ppt、命令黑名单移除 git push / npm i -g / pip --user、CLI Agent bash 从只读白名单放开（保留破坏性 deny）。
- 证书模式可切换：`HESI_HTTPS=0` 强制纯 http（mesh 不可用）；默认 HTTPS（mesh 可用，浏览器点一次「继续前往」即过）。
- 方案文档：`docs/权限平衡方案-Linux部署.md`。

### 🐛 修复（迁移期实测）
- **AI 内置工具全线 404（严重）**：`internal-api.js` 的 fetchGet/fetchPost 未带 `/api` 前缀，`list_clis / list_agents / list_workflows / read_file / write_file / exec_terminal / browser_refresh` 全部打到不存在端点 → 统一幂等补前缀（MCP 侧 apiBase 自带 `/api` 不受影响）。
- **Chat SSE 重复响应 → 500**（`routes/chat/index.js`）：无 API Key 分支流式写头后抛错被吞，继续 `res.status(400).json()` → `ERR_HTTP_HEADERS_SENT`，加 `headersSent` 守卫。
- **微信 Bot 会话删除/追加 500**（`lib/memory/session.js`）：路径穿越加固正则误禁 `@`，bot 会话 ID（`bot:wechat-bot:<openid>@im.wechat`）被拦 → 白名单字符集放行 `@`（穿越防护不受影响）。
- **netforge-plugin 启动加载失败**：`type:module` 误声明，handlers 实为 CJS，删除后恢复（ESM 文件均 `.mjs` 不受影响）。
- **doc-convert 命令注入面**：pandoc 调用改 `execFile(路径, 参数数组)`，title/css 等参数不再经 shell 解析。

### 📦 专家库迁移
- 专家数据（93 包 / 447 位专家 + 2 头像）恢复至 `vendor/experts/`（随包分发、进版本库），`ws/experts.js` 合并读 vendor 静态库 + data 运行时导入；原 `data/experts/imported/` 95 个文件按决定从版本库移除（`data/` 为运行时目录）。

## [v0.9.7] — 2026-08-15

> 安全审查 S0–S3 落地 + skill-scoped 工具白名单（场景包）+ 进销存 4 缺陷修复移植 + memory 做强。
> 自 v0.9.6-ERP+ 以来 14 commits 的累积发布。

### 🔒 安全审查修复（S0–S3，基于《全局深度代码审查报告》）
- **Critical—sessionId 路径穿越**（`lib/memory/session.js`）：任意 JSON 文件读写漏洞收口——白名单字符集 + 显式拒绝 `..`（含编码变体），非法即抛错。
- **High—SSRF 重定向绕过**（attachments）：`redirect:'manual'` 逐跳跟随、每跳重校验 DNS + 公网 IPv4，≤6 跳，跳内网即拒绝。
- **High—路由遮蔽**：`/products/stock` 被 `:id` 吞掉静默 404——字面路由移至参数路由前注册。
- **Medium—期初导入并发同号**：withLock 未 await → 单据编号序列化丢失，补 await 取号回锁内。
- **Medium—process-detail 进程越权**：viewer 仅可查本人 PTY 会话 pid。
- **S3-1 权限拆分**：新增 `metrics:read-all`（admin/leader）；process-detail/kill 从硬编码角色升级为权限驱动（RBAC 单一事实源）。
- **S3-2 memory 做强**：消息数硬上限 `HESI_MEMORY_MAX_MSGS`（默认 2000，超限裁剪最旧）+ rollback 边界测试 4/4（无 checkpoint/损坏降级/连续回滚/栈有界）+ 压测 500 轮 4.6s。
- **基础设施收口**：`lib/fetch-safe.js`（出站 SSRF 统一防线）、`lib/path-safe.js`（路径段净化统一收口）、`lib/route-guard.js`（路由遮蔽启动期检查）、`lib/error-handler.js`（404 JSON 兜底）、`scripts/security-audit.mjs`（安全基线扫描，ERROR/WARN 分级）。

### 🛠 skill-scoped 工具白名单（场景包机制，ef08934）
- SKILL.md frontmatter `tools:` 声明 → 服务端护栏过滤（仅业务前缀可声明，危险工具 fail-closed）→ chat 命中该 skill 解锁对应 AI 工具（feature-flags 关闭的入口也可用）。
- keywords 触发词纳入 BM25 索引（中文检索命中率提升）；registry.search 修复无 category 未解包 bug。
- 首个场景包 **purchase-assistant**：低库存 → 查商品 → 建议量 max(minStock-现存,0) → 采购单草稿 → bot 确认 → 人工过账全流程 SOP + 金额「分」契约 + 只建草稿绝不过账红线。

### 📦 进销存 4 缺陷修复移植（自另一版本线实测，d0f8280）
- 调拨入仓均价改移动加权 blend（不覆盖目标仓原有成本）；负盘点流水 qty/unitCost 改正数（方向=out）；红冲 Math.abs(qty) 反向完整回滚；AI 建单 unitPriceCents 直接传「分」不再 ×100。
- 新增 `scripts/inv_audit.mjs`（3 场景 8 断言）+ `skills/builtin/inventory-ops.md`（金额分契约 + AI 安全红线 SOP）。
- **低库存误报根因修复**（97f2503/ac2ebc4）：minStock=0 无货商品漏报 → `qty <= (p.minStock || 0)`；无商品数据如实报告（三态区分），封堵 AI 编造「库存充足」。

### 🧹 工程卫生
- kb-bridge/data/index.json 移出 git 跟踪（自动生成文件不入库）；fs-personal-root flaky 测试根治（https 模式继承 + 固定端口）。

### 🚀 部署
- 源码包（zipball）不含 node_modules：服务端先跑 start.bat（doctor --fix 自动 npm install）。
- 部署模型 = 单进程单实例：HOST=0.0.0.0 + AUTH_MODE=enterprise。

## [v0.9.5-ERP] — 2026-08-13

> 专家广场（447 位市场专家）+ 定时任务（自动化）+ 进销存模块（v1.2）+ 两轮代码审查修复。

### 专家体系（WorkBuddy 市场集成，方案 B）
- 181 个 WorkBuddy 专家包导入：447 位专家（`wb:市场:包:agent` 幂等 id，分文件存储 `data/experts/imported/`），专家数据入库随 Release 分发（`4e05771` 补录）。
- 前端 `experts.html` 专家广场：分类/搜索/详情/「设为当前角色」/收藏；侧边栏入口。
- 专家读=config:read（全员）、导入=config:write（仅 admin）；orchestrator 复用 `expertId` 零改造。

### 定时任务（自动化任务）
- 零依赖 rrule 解析（DAILY/WEEKLY/MONTHLY/HOURLY/MINUTELY + BYDAY/BYMONTHDAY/多值 BYHOUR）+ 60s 调度引擎（`lib/automation-scheduler.js`）。
- 12 个内置模板（默认 PAUSED 防误触发）+ 用户自定义模板；`from-template` 一键创建。
- 执行身份恒为创建者（`role=owner.role` 绝不 admin）+ 高危步骤审批桥 + owner 隔离（他人 404/403）+ 失败重试 backoff。

### 进销存（可移植模块，v1.2 方案）
- `routes/inventory/` 自包含模块 + `compat.js` 能力探测（v0.7.x–0.8.1 个人版可装，缺审批/方法级权限自动降级）。
- 14 种单据声明式规则引擎、移动加权成本、BOM 组装/拆装、红冲留痕、recompute 对账、按月分文件存储。
- CSV 批量导入（商品/往来/期初，batchId 幂等）+ AI 工具（查询/预警/建草稿/整理导入）；AI 只读+只建草稿、不过账。
- 前端 `inventory.html` 独立页（概览/商品/BOM/采购/销售/库存/往来/报表/设置）+ 侧边栏入口。

### 审查修复（两份代码审查报告落地）
- 数据正确性：历史区间报表期末重放（快照−to 后流水）、store 月内日级过滤、期初往来"每 partner 首张 opening 单计一次"+红冲对称、CSV 导入 batchId 幂等。
- 收付款不绑商品（`stock:'none'` 跳过商品校验，前端/AI 工具去占位商品）。
- P0/P1：plan-git 测试 cleanup 递归修复、ws-handler outputBuffer 上限+限流 Map 上界、digital-employee timer unref、workflow 等待上限对齐 STEP_TIMEOUT(10min)、orchestrator PTY settled 守卫、sidebar emoji 转义（`\u{1F513}`）。
- 主题统一：全部独立页兜底 `xuan`；版本三件套同步（package.json/CHANGELOG/README）。

## [v0.9.5-fix] — 2026-08-12

> 移除本机桥（员工算力/文件桥），保留 KB 桥与网页端个人工作区，作为「服务端+客户端」新方案起点。

- **移除本机桥**：`08c2299` 移除 + `daf0e01` 修预存 ws-auth 测试；全量 node --test 1207 通过 / 0 失败。
- 根因：员工端旧便携包不支持 `llm:probe`、本地 LLM 始终不可达，决定放弃该方案。
- KB 桥（`kb-bridge/`）保留并持续增强；网页端个人工作区保留；新方案（服务端+客户端）待另议。

## [v0.9.4] — 2026-08-11

> 本机桥（hesi bridge）全链路加固与一键化 + BYOK 个人模型 + 员工自助运维能力。
> 基于 v0.9.3-fix 继续演进：桥安全自检 Batch A–E、一键配对（配对串 / bridge.pair 零输入）、
> per-user 本机命令白名单、AI 默认个人工作区、员工自助修改密码、个性化设置排版重排。

### 本机桥（hesi bridge）
- **Batch A 每用户桥令牌 + 身份绑定**：令牌与账号 uid 绑定、吊销即失效；令牌经 header 传输（不落 URL）。
- **Batch B allowlist 收紧为只读**：默认命令集只读化，解释器（node/python 等）需 opt-in 参数约束，杜绝任意代码执行。
- **Batch C 路径硬化**：realpath 防符号链接逃逸、`.conflict` 冲突文件排除、路径分段解析防穿越。
- **Batch D 同步可靠性**：两阶段清单 + `sync:pull` 限流 + 双基线冲突检测（远程已变不覆盖，保留双份语义）。
- **Batch E 通道与审计**：SSE 心跳/超时层级、viaBridge 审计、audit 可配置、工具结果审计。
- **一键配对（两台机器各一个动作）**：管理员「签发 → 复制配对串/下载 bridge.pair」→ 员工「双击 run-bridge.bat（或粘贴配对串）」即连，无需手填 server/token/uid。
- **员工启动零输入**：配对文件 `bridge.pair` 随分发包分发，双击 bat 自动连接；便携 node 免安装。
- **桥随托盘自动拉起**：可配置，与主服务同启；开机自启说明。
- **删除账号自动清理**：吊销其桥令牌 + 删除个人设置，杜绝「账号重建后孤儿 uid 身份错位」导致桥连不上的坑。

### 个人模型（BYOK / 本机模型）
- 成员可在「AI 设置」配置自己的模型（BYOK），个人优先、全局兜底；「我的模型在本机电脑上（经桥转发）」开关（viaBridge）——用自己的算力跑对话，数据不出本机。
- 对话命中个人模型时打印排障日志（`[chat] 个人模型生效 uid/provider/viaBridge`），一眼确认是否真正走个人模型。

### 权限与工作区
- **per-user 本机命令白名单**：每个成员可在 AI 设置追加自己本机允许的命令；生效白名单 = 管理员全局防线 ∪ 个人追加项，桥侧双重校验（个人只能追加、不能突破本地防线）。
- **AI 默认个人工作区**：`exec_terminal` 默认在「当前登录用户的个人工作区」干活（`user-workspaces/<uid>/`）；本机 admin / `HESI_TERMINAL_CWD=global` 回退全局工作区（团队协作不受影响）。

### 账号与安全
- **员工自助修改密码**：账号信息区「修改密码」（校验当前密码 + 新密码 ≥8 位）；改密后所有已登录会话（含当前）立即失效，须重新登录；全程落审计。
- 会话过期双保险（已有机制，文档明确）：不活动 7 天 / 绝对上限 30 天，可通过 `HESI_SESSION_TTL_MS`、`HESI_SESSION_MAX_LIFETIME_MS` 收紧（如每日一登）。

### 界面与体验
- 个性化设置改回单列紧凑排版，权限大块默认折叠，面板不再错位/溢出。
- 个性化设置新增「账号信息/关于」区（登录身份 / 账号 ID / 版本 / 部署模式，一键复制账号 ID）。
- 成员与权限页补桥令牌管理（签发 / 刷新 / 吊销，明文仅展示一次）。
- 本机桥在线时对话注入能力提示，引导 AI 优先使用 `local_*` 工具。

## [v0.9.3] — 2026-08-11

> 企业安全加固与运维能力更新：8 阶段安全修复（Phase1–Phase8）+ 企业运营护栏 + 知识库使用说明。
> 基于 v0.9.2-fix 的相邻加固继续演进；mesh 频道 ACL（Phase5）暂缓，待设计定稿后另版引入。

### 安全加固（多阶段）
- **Phase1 零风险速赢**：fs 路径白名单 Windows 大小写绕过修复；管理后台审计行 XSS 转义；新增 `HESI_PERM_TIER_MAX` 服务端档位封顶（企业模式默认封顶 open 档，堵死客户端自请求最高权限）。
- **Phase2 chat 角色闸 + context 读写分离**：RCE/写文件类工具（exec_terminal / write_file / session_write / execute_cli）在共享执行入口按 `workspaces:write` 硬闸，viewer/guest 即便绕过工具隐藏也无法调用；context 读操作降为 `workspaces:read` 档（viewer 可看）、写操作保留写档。
- **Phase3 AI-exec 链式命令校验**：引号感知切分 `&&` / `;` / `|` 后逐段校验 allowlist + deny，堵住「借首命令放行、后续任意二进制逃过」的链式绕过。
- **Phase4 调度器重试护栏**：计划失败达上限（3 次）移入 `failed/`，不再无限重试；成功路径原子 rename 到 `done/` 防重复执行。
- **Phase6 bot 通道硬化**：机器人请求恒注入受限权限档（默认最保守档），群消息默认只读；新增 per-sender 令牌桶 + 月度预算限流（微信/QQ 统一生效）。
- **Phase7 browser/evaluate 企业默认关**：页面内任意 JS 执行端点（审计边界、非沙箱）在企业多用户模式默认 403，可 `HESI_BROWSER_EVALUATE=1` 显式开启。
- **Phase8 P2 卫生**：日志脱敏扩展（Authorization/Bearer、CLI 标志内联值、key=value、URL userinfo）；12 处路由错误直出 `e.message` 收敛为泛化响应（详情脱敏落日志）；清理 QQ webhook 死代码；修正过时注释。

### 企业运营
- 补「最后一个活跃 admin 不可降级」护栏（防锁死）。
- 新增每日自动备份脚本与部署说明（Windows robocopy / Linux tar.gz，操作系统层调度）。
- browser/evaluate 403 提示面向最终用户（中文原因 + 开启方式）。
- 新增 Hesi 全功能口语化使用说明知识包（kb-bridge，6 篇文档 + 9 条 FAQ）。

### 内部整理
- 清理 docs/ 内部研发/审计/发布文档，保留企业有用内容与运行时加载内容（归档留存，不入库）。

---

## [v0.8.8-fix] — 2026-08-09

> 在 v0.8.8（KB-Bridge v1 + 便携 Node）之上的质量与体验修复累积版。

### 质量门禁（Phase 0）
- **fix(security)**: 关键路径 XSS 治理 —— 收口 `workspace.js` / `bots.html` / `mermaid-templates.html` / `right-panel.js` 等残留未转义点（统一走 `escapeHtml`），聊天/搜索/笔记输出本就走转义链已确认安全。
- **build**: 前端构建稳定性 —— 新增 `scripts/build-bundle.mjs`（先构建到临时目录再 cp 回 `public/bundle.js`，规避 Windows 文件锁导致的裸 `Access denied`），`build:main`/`build:dev:main` 改指该脚本。
- **test**: 修复完整测试套件固定 3 失败 —— `run-plan.test.mjs` 累计超时（根超时 30s→60s）+ `mcp-smoke.cjs` 重写为密封测试（自管 kb-server 依赖，不再依赖外部陈旧服务）。基线稳定 0 失败。

### 工具生态与跨会话记忆（P2 #40）
- **feat(tools)**: 工具热重载闭环 —— `toolRegistry` 新增 `unregister`/`onUnregister`，插件 hot-reload 时清理旧 aiTools，避免 `Tool already registered` 导致新 handler 永不生效。
- **feat(memory)**: 跨会话显式偏好（Layer B）—— 新增 `lib/memory/preferences.js` + `routes/memory/preferences.js` + 前端「📌 偏好」Tab，偏好块注入 AI 系统提示（scope: general/style/workflow/tech/safety）。
- 修复静默 bug：`facts.js` 误用 `readJSON` 读 Markdown `profile.md`、`recall.js` 向量重排误拿 Promise 当向量（NaN）已改 `relevantAsync`。

### 状态栏与聊天 UX（P2 项5）
- **fix(ui)**: 侧边栏连接状态 `degraded`（服务忙碌）补专属 amber 样式，与 connected/disconnected/error 形成一致状态色。
- **ui**: 对话模式「日常开发 ▾」pill 从独立 mode-bar 行搬入 header 行内（释放聊天区空间），按钮间距与对话气泡加宽（max-width 85%→95%，保留自动换行）。
- 新手引导气泡：箭头锁定目标元素（精确指向）；⭐AI讨论 / ⚡自动执行 / 💬对话模式 / 📂全局工作空间 / ⚙️个性化设置 等气泡位置按实测微调；深度游新增「个性化设置」步骤。

### 工程
- 单文件反臃肿准则落地；清理遗留测试目录与空脚手架；`eslint` 0 error、全量 307 文件 `check:server` 通过。

## [v0.8.8] — 2026-08-09

### 企业知识库桥（KB-Bridge）v1
- **feat(kb-bridge)**: 知识库桥前端按钮接入 Hesi 控制台（📚 知识库桥），打开独立检索页；空状态补详细使用说明，标题改名 `Q企业知识库`；修复按钮点击无反应（重建 `public/bundle.js`）。
- **feat(kb-bridge)**: 内置 `kb_search` 工具打通 Hesi AI 助手实时检索（BM25），企业私有知识纳入 AI 感知索引，对话财税 / 行业问题时自动引用企业知识库。
- **feat(kb-bridge)**: 企业包即插即用 —— 把符合 `pack.json` 规范的文件夹丢进 `kb-bridge/packs/` 即自动发现并建索引，每 60s 自动同步；对外暴露标准 MCP（SSE）连接器，任意 MCP 客户端可接入。
- **fix(kb-bridge)**: 深度 bug 检查修复 6 处 —— kbpack 标签解析笔误、engine `status()` 重复键丢 `industry`、mcp `kb_sync` 异步返回被误塞成 `{}`、同步轮询被目录存在性误门控、scanner 遇坏包整体崩溃、`server` 静态路径越界。
- **build**: 便携 Node 运行时（v24.18.0）随仓分发（`node/` 目录），目标机无需预装 Node 即可 `npm run kb:serve`。

### 修复（便携 Node 完整性热修）
- **fix(portable-node)**: 便携 Node 现补齐完整的 `node/node_modules/npm` 与 `corepack`（此前 v0.8.8 初版仅随仓 14 个顶层文件，缺失 npm 运行文件，导致 `tray.bat` 的依赖缺失自动安装报 `Cannot find module '.../node/node_modules/npm/bin/npm-cli.js'` 而无法启动）。补齐后下载解压即可 `tray.bat` 正常拉起服务；并对 npm 缺失加了清晰报错兜底。

## [v0.8.7] — 2026-08-08

### LLM 限流探测与自动切换（quota）
- **feat(quota)**: LLM provider 限流探测 + 软限流退避（Phase1+3）— 后端轮询 quota 接口 / 解析 429 响应头，识别限流后按指数退避 + 抖动做软限流调度，避免硬失败。
- **feat(quota)**: 429 / 断连时自动切换未限流备用 provider（Phase2）— `resolveWithFallback` 自动选择跳过已限流 / 排除列表中的 provider，热点 provider 下自动漂移到冷备。
- **feat(ui)**: 顶部栏限流倒计时与自动切换提示 — 状态栏显示剩余限流时间（如 `⏳ 名 限流 0:42`）与「正在切换备用模型」提示。
- **feat(ui)**: 状态栏常驻显示当前 LLM 模型 + 悬停气泡（阶段一）— 后端 `quota-state.js` 新增 `setActiveProvider` / `getActiveProvider` / `setActiveContext` / `getActiveContext`，`/api/quota-state` 返回 `{active, context, states}`；前端常态 `🟢 模型名 · 模型`，悬停气泡显示模型 / 上下文 / 限流 / 剩余配额。
- **fix(llm)**: 限流自动切换两处盲区修复（F1/F2）— F1: `resolveWithFallback` 自动选择查 `isThrottled` / `excludeIds`；F2: 网络错误透传 `err.cause.code`（`NETWORK_ERROR:CODE`），`stream()` 双保险捕获。

### UI / 体验
- **feat(ui)**: WS 延迟本机显示「服务忙碌」— 本机高延迟实为服务端主线程被占（非网络卡），改为显示「服务忙碌」避免数字焦虑，精确毫秒值移入 tooltip。
- **ui**: 右侧栏「笔记」Tab 改名「阅读」（MD 文件阅读器入口，更贴切）。

### 技能
- **feat(skill)**: 摄入 personal-homepage 个人主页生成技能（规则 + 模板，22 文件，不搬 React 源码）。

### 工程整洁度
- **chore(hygiene)**: release-notes 归位 + 根治测试临时目录泄漏；新增 `npm run cleanup` 脚本与 pretest 自动清理机制。

---

## [v0.8.6] — 2026-08-06

### 终端中文编码治本（Windows）
- **fix(terminal)**: 命令输出中文乱码根因定位——Windows cmd/dir 用 CP936(GBK) 输出中文，PTY/exec 捕获层把 GBK 字节当 UTF-8 误解（如「渲染.glb」真实 GBK 字节 `e4 d6 c8 be`），非 LLM 语义改写。新增 `lib/terminal-encoding.js` 的 `decodeCommandOutput(buf)`（字节层薄层：先验严格 UTF-8 合法则过、否则 `TextDecoder('gbk')` 还原再验），`process.platform==='win32'` 守卫，开关 `HESI_TERMINAL_DECODE`(auto/gbk/off)。接入 routes/tools.js、run-plan.js Track A、ws/pty.js createHeadlessExec。

### LOOP 执行可观测性 + 韧性
- **feat(loop)**: 执行状态条（P1）+ 徽标（P2）按需显隐，实时可见 LOOP 在做什么、哪里出问题。
- **fix(loop)**: 非流式对齐 + `capToolRounds` 伪造成功修复 + 语义 compact，提升长任务韧性。

### 文件名识别鲁棒性
- **fix(filename)**: 术语钉死 + 误写兜底，AI 生成 / 引用文件名更可靠。

### 死开关清理
- **chore**: 删除 `EMBED_MODEL_PATH` 死字段（`config.js` 实际读 `HESI_EMBED_MODEL`）；澄清 bot 占位（`HESI_BOT_WECOM_TOKEN` 等）为「M2+ 未实现，设了静默无效」。

---

## [v0.8.5] — 2026-08-06

### 安全（Security Hardening Batch）
- **P0-1 鉴权补挂**：补齐缺失的鉴权闸，未授权请求一律拒绝。
- **P0-2 MCP 策略**：收紧 MCP 工具调用策略，禁止越权触达。
- **P0-3 XSS**：净化用户侧 HTML/Markdown 渲染入口，堵脚本注入。
- **P0-4 SSRF**：对出站 fetch/代理做内网与保留地址拦截。
- **P0-5 SVG**：限制 SVG 上传/内联中的脚本与 `foreignObject` 风险。
- **P0-6 CSP 收紧**：CDN 白名单 7→1，mermaid 图表本地化渲染（去外部依赖）。
- **P1-4 TTL**：敏感凭据/临时态加 TTL 自动失效。
- **P1-5 重启计数**：进程重启计数纳入风控阈值。
- **P1-6 preset 环**：消除 preset 配置循环引用导致的启动卡死。
- **P1-9 stack**：栈回溯/错误信息脱敏，避免泄露内部路径。

### 特性（Features）
- **feat(ai)**: AI 自动发现并可调用 Hesi 一方功能（多维表格 / 内容工作区 / Agnes / Mesh），无需硬编码接线，LLM 通过工具清单动态调用。
- **feat(tables)**: 多维表格 WS 实时广播——多人协作编辑即时同步（Phase 1A）。
- **feat(tables)**: 列排序 / 单字段筛选 / 多选批量操作（Phase 1B）。
- **feat(tables)**: AI Agent 扩展建表 / 改字段，带强制人工审批闸（Phase 1C）——操作描述由后端 `describeSchemaAction` 动态生成。
- **feat(tables)**: 附件字段上传 UI（Phase 1D）。
- **feat(workspace)**: 内容工作区实时列表同步 + 版本历史回滚 + 搜索分页（Phase 3A/3B/3C）。
- **feat(mesh)**: channelKey 持久化 + keyId 版本化——重启后历史消息可解密（Phase 2A）。
- **feat(mesh)**: 心跳 pong 响应（Phase 2B）。
- **feat(doc)**: Obsidian 式文档编辑器——块式 Markdown 编辑器核心 `doc-blocks.js`（parse/serialize 无损互逆、逐块渲染、变更块局部重绘）+ WYSIWYG 接线（点击块内联编辑、Ctrl+Enter 保存、Esc 还原、点击空白续写、Ctrl+Shift+M / `?mode=source` 切换源码模式）+ 任务列表 checkbox（`- [ ]` / `- [x]`）。

### 修复（Fixes）
- **fix(mesh)**: 单测适配 channelKey key 环新结构（Phase 2A 回归修复）。
- **fix(memory)**: 会话历史保留附件元数据——`normalizeMessage` 透传 `attachments`。
- **fix(doc)**: 点击空白处可开始输入（新文档 / 文末继续写）。

## [v0.8.4-fix] — 2026-08-06

### 安全
- **fix(pty-policy)**: 删除死代码 `checkInputLine()`——定义后从未被调用，其 JSDoc 却声称普通模式拦截黑名单命令，构成安全假象；真实防线（CLI 启动拦截 / AI agent 拦截 / readonly 模式）不变。
- **fix(env-filter)**: 敏感变量正则补裸 `_KEY` 段匹配 `/(^|_)KEY(_|$)/i`——`DEEPSEEK_KEY` / `MOONSHOT_KEY` 等此前会从 `GET /api/settings/env` 泄露；不误伤 `KEYBOARD_LAYOUT` / `SSLKEYLOGFILE` / `JAVA_KEYSTORE`。新增 4 用例单测。
- **fix(rate-limiter)**: 回环流量从全豁免改为 `max×10` 高阈值（`loopbackMultiplier`，默认 10）——本机失控循环/泄漏也有封顶；正常 UX 不受影响（api 6000/min、chat 3000/min）。
- **fix(finance)**: `esc()` 补单引号转义（4→5 字符），与 `public/escape.js` 口径统一，堵属性上下文逃逸（XSS）隐患。

### 重构
- **refactor(plan)**: `run-plan.js` 2093 行 → **1387 行（-34%）**，阶段 1 拆分 4 个纯函数模块（全部可独立单测，`module.exports` 接口零变化）：
  - `plan-result.js`（失败分类 / 错误行提取 / 验证解析）
  - `plan-store.js`（状态持久化 IO，7 天 TTL 清理）
  - `plan-policy.js`（审批 / 拦截 / 敏感写入护栏 / 命令形态判定——**安全核心可单测**）
  - `plan-shell.js`（shell 能力打分择优 / WSL 路径转换 / Windows 命令重写）
  - 新增 27 个单测用例；修复拆分导致的 WSL 锚定测试回归。
- **chore(tools)**: 祛除 `get_stock_data` 死引用（后端无 `/stocks` 端点，工具必失败）。

### 清理
- **chore(cleanup)**: 删除 `plugin-market.html` 死文件（已被 plugin-plaza.html 取代）。

## [v0.8.4] — 2026-08-06

### 新增
- **feat(workspace)**: **内容工作区完整落地（P0–P5）**——`/workspace` 工作区基座（table/doc/deck 节点注册表 + REST CRUD + 侧边栏入口）；**文档编辑器**（Markdown 左编辑右实时预览）；**Obsidian 三件套**——`[[wikilink]]` 双向链接可点击跳转 + 反向链接面板 + `#标签` 聚合 + 本地关系图（圆形布局 SVG）；**知识库**——BM25 关键词搜索（真实 BM25 score 回填）+ 勾选「语义」走向量召回重排 + 一键重建向量索引；**实时协作（P4）**——WS 中继（`wsync:` 前缀、opt-in 确认弹窗、last-write-wins），断线重连自动重放订阅；**幻灯片（P5）**——结构化编辑器（标题+要点+三种模板）+ 零依赖 OOXML PPTX 导出（0 页自动补 1 页兜底，保证 PowerPoint 可打开）。
- **feat(mesh)**: **图文发送**——🖼️ 按钮选图 / **Ctrl+V 粘贴** / **拖拽**三种入口，图片浏览器端压缩（类型白名单、单张 ≤2MB、最长边 1024px）后以 base64 **内联进加密 payload** 随消息 E2E/频道加密传输（中继者看不到图片）；待发缩略图预览（可移除、单条 ≤4 张）；消息展示缩略图（点击放大）+ 发送时间。
- **ui(empty)**: 内容工作区 / 多维表格 / Mesh 三页空状态加结构化使用说明卡（跟随主题令牌）。

### 修复
- **fix(mesh)**: 浏览器端密钥协商从 X25519 统一改为 **ECDH P-256**（浏览器 WebCrypto 的 ECDH 只支持 P-256/P-384/P-521，`namedCurve:'X25519'` 必抛 `Unrecognized namedCurve`——浏览器端 mesh 此前从未真正跑通过）；身份字段 `x25519`→`dh`，localStorage key 升 v2 强制重生成；Node/浏览器共用同一算法描述符。
- **fix(mesh)**: `/mesh-lib/crypto.js` 路由路径少 `..` 升一级（`__dirname` 是 `routes/`）→ 一直 404，浏览器 `MeshCrypto` undefined。
- **fix(mesh)**: 签名串绑定 `from/fromX/to`（`id|from|fromX|to|channel|iv|ct`），中继者篡改 to/from 均被验签拦截；离线存储转发队列加 500 条上限（丢最旧保最新）；`onHello` 等 `init()` 完成防 null nodeId；welcome 前发送不再 `aesEncrypt(null)` 抛错（提示并还原输入）；解密失败 try/catch 留日志；删除死副本 `public/mesh-lib/crypto.js`。
- **fix(workspace-nodes)**: `POST /register` ref 白名单校验（`docs/<uuid>.md` / `decks/<uuid>.json` / 纯 uuid），堵 `../` 路径穿越（入口抛错 + 读写删纵深防御）。
- **fix(doc)**: wikilink 首次加载全「未找到」（构建 nodeNameMap 后补 `render()`）；保存后刷新名称映射；输入 200ms 防抖；`<pre>/<code>` 内 `[[..]]` 不再误转链接。
- **fix(deck)**: 导出 PPTX 前先 `PUT /content` 落盘（WYSIWYG），未点保存的编辑也进入导出。
- **fix(table-store)**: 并发读写按 tableId 串行化（per-id promise chain），杜绝两个并发请求互相覆盖（LWW 从文件级收拢到记录级）；routes 全部适配 async。
- **fix(tables)**: 实时更新重载不再打断 `select/textarea` 编辑（原只保护 INPUT）；AI 助手 LLM 调用 provider **fallback**（逐家尝试，全败才报错且带具体 provider 名 + 「前往模型服务 →」链接）；表格 deep-link（`/tables?id=<tableId>` 直达）。
- **fix(routes)**: tables / workspace-nodes 路由挂 `requireToken`，与 `/api/workspace`、`/fs`、`/plan` 鉴权策略对齐（未设 `QCLI_ACCESS_TOKEN` 时 no-op，回环默认豁免）。
- **fix(pptx-export)**: 移除未使用变量 `rels`；0 页 deck 导出自动补 1 页。
- **fix(ws)**: 心跳注释与实现对齐（连续 5 次）。

### 安全
- mesh 消息签名覆盖发送者与目标（防改投/冒名）；离线队列有界防刷爆磁盘；workspace register 防路径穿越；新路由统一鉴权。

## [v0.8.3-fix] — 2026-08-06

### 修复
- **fix(agnes-plugin)**: 按分辨率 tier 修正视频最大帧数——Agnes API 实际对 1080p 有额外限制（归一化后 height=1088 时 `max_num_frames=241`，旧硬编码 441 导致 400）。`VIDEO_RESOLUTION_SIZES` 新增 `maxFrames`：480p/720p=441，1080p=241；用 `clampFrames()` 替代 `snapFramesToValid()`，仅做 `[9, maxFrames]` 夹紧，**不再强制 8n+1**；后端若仍要求 8n+1，`createVideoTask` 会自动吸附重试一次。设置面板切换分辨率时实时更新帧数输入框的 `max` 与提示文案。
- **fix(agnes-plugin)**: 友好提示 `video_queue_full`（503）——原提示为 raw API 错误，现显示「视频生成队列已满，请稍后重试」；`createVideoTask` 对 400 响应中含 `max_num_frames` 的场景自动修正到服务端上限并重试一次。
- **fix(agnes-plugin)**: 关键帧多图上传后删除/排序按钮无法点击——`.dropzone.multi` 的透明 `dz-hidden-input` 覆盖了整个区域，现对该区域隐藏；实测 Agnes API 关键帧限制为 **2–3 张**，UI 文案、批量上限与校验同步从 8 张修正为 3 张。

### 新增
- **feat(agnes-plugin)**: 视频创作台支持**关键帧动画（keyframes）**生成模式。视频表单新增「生成模式」分段控件（文生视频 / 图生视频 / 关键帧动画）；关键帧模式下可上传 2–3 张有序图片（带顺序号、上移/下移、删除），调用 Agnes Video V2.0 的 `mode:"keyframes"` + `extra_body.image` 数组，视频在各关键帧之间平滑过渡 / 变形。任务卡片新增模式徽章（文生视频 / 图生视频 / 关键帧×N）；历史持久化剔除关键帧 base64 数组以节省配额。新增独立 `KeyframeUpload` 多图上传组件（复用图片校验逻辑）。注：图生视频沿用既有 `image_url` 字段，本次不做改动。

## [v0.8.3] — 2026-08-05

### Agnes 视频生成上限放开
- **agnes**: 放开视频/故事板单次生成上限——帧数 `max="97"`→`441`（须 8n+1，由 `snapFramesToValid()` 自动吸附并夹紧 [9,441]），补 60fps；分辨率选择器此前是死设置（不发宽高），现按 `VIDEO_RESOLUTION_SIZES` 真正发送 `width/height`（480p/720p/1080p）。30fps 下最大 ≈14.7s。

### 修复
- **fix(server)**: Agnes 创作台插件提交报 `413 PayloadTooLargeError`——`express.json` 默认 1MB 太小，base64 图片/画布/插件状态易超限。改为默认 **50MB** 并通过 `HESI_BODY_LIMIT` 环境变量覆盖；同步放行 `urlencoded` 大表单。
- **fix(agnes-plugin)**: Agnes 插件 `agnes_video_history` 写 localStorage 触发浏览器配额超限 `Setting the value of 'agnes_video_history' exceeded the quota`。新增 `AgnesStorage` 安全存储工具：**不设条数上限、历史全装**；每条记录打时间戳，超过保留期（默认 7 天，设置面板可调 1~365）的旧记录由定时器每天自动清理；持久化时剔除未展示的大字段 `refImage`（base64 参考图）；仅在浏览器物理配额(~5-10MB)真正超限时兜底清空该键防止页面崩溃。保留天数经后端配置接口持久化（`historyRetentionDays`）。
- **fix(agnes-plugin)**: 视频任务**无限排队**——`startPolling(taskId)` 的参数名 `taskId` 与全局 `taskId()` DOM-ID helper 函数重名，闭包内 `taskId(task.id)` 试图把字符串当函数调用，抛异常后状态永远停在 `pending`（显示「排队中」）。将参数重命名为 `id`，统一内部用 `id` 作任务标识、`taskId(task.id)` 仅用于 DOM id 转义。

### LLM Provider（模型广场）
- **feat(llm-provider)**: 接入**阿里云百炼（bailian）**——端点 `dashscope.aliyuncs.com/compatible-mode/v1`，独立 `DASHSCOPE_API_KEY`，与 `qwen` 同网关不同 key；国际站/北京专属版用 `HESI_LLM_BAILIAN_BASE_URL` 覆盖端点（示例 `https://<workspaceId>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`）。
- **fix(llm-provider)**: 修复 **GLM 端点拼接 bug（P1 既存）**——`buildApiUrl` 旧规则对含路径的 baseUrl（如 GLM `.../api/paas/v4`）错误补 `/v1`，拼成 `.../api/paas/v4/v1` 导致 404。改为按 URL 路径判断：已带路径段则原样拼 endpoint，仅裸主机补 `/v1`。回归 11 家逐字节不变。
- **feat(llm-providers.html)**: 所有卡片加「🔑 获取 API Key ↗」（云端）/「📖 官网文档 ↗」（本地）入口，仅允许 `http(s)`，`javascript:` 等协议被拦截防注入。
- **docs**: 百炼卡片 `keyHint` 明确区分「模型服务 Key（新版 sk- 开头，旧版无前缀亦可）」与「阿里云 AccessKey（LTAI 开头，不能调模型）」；提示可走「➕ 添加自定义 Provider」填北京专属版域名。GitHub Models 已于 2026-07-30 全面退役，未接入（平替见 `.env.example`）。

### 样式
- **style(standalone-nav)**: 补齐 `.standalone-nav`/`.sn-link`/`.sn-sep`/`.sn-current` 样式，统一 `llm-providers.html`/`skills.html` 顶部面包屑（`sa-nav` 体系一致：accent 链接、无下划线、分隔符 muted、当前页加粗主色）。

## [v0.8.2-fix] — 2026-08-05

### 工作区文件索引（AI 换目录后认识新文件）
- **新增 `lib/workspace-index.js`**：换工作区后 AI 能「认识」新目录下的文件。BM25 检索复用 `lib/memory/index-store`（零依赖、本地离线），扫描文本类文件建索引、落盘 `data/workspace-index.json`（不入库）。
- **触发**：`POST /api/workspace` 成功后**异步 fire-and-forget** 重建索引（best-effort，不阻塞、失败仅 warn）；另加 `POST /api/workspace/index/rebuild` 手动重建、`GET /api/workspace/index` 查状态（启用/工作区/文件数/stale）。
- **复查补漏（同轮）**：① **启动预热**——`server.js` 启动任务里 `rebuildAsync()` 按当前持久化工作区建索引，避免「开了开关但首次对话 AI 拿不到文件」直到改一次工作区才触发；② **自愈**——`queryWorkspaceFiles` 发现索引缺失/过期（stale）时自动 `rebuildAsync()`，下次请求即生效，不再静默返空；③ **索引缓存**——`loadIndex` 按文件 mtime 缓存，避免每轮对话同步重解析数 MB 的 tf 映射 JSON。
- **AI 注入**：chat 路由按当前用户输入 BM25 检索 top-3 工作区文件，拼 `<workspace-files>` 参考块注入（复用 skills 注入链路，non-fatal）。
- **默认关闭、零硬编码**：总开关 `HESI_WORKSPACE_INDEX=1` 才启用；上限/忽略列表全从 env 读（`HESI_WORKSPACE_INDEX_MAX_FILES` 默认 2000 / `HESI_WORKSPACE_INDEX_MAX_BYTES` 默认 512KB / `HESI_WORKSPACE_INDEX_IGNORE` 逗号分隔），忽略 `node_modules/.git/.workbuddy/data`。CLI（终端 cwd）维持现状不改。

### 攒留修复（4 项）
- **fix(slash)**：父命令选中不再被清空——`/skill /cli /role` 正确进入二级菜单（此前表现像「取消」）；技能选中改为「标记留在输入框」`[技能：名称]`，先选技能再补内容一起发送，不再直接消失。
- **chore(security)**：AI 执行策略改回 **blocklist 模式** + 补 `code-exec` 拦截（node -e / python -c / bash -c 等）——此前 AI 误配 allowlist 仅 officecli 导致锁死；`.cli-q-policy.json` 验证 14/14。
- **fix(workspace)**：全局工作区**持久化**——重启不再回默认（落盘 `data/workspace.json`，启动读盘恢复）；修复工作区选择器显示 stale localStorage 旧值的问题（服务端 `data/workspace.json` 为唯一事实源，localStorage 仅作提示）。

## [v0.8.2] — 2026-08-05

### 附件读取修复（本地 LLM 路径）
- **AI 助手读不到附件（致命）**：`if(!apiKey)` 无 key 分支（本地 LLM / LM Studio）在附件注入 `injectAttachments` 之前提前 return，附件从不进入模型视野。修复：注入调用上移至 `if(!apiKey)` 之前，有 key / 无 key 两条路径都覆盖；`/api/chat/tools` 路由补齐注入（此前从未调用）。对照实验实锤：无 key 模型报 "no attachment data" → 修复后准确读出文件内容。

### 技能库管理
- **技能库独立页面**（左栏「🛠 技能库」）：1159+ 技能列表 / 搜索 / 分类过滤 / 统计，支持**激活、停用、删除、重新扫描**；停用后不再注入 AI，删除经 `overrides.json` 持久化（reingest 不复活）。
- **原生技能独立入口**（左栏「🪄 原生技能」）：页面「原生 / 全部」双 tab，直达 `skills/builtin` 内置技能。
- **builtin 目录形态 skill**：递归识别 `<dir>/SKILL.md`（WorkBuddy 约定），references/scripts 附件不单独成 skill；修复 reingest 冲掉自定义 skill 的旧坑。
- 头部说明消除误解：启用 ≠ 全量注入，AI 每次仅按问题检索 top-2 注入摘要。

### Slash 命令菜单（opencode 风格）
- 聊天输入框 `/` 前缀触发命令菜单（浏览器环境 Ctrl+K 被劫持，`/` 是唯一零快捷键命令入口）：一级（工具入口 / 技能 / CLI / 角色预设 / 系统动作）+ 二级子项过滤；↑↓ / Enter / Tab / Esc / 鼠标点击；滚动跟随；无候选不弹防误触。
- `/skill` 选中 → 完整 skill 指令作为消息前缀注入发送（绕过 BM25 自动检索，用户精确指定）；`/cli` 启动终端；`/role` 应用角色预设。

### 依赖安全
- `npm audit fix`：hono 4.12.27→4.13.0、fast-uri 3.1.4→3.1.5、ip-address 10.2.0→10.4.0（7-31 ~ 8-03 新披露，非新引入），现 0 漏洞。

## [v0.7.6] — 2026-08-03

### Qwen 推理强度双拓扑修复
- **伪档位失效修复（致命）**：`local-thinking`（Qwen3）分支原发的 `reasoning_effort` 对 Qwen 系列非法、被后端忽略，导致「深度」档伪生效、本地连思考都开不起来。改为真正生效的参数：云端顶层 `enable_thinking` + `thinking_budget`，本地 `chat_template_kwargs` 包裹。
- **thinking_budget 边界**：受 `max_tokens-1024` 夹断；本地默认 8192 / 云端默认 16000；env `HESI_QWEN_THINKING_BUDGET_DEEP` 可覆盖。
- **IPv6 回环边界**：`isLocalBaseUrl` 归一化去掉方括号，`http://[::1]:1234` 正确识别为本地拓扑（不再误判云端、避免本地 llama.cpp/vLLM/LM Studio 不认顶层参数而 400）。

### Agnes 设置持久化修复
- **B（致命）清除数据误删主应用设置**：`localStorage.clear()` 改为仅删 `agnes_*` 前缀 key，不再误清主应用 `qcli-theme`、侧栏、隐藏 tab 等。
- **C（致命）写盘失败静默假成功**：`handlers/config.js` 写盘异常不再被吞、POST 失败回 500；前端保存失败弹「设置保存失败」toast。
- **A（体验）未保存刷新无提示**：新增脏标记 + `beforeunload`，改了没点保存就刷新会弹「离开此页？」确认。

### Agnes 工作台丝滑
- 彻底去除 `.sidebar` 及全部浮层的 `backdrop-filter` 重绘源（之前降 20→10px + 交互守卫在独立窗口拖拽下失效）；hover 抽屉交互（默认 72px 图标栏、移入平滑展开 224px 显示文字）；拖动不选中文字；清理失效的 `is-interacting` 守卫与注入脚本。

### Agnes 入口收敛
- **Agnes 创作默认隐藏右侧栏 Tab**（`defaultHidden` 经 Tab 管理开关可手动恢复），**工具箱新增「🎬 Agnes 创作台」独立页面卡片**——从工具箱点开即全屏独立窗口，从源头规避窄列内 hover 抽屉冲突。

## [v0.7.5] — 2026-08-03

### 全站主题跟随 + 持久化修复
- **主题持久化修复（致命）**：`uiStore.getSavedTheme()` 保留完整主题 id（xuan/quiet/xuanye/cyber），不再回落成仅 light/dark；修复「设置主题后刷新即恢复默认」且独立页面读不到自定义配色的问题。
- **独立页面 / 插件页跟随 6 主题**：新增 `public/lib/standalone-theme.js` 注入器（跨标签页实时跟随）；文档画廊 / 预算管理 / 图表模板 / 插件广场 / workbuddy 广场 / tools 及 admin / blackboard / onboarding-guide / plugin-market 均随主题整套换肤。
- **Agnes 工作台跟随 + 拖拽卡顿修复**：`style.css` 显式映射 6 套主题；`backdrop-filter` 由 20px 降至 10px 并加交互守卫，消除拖拽 / 缩放迟滞。
- **多 Agent 黑板排版协调**：三处硬编码色改为主题令牌。
- **CLI 关闭红字收敛**（前序）：`ws-router.js` 不再泄漏退出红字到其它 CLI 标签页。

## [v0.5.1] — 2026-07-28

### 语音输出 / 工具调用稳定性修复（实测问题修复）
- **TTS 只读最后一句（致命）**：Web Speech `onstart` 异步回调里才置 `_state.speaking`，导致流式多句几乎同时判定「空闲」→ `synth.cancel()` 把前句全部掐断，只剩末句出声。改为 **`synth.speak()` 同步置忙** + 新增 `isTtsBusy()` 队列守卫，逐句串行合成。
- **Emoji 字面读音（体验）**：TTS 文本统一经 `stripEmoji()` 过滤（覆盖 `\u{1F000}–\u{1FAFF}` 等 7 段 emoji 区间），**无条件关闭** emoji 朗读（按用户要求不做开关），保留箭头 `→`、项目符号 `•`、中英文标点。
- **工具名现身（体验）**：AI 调用工具时的状态文案由裸工具名改为中文「使用「读取工具」「编辑工具」…」，新增 `routes/chat/tool-labels.js` 映射 31 个内置工具 + MCP/未知回退「工具」。`stream-openai.js`/`stream-anthropic.js` 均已接入。
- **幽灵中断（致命）**：本地模型（如 gamma4/qwen3）常「同工具不同参数」循环，旧守卫只去重精确签名 / 8 轮窗口，最终撞 50 轮硬上限静默中断。新增 `TOOL_LOOP_GUARD`（默认 15，env `HESI_LLM_TOOL_LOOP_GUARD`，0=关）连续重复守卫，超阈优雅停止并提示「疑似循环，已停止」。

### 验证
- `npm test` **全绿（300 用例）**
- `npm run lint` **0 error**
- `npm run build:main` ✅ **969.1kb**；`npm run build:lazy` ✅ **263.1kb**
- 提交范围：voice-output.js / stream-openai.js / stream-anthropic.js / tool-labels.js（新）+ bundle.js（重建）

---

## [v0.5.0] — 2026-07-28

### 验证优先模式（Verify-First，Phase 0）
- 聊天面板新增 🔍 核查开关，开启后本次对话向系统提示词追加「核查模式已开启」段，强制 AI 先调用 read_file / grep / web_fetch / exec_terminal 取证再下结论，要求引用具体文件路径:行号。
- 状态走 `verifyMode` 字段贯穿到后端 `routes/chat/index.js`，前端开关与请求体一致；关闭时零注入、零行为变化。

### 语音方案 v1（输入泛化 + 输出 TTS）
- **输入泛化**：麦克风可路由到**聊天输入框**或**终端**双目标；识别成文字后弹**确认条**（可编辑、重录、取消、切换目标），默认 `autoSend` 关 → 确认再发送；识别语言默认 `zh-CN` 保证高识别率。
- **输出 TTS**（重点优化 AI 文字快速读出）：
  - AI 回复**边生成边读**（`_ttsStreamOnToken` 按句末标点 `。！？!?\n` 增量合成）。
  - 引擎可切 **Web Speech / Edge TTS / auto**；Edge TTS 走 `edge-tts-universal`（纯 Node，零原生依赖）。
  - **Edge 流式串行队列**（promise 链）避免多句音频重叠；**`splitForSpeech` 长文本切分**降低 Web Speech 单 utterance 失败概率。
  - 后端新增 `lib/tts/edge-tts.js` + `routes/tts.js`（`POST /api/tts/synthesize` / `GET /api/tts/voices`）；挂载到 `/api/tts`（与前端一致）。
- **独立设置面板**：标题栏新增 🎛️ 入口；含「自动发送」「识别语言」「默认发送目标」三项；默认目标支持 `auto|chat|terminal`，持久化、可 pin。
- **降级链**：Edge TTS → Web Speech → 纯文本；单段失败不影响后续。

### 圆桌交互增强（P2.5 落座接管）🟢
- 圆桌讨论中，用户可**接管**任意 Agent 席位：点击席位「接管」→ 填写「以该 Agent 身份发言」文本 → 讨论开始时该席位的发言由人工提交文本代替自动生成（仅首次注入，后续轮保持接管态）。
- 内核 `routes/chat/discuss.js` 跳过被接管席位的 `runCliTurn`，改为注入人工文本并写入讨论转录；点「归还」恢复自动协作，不影响其他席位。
- 前端 `roundtable-view.js` 席位新增接管/归还控件与状态管理，`chat-api.js` / `routes/chat/index.js` 透传 `takenOver`（cliId→文本）。纯前端状态 + 内核跳过逻辑，零新依赖。

### 记忆时间轴（P2.1）🟢
- 新增后端只读端点 `GET /api/memory/sessions/:id/timeline`：聚合 session 消息时间戳 + 压缩检查点 + 收益记录（turnMetrics），按时间排序返回。
- 记忆抽屉（🧠）新增「🕒 时间轴」Tab，纵向时间轴区分**消息（🙋用户 / 🤖助手）/ 压缩检查点（🧊）/ 收益累计（💡）**节点，点击展开当轮预览。
- 纯函数组件 `public/components/memory-timeline.js`（`computeTimeline` + `renderMemoryTimeline`，零 DOM 副作用、可单测），入 main bundle。

### Bug 修复（语音 + verify 累计）
- **致命**：Edge TTS 路由 mount 路径修复（`/api` → `/api/tts`），与前端请求对齐；`toEdgeRate` 无效输入 fallback 从 `'+0.00%'` 改为 `'+0%'` + clamp 到 `[-90%, +100%]` 区间（避免 UI 最大 3× 时 502 回落）。
- **中度**：语音确认条发送后清空（避免 continuous 模式重复发送）；`onerror no-speech` 加 `voice.active` 守卫（避免主动停止后被重启）；TTS 设置面板引擎/音色/测试按钮互斥与刷新逻辑。
- **体验**：CSS 变量替换暗色硬编码 fallback（亮色主题可读）；CSS 死样式清理（43 行）；i18n 字段补全（`voice.inputSettings` / `voice.defaultTargetLabel` / `voice.effectiveTarget`）。

### 验证
- `npm test` **全绿**（300 用例）；`npm run lint` **0 error**（历史遗留警告未引入新增）。
- `npm run build:main` ✅ **968.8kb**；`npm run build:lazy` ✅ **263.1kb**。
- **Edge TTS 端到端冒烟**：`/api/tts/synthesize` 返回 `200 audio/mpeg`（rate=undefined/1.0/3×→clamped/0.5× 全测），`/api/tts/voices` 返回 322 音色（14 中文）。

### 升级提示
- 用户升级后首次启用 Edge TTS 会**首次联网**获取微软音色列表；离线环境自动降级 Web Speech Synthesis。
- 「默认发送目标」设置沿用 `qcli-voice-input-defaultTarget` localStorage key；老用户读不到值时回落到 `auto`（按焦点/终端自动判断）。

---

## [v0.4.2] — 2026-07-28

### 聊天体验增强
- **分类 Chips（任务模式）**：聊天面板消息区下方新增 6 个分类 Chip（日常开发 / 网站开发 / Agent 应用 / Skill 开发 / CI/CD / 文档）。点击高亮、再点取消、刷新保留（localStorage）；选中后向后端注入 `[当前模式：xxx]` 系统提示段（未选时零注入），并使同类 Skill 检索加权优先。
- **粘贴 / 拖拽上传附件**：输入框支持 Ctrl+V 粘贴图片或文件、以及把文件拖入输入框直接成为附件，复用既有 `_handleFiles` 上传链路，后端零改动。纯文本粘贴不拦截。

### 多轮回滚（rollback 增强）
- **Phase 1 — 任意轮次回滚**：检查点由单槽升级为栈模型（`<id>.ckpt.<seq>.json`，保留最近 30 轮）；聊天面板 ⏪ 旁新增 🕘 历史按钮，浮层选择任意轮次回滚；回滚后节省图标自动联动跳回该轮基线。
- **Phase 2 — 文件写类副作用还原**：`write_file` 工具写文件前自动快照原内容并挂到对应轮次检查点；回滚到某轮时按「每文件取 ≥目标轮的最早快照」规则还原（新建文件删除、已存在文件写回原内容，>256KB 标记跳过）。回滚前弹出确认框列出将还原/删除的文件。
- 边界：CLI 命令 / 浏览器 / 外部 API / 插件安装等物理不可逆副作用不还原；无 redo；单会话内。

## [v0.2.8] — 2026-07-25

可用性提升（响应《Hesi 可用性缺口分析》实证复核，仅落地已验证的真实短板）：

### 文档与新手体验
- **README 拆层**：顶部新增「🚀 30 秒快速体验」速览（零安装便携包 / 源码运行 / 让 AI 干活 三入口），并链接新手指引与贡献者指南，新用户无需再翻长文档。
- **新增 `docs/getting-started.md`**：面向新手的完整上手指南（4 步首次体验、Key 配置、圆桌玩法、工作空间设置、快捷键）。
- **新增 `CONTRIBUTING.md`**：贡献者指南，重点标注仓库特有地雷——前端 bundle 双轨（`build:main` vs `build:lazy` 千万别选错）、eslint 前端 globals 配置、husky 钩子、gh-pages worktree 发布流程、禁止 `git add -A`。

### 全局工作空间选择器（新功能）
- 终端标签栏 + 聊天工具栏各新增醒目「📂 选择工作空间 ▾」按钮，点击打开**服务端目录浏览**弹窗（浏览器原生选择器无法暴露绝对路径，故由后端列目录）。
- 选定后同时驱动：① 新开终端的默认 cwd ② AI 工具 `exec`/文件操作的默认目录，消除"终端在 A 目录、AI 在 B 目录"的割裂。
- 选择持久化到 localStorage，重启后自动回写服务端；确认时可顺带把当前终端 `cd` 过去。
- 新增后端：`lib/workspace.js`（全局工作目录状态）、`routes/workspace.js`（`GET/POST /api/workspace`）、`routes/fs.js`（`GET /api/fs/dirs` 目录浏览），均受 `requireToken` 保护（loopback 默认豁免）。

---

## [v0.2.7] — 2026-07-25

工程健康度修复（响应第三方实地评测 HESI-EVALUATION 复核）：
- **Lint 归零**：`eslint.config.js` 为 `plugins/agnes-ai/web/**/*.js` 补充浏览器全局变量（`document`/`window`/`navigator` 等），消除 201 个 `no-undef` 误报。`npm run lint` 由 201 errors → 0 errors，CI lint 步骤转绿。
- **修复潜在运行时崩溃**：删除 `plugins/agnes-ai/web/js/app.js` 中 `totalAdjusted++` 死代码（变量从未声明、从未被读取，在 class 严格模式下执行该路径会抛 `ReferenceError`）。

---

## [v0.2.6] — 2026-07-25

新手指引气泡定位精修（基于自动化截图诊断）：
- 等聊天抽屉滑入动画结束再定位气泡，修复 ⭐AI讨论 步气泡悬空 ~200px
- 移除每步气泡的全屏黑色遮罩暗化（`.og-overlay` 不再 `rgba(0,0,0,0.55)`），主界面不再变暗
- 删除 `hideWelcomeOverlay()` 误判（chat-drawer z-index:6 天然在 welcome-overlay:5 之上），欢迎页始终可见、背景不再消失
- AI讨论气泡位置微调（最终 offset.y=-90，累计上移 90px）

主题：
- 默认主题改为**亮色**（首次访问/清缓存后自动亮色，预设 active 指向「亮色默认」）

---

## [v0.2.5] — 2026-07-25

侧栏新手引导（onboarding）全套上线 + 欢迎页/气泡像素级打磨 + 整体代码审查修复 + 主题切换重新开放 + Logo 光晕清理。

### Added
- **侧栏新手引导 v1→v4** — 气泡 A/B 混合（目标不可见时自动开对应面板、可见时静默跳过）；四方位智能定位 + 箭头指向 + 像素级偏移微调；⭐AI 讨论步骤金色高亮着重标记（`highlightTarget` 精确圈选开关）。
- **新手教程页（独立标签页）** — 双语（中/EN）产品介绍风格 7 页幻灯片：Start Page → Hesi 是什么 → 为什么选 → 核心功能 → 三步上手 → ⭐AI 讨论 → 📎多模态；原生 `speechSynthesis` TTS 朗读旁白 + 语言切换 + 自动播放进度条；虚化主界面截图作背景。

### Changed
- **欢迎页布局美化** — 压缩密度使 Slide 0/1 不滚动；修复欢迎层横向溢出（`-16px` 负边距）。
- **主题切换功能重新开放** — 移除 🌙暗/亮与 🎨背景定制按钮的 `display:none`（图标换新设计后暗色下不再失真）；亮色/半透/纸质等预设可用。
- **Logo 光晕清理** — 源图自带外发光+投影是 alpha=255 实色浅蓝白渐变环（非半透明），大图露白边毛刺；改用 BFS 泛洪填充 + 双阈值（`lum>140 AND r>100`）从四边吃掉光晕、保留图标青色渐变本体（清除 182,293 像素）。

### Fixed
- **确凿 Bug（整体检查）** — `index.html` 的 `#discuss-switch` 漏 id 致 ⭐AI 讨论高亮框静默失效；`welcome.css` 孤立多余 `}`；`state.js` 分类筛选记忆恢复后高亮 chip 与状态不同步。
- **中危项（整体检查）** — ① onboarding 进 chat 步时临时隐藏 `#welcome-overlay` 防遮挡气泡目标；② 全局 Enter 监听加焦点判断防误推进；③ 教程页切语言时页码提示与「下一步」文案即时跟随；④ `/api/tools` 补 `requireToken` 与其他 `/api` 路由对齐（`requireToken` 未设 token 时为空操作、回环默认放行，本地使用无影响）。

## [v0.2.4] — 2026-07-25

侧栏/右面板布局精细化 + 对话框多媒体输入 + 全新品牌 Logo。

### Added
- **对话框多模态输入** — 用户可在聊天框发送图片 / 视频 / 文本·代码文件，后端 `injectAttachments` 同机转码为 base64 喂给模型（Claude 真看视频、OpenAI 降级提示），持久化只存短 URL 不爆上下文。
- **全新品牌 Logo** — 换用「圆角方块 + 蓝青渐变 + 脑形 H」图标，统一托盘 / 应用内 / 欢迎页；托盘图标最大化至 88% 填充，与系统图标尺寸一致。
- **左栏工具去重** — 13 个工具按钮收敛为 3 个独立页面入口，其余统一以右面板 Tab 为唯一入口，消除全局重复。
- **Workflows 迁移到右面板** — 从左栏网格改为右面板独立 Tab 的卡片行样式；并修复双图标重复渲染、网格化 + 悬停 tooltip。

### Changed
- **右面板收窄** 480→300px，并在全标签页做 UI 美化（dashboard 去重+折叠、抽共享 `.rp-card` 基类、插件 2 列、图表/长表默认折叠）。
- **Tab 顺序重排** + 默认强制仪表盘；修复 `category` 漏改与异步注册不重排导致的顽固乱序；修复 Tab 点击偶尔空白（switchTab 守卫与重排时序矛盾）。
- **无障碍** — 11 个搜索框补 `aria-label`；Logo 图片补 `alt`；文件上传 input 补 `aria-label`。

### Fixed
- **工作流面板 ID 选择器覆盖** — `#rp-workflows` specificity 压过 `.rp-panel` 导致所有 tab 内容被推到底部，改为统一由 `.rp-panel.active` 控制显隐。

## [v0.2.3] — 2026-07-24

AI 多媒体生成能力 + 聊天框链接可点击。

### Added
- **AI 多媒体生成引导提示词** — 主聊天系统提示词新增「多媒体生成」段，引导 AI 主动、且高质量地调用 `generate_image` / `generate_video`（Agnes 插件），并把中文意图改写为细节化英文 prompt + 负面提示词。
- **聊天框链接可点击** — `renderMarkdown` 新增白名单链接化（`http(s)://`、`file://`、`/uploads/`），代码块/行内代码内的 URL 不会被误链；输入已转义且不接受 `javascript:` 等协议 ⇒ XSS 安全。

### Fixed
- **视频生成不可用（真 bug）** — `routes/ai-tools/builtin/index.js` 此前漏注册 `videoGen`，`generate_video` 从未进入工具表，主聊天 AI 只能生图不能生视频；现已补注册。
- **视频生成进度回调硬报错** — `video-gen.js` 的 `progressFn` 实为字符串（registry 第三参透传的是 requestId），每次调用必抛 TypeError 被 catch → 返回"生成失败"；统一改为 `emitProgress` 走 `broadcastFn`。
- **图片/视频返回 token 精简** — `image-gen.js` 最终返回从 verbose 表格（~250 token）改为简洁一行（~60 token），降低回灌 LLM 上下文占用。
- **首次对话必现 "messages array is required"** — 首条消息 push 进 `this.messages` 后，发送用的 `msgs` 却在 `isConfigured()` 异步回调里才读取；首次运行 `MemorySession.init()` 拉回的历史会整体覆盖 `this.messages`，竞态窗口内刚 push 的消息被抹空 → 发出空 `messages` → 后端 400。改为 push 后立即同步拍快照 `requestMsgs`，发送用快照，消除竞态。

---

## [v0.2.2] — 2026-07-24

Maintenance drop: dependency hygiene + persisted LLM key. No breaking changes; chat API and CLI behavior preserved.

### Fixed
- **Dependency security upgrade** — `npm audit fix` (non-force) upgraded 42 compatible packages, eliminating `fast-uri` (high, authority-host confusion) and `body-parser` (moderate, DoS via invalid `limit`). The remaining `@hono/node-server` moderate is an unused transitive dep of `@modelcontextprotocol/sdk` (Hesi uses Express, loopback-only) — a supply-chain false positive with zero real impact.

### Changed
- **Persisted LLM API key** — `chat-api.js` now stores the key in `localStorage` instead of `sessionStorage`, so it survives browser restarts. Local single-machine scope; the key stays in the browser's Web Storage and never enters Hesi `data/` or git.

### Docs
- **README (zh/en)** — added an "On `npm audit` Warnings" note under Secure Deployment so downloaders know the `@hono` moderate is a benign false positive.

---

## [v0.2.1] — 2026-07-24

Maintenance drop focused on **discussion-mode stability, the "deep thinking" panel UX, and SSE / context robustness**. No breaking changes; chat API and CLI behavior are preserved.

### Fixed
- **Discussion mode (圆桌) root-cause fix** — `routes/chat/discuss.js` now reuses the main chat's streaming parser (`streamOpenAICore` / `streamAnthropicCore`) as a single source, eliminating the bespoke parser that caused "AI assistant says nothing" + "empty summary" + "token 0/0". Discuss module shrinks 419 → 325 lines.
- **SSE event batching** — `server.js` `compression()` now skips `text/event-stream`, so tool-call events stream in real time instead of dumping at the end (the "all-at-once pop" bug).
- **Truncation mis-detection on local models** — parser now treats `data: [DONE]` / `message_stop` as the authoritative completion signal (not the optional `finish_reason`); fixes false "truncated → resume loop" on qwen3.6 / LM Studio which omit `finish_reason`.
- **Context snowball → 429** — new `capToolRounds()` caps old tool rounds (keep recent 6 + compress earlier), with a corrected Chinese token estimate (`len/1.6`); stops the geometric context growth that blew free-tier token/min limits.
- **Export chat** — filename is now `hesi-chat-YYYYMMDD.md` with `text/plain` MIME so it is selectable / openable on Windows.
- **Thinking panel lifecycle** — "still shows 🤔 after done" + "onToken wiped the tool list" fixed; panel persists through the whole agentic phase and flips to ✅ on `onDone`.

### Added
- **WorkBuddy-style "deep thinking" panel** — live per-tool cards (running → done with duration), collapsible header, semantic icons, and tool-result preview (`<pre>` via `textContent`, XSS-safe).
- **Tool result preview** in SSE `tool_call_end` (server-truncated; the model-context copy is untouched).
- **Lightweight self-check** — detects "全面自检 / 自检" intent and caps to 6 tool rounds, cutting ~20+ LLM calls to ~7.

### Changed
- `max_tokens` raised 16384 → 32768 across 7 sites (handles long local-model summaries without truncation).
- SSE idle timeout raised 60s → 120s (`HESI_LLM_STREAM_IDLE_MS`, configurable).
- README version badge → 0.2.1.

### Verification
- `node --check` on touched server modules (server.js, stream-openai.js, stream-anthropic.js, discuss.js, utils.js, index.js): 0 errors.
- `npm run build`: succeeded (bundle.js ~896kb, lazy-bundle.js ~237kb).
- Runtime: local server returns HTTP 200; qwen3.6-35b self-check no longer mis-triggers truncation.
- Privacy: `data/` and `.workbuddy/` remain untracked (gitignored); no secrets in this drop.

---

## [v0.2.0] — 2026-07-23

Two headline features land on top of v0.1.0-optimized: the **cross-session long-term
memory subsystem** and the **Agnes AI plugin**.

### Added
- **Cross-session long-term memory subsystem** (`lib/memory/*`, `routes/memory/*`, `public/memory/*`)
  - Server-side per-session persistence in `data/memory/` — survives refresh / restart, no longer depends on browser `localStorage`
  - Auto summary compaction (`<session_summary>`) replacing naive truncation; degrades to raw history when the LLM is unavailable
  - BM25 recall injecting a `<memory>` block into the AI context (zero-dependency, local, offline)
  - Layer-A auto profile + facts (`profile.md` / `facts.json`), viewable and forgettable in the 🧠 memory drawer
  - Frontend: left-panel session list (new / resume / search / rename / delete), session recovery on refresh, soft-delete **trash / recycle bin**
  - Legacy `localStorage['qcli-chat-history']` auto-migrated into the first session; `scripts/memory-migrate.js` for offline import
  - Master kill-switch `HESI_MEMORY_ENABLED=0` — whole subsystem off, chat falls back to `localStorage`, zero behavior change
  - 25-case memory test suite (`test/memory-*.test.js`)
- **Agnes AI plugin** (`plugins/agnes-ai/`) — an in-panel workbench (chat / image / video / storyboard) wired through a Hesi backend proxy
  - API key stored **server-side** (`data/plugin-data/agnes-ai/config.json`), never exposed to the browser
  - CORS solved by the Node proxy; streaming (SSE) piped through transparently
  - **Zero new dependencies** — reuses Hesi's existing Node + express; no Python, no extra npm packages
  - Skills square shipped as an external link (skills.sh) in v0.2.0

### Changed
- `npm run check:server` now also syntax-checks `lib/memory/*` and `routes/memory/*`
- `package.json` `files` already includes `plugins/` — the plugin ships with the package

### Verification
- `npm test`: 92 pass / 0 fail (incl. 25 memory cases)
- `npm run check:server`: 0 errors
- Agnes plugin verified live: `/api/plugins` lists `agnes-ai`; proxy returns 400 until a key is configured; config + static assets served correctly

---

## [v0.1.0-optimized] — 2026-07-21

Optimization plan (Phase 0–4) landing: engineering health, local security, and
frontend governance — done without bloating monolithic files or introducing regressions.

### Added
- **Engineering health**
  - GitHub Actions CI (`build` + `node --test` + `plans/` regression) — `.github/workflows/ci.yml`
  - ESLint flat config (`eslint.config.js`), `no-undef` = error
  - husky pre-commit scaffold + `lint-staged` config
  - 9 unit tests: `access-auth`, `asset-hash`, `cli-headless`, `digital-employee-worker`, `escape`, `orchestrator-concurrency`, `rate-limiter`, `ring-buffer`, `terminal-clean`
  - `lib/asset-hash.js` — content hash for `bundle.js` / `lazy-bundle.js` (`?v=` cache-busting)
- **Feature gaps**
  - Digital-employee round-table now really executes — `ws/digital-employee-worker.js` (reuses `agentPool`, runs real tasks)
  - Headless completion — `lib/cli-headless.js` ships 4 verified descriptors (`opencode` / `claude` / `codex` / `aider`), all **stdin-injected, never concatenated into argv**; Windows `shell:true` re-tokenization covered by `test/cli-headless.test.js`
  - `ws/orchestrator.js` supports single-ws concurrent workflows (TUI preserved)
  - Tray / USB packaging scripts (`scripts/build-tray-exe.bat`, `scripts/package-usb.bat`)
- **Local security**
  - `localOriginGuard` in `server.js` — rejects non-loopback Origin state-changing requests (drive-by / CSRF defense for a `127.0.0.1` local tool)
  - `requireToken` hardened on `/api/tools/exec` and upload routes
- **Frontend governance**
  - Consolidated 17 duplicate `escapeHtml` definitions onto `public/escape.js` (single source of truth, attribute-safe, 5-char map)
  - AI API key moved out of `localStorage` → `sessionStorage` (`lib/storage.js` `makeSafeStore` factory; no code path re-persists the secret)
  - XSS scheme allowlist `safeImageUrl()` + field escaping in `multi-media.js` / `digital-employees.js`
- **Docs**
  - README / README_en / SECURE_DEPLOY / AGENTS / CLAUDE aligned to the local-run positioning; README_en synced with the headless + architecture-tree updates

### Changed
- Architecture tree in README reflects `digital-employee.js`, `digital-employee-worker.js`, `asset-hash.js`, and the concurrent orchestrator

### Deferred (P2)
- `window.QCLI` global-singleton convergence (~85 files reference it, ~40 assign it directly) — deferred as P2 due to init-order coupling risk. Planned incrementally: introduce a DI container, replace in batches, run the full test suite after each batch.

### Verification
- `npm test`: 66 pass / 0 fail
- `npm run lint`: 0 errors (pre-existing warnings are non-blocking)
- `npm run plans`: 2/2 pass
- `npm run build`: succeeded (bundle.js 875.5kb, lazy-bundle.js 237.3kb)

---

## Previous releases

- **完整历史归档**：[`CHANGELOG-ARCHIVE.md`](./CHANGELOG-ARCHIVE.md) — `v0.1.0-optimized` → `v0.10.0` 全部 96 个版本的逐条发布说明（含本文件未展开的历史补丁版）。
- 本文件按版本倒序记录 v0.10.x 及之后版本与精选里程碑。
- 旧发布通道中的历史说明已并入上述归档；本仓库不携带旧 tag 历史，[GitHub Releases](https://github.com/qiuqiukof-oss/Hesi/releases) 仅用于后续新版本。
