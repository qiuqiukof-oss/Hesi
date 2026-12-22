# Hesi 历史更新记录（完整归档）

> 本文件汇总旧发布通道中全部 **96 个版本**（`v0.1.0-optimized` → `v0.10.0`，2026-07-21 → 2026-12-16）的发布说明，
> 作为 [`CHANGELOG.md`](./CHANGELOG.md) 的完整历史补充：`CHANGELOG.md` 保留当前版本与精选里程碑，
> 本文件按版本倒序逐条保留当时的完整更新记录，方便回溯任意版本改了什么。
>
> **Historical release notes archive** — complete notes for all 96 tagged releases from `v0.1.0-optimized`
> through `v0.10.0`. See [`CHANGELOG.md`](./CHANGELOG.md) for v0.10.1 and later.

## 公开化整理说明

- **历史事实保留**：版本号、日期、变更内容与验证说明均按当时发布记录保留；少量内部称呼、旧仓库名、测试临时口令和机器路径已替换为通用表述。
- **不随开源仓库分发的内容**：历史记录中提到的 `vendor/`（第三方连接器与专家库）、`node/` 与 `node-linux/`（便携 Node）、
  `tray/traybin/`（托盘原生二进制）、`hesi-certs/` 证书与 `mkcert.exe`、`skills/builtin/personal-homepage/` 等，
  均不包含在本开源仓库中；需要时请按 [`vendor/README.md`](./vendor/README.md) 与 `hesi-certs/README.md` 自行准备。
- **许可证变化**：v0.9.9 至 v0.10.0 期间曾使用 Elastic License 2.0；自 v0.10.1 起，本仓库全部代码统一以 [MIT](./LICENSE) 授权。
- **旧链接**：指向旧仓库的 compare 链接已改写为纯文本版本范围；新仓库不携带旧 tag 历史。

---

## 版本索引

| 版本 | 发布日期 | 主题 |
| --- | --- | --- |
| [v0.10.0](#tag-v0.10.0) | 2026-12-16 | 云端指挥官闭环 + CDP profile 持久化 |
| [v0.9.12](#tag-v0.9.12) | 2026-08-28 | 玻璃拟态视觉风格 + 主题编辑器 |
| [v0.9.11](#tag-v0.9.11) | 2026-08-27 | Hesigit 结构化日志与任务回放 |
| [v0.9.10-fix](#tag-v0.9.10-fix) | 2026-08-25 | 防御性修复「邀请 AI 协作」 |
| [v0.9.10](#tag-v0.9.10) | 2026-08-25 | DSH 完整集成 + 共享终端协作 |
| [v0.9.9-fix8](#tag-v0.9.9-fix8) | 2026-08-25 | 共享终端 AI 协作 + /cli 接管 |
| [v0.9.9-fix7](#tag-v0.9.9-fix7) | 2026-08-24 | 减法冲刺 / debt sprint |
| [v0.9.9-fix6](#tag-v0.9.9-fix6) | 2026-08-23 | web-grounding 默认搜索 + Local open 档放宽 + 模型选择器可编辑 |
| [v0.9.9-fix5](#tag-v0.9.9-fix5) | 2026-08-21 | web-grounding 插件全面优化 |
| [v0.9.9-fix4](#tag-v0.9.9-fix4) | 2026-08-21 | 合入 web-grounding 插件（本机浏览器联网检索） |
| [v0.9.9-fix3](#tag-v0.9.9-fix3) | 2026-08-19 | AI 讨论链路两处修复 + logi-pay 物流收支插件接入 |
| [v0.9.9-fix2](#tag-v0.9.9-fix2) | 2026-08-18 | HTTPS 判定与证书可读性对齐 |
| [v0.9.9-fix1](#tag-v0.9.9-fix1) | 2026-08-18 | DSH 沙箱与 Hesi 鉴权对齐 |
| [v0.9.9-fix](#tag-v0.9.9-fix) | 2026-08-16 | 员工端局域网访问 DSH / Mesh 全链路修复 |
| [v0.9.9](#tag-v0.9.9) | 2026-08-16 | 功能权限界面与授权微调 |
| [v0.9.8-DSH](#tag-v0.9.8-DSH) | 2026-08-15 | DSH 引擎移植 + 跨平台修复 |
| [v0.9.8](#tag-v0.9.8) | 2026-08-15 | Windows → Linux 迁移整合版 |
| [v0.9.7-fix](#tag-v0.9.7-fix) | 2026-08-15 | 安全审查 + 进销存修复 + memory 做强 |
| [v0.9.7](#tag-v0.9.7) | 2026-08-15 | 安全审查 S0–S3 落地 + 场景包机制 + 进销存修复移植 + memory 做强 |
| [v0.9.6-ERP+](#tag-v0.9.6-ERPplus) | 2026-08-14 | 进销存加入识图 + Bot 图片链路 + 入口管理 + 独立页滚动修复 |
| [v0.9.6](#tag-v0.9.6) | 2026-08-13 | 专家广场 + 定时任务（自动化） |
| [v0.9.5-fix](#tag-v0.9.5-fix) | 2026-08-13 | 内置 HTTPS 全套 + 审查v4 三批次修复 + 部署开箱即用 |
| [v0.9.5-ERP](#tag-v0.9.5-ERP) | 2026-08-13 | 进销存模块 + 专家广场 + 定时任务 + 两轮审查修复 |
| [v0.9.5](#tag-v0.9.5) | 2026-08-13 | 非管理员 CLI 白名单 + CLI Agent 写锁沙箱 |
| [v0.9.4-RELODE](#tag-v0.9.4-RELODE) | 2026-08-12 | 重载干净基座：移除本机桥 |
| [v0.9.4](#tag-v0.9.4) | 2026-08-11 | 本机桥加固 + BYOK 个人模型 + 员工自助运维 |
| [v0.9.3-fix](#tag-v0.9.3-fix) | 2026-08-11 | per-user 个性化 + MCP 本机桥（Local Bridge） |
| [v0.9.3](#tag-v0.9.3) | 2026-08-11 | 企业安全加固 + 运维能力 + 使用说明知识包 |
| [v0.9.2-fix](#tag-v0.9.2-fix) | 2026-08-11 | 安全加固（波次 1）+ 容量护栏（波次 2） |
| [v0.9.2](#tag-v0.9.2) | 2026-08-11 | 透明登录 + 权限闸串扰修复(P0) + 协同乐观锁 |
| [v0.9.1](#tag-v0.9.1) | 2026-08-10 | 企业模式加固 + 审批闭环 + 安全深查 |
| [v0.9.0](#tag-v0.9.0) | 2026-08-10 | 能力补全与加固 |
| [v0.8.9](#tag-v0.8.9) | 2026-08-10 | 代码质量审计修复（详见 docs/CODE-AUDIT-2026-08-09.html） |
| [v0.8.8-fix](#tag-v0.8.8-fix) | 2026-08-09 | 质量门禁 + 工具生态 + 状态栏/聊天 UX + 新手引导精修 |
| [v0.8.8](#tag-v0.8.8) | 2026-08-09 | 企业知识库桥 (KB-Bridge) v1 + 便携 Node (v24.18.0) |
| [v0.8.7-fix](#tag-v0.8.7-fix) | 2026-08-09 | Phase 1+2 工程重构（安全 / 健壮 / 可维护） |
| [v0.8.7](#tag-v0.8.7) | 2026-08-08 | LLM 限流探测与自动切换 + UI 体验 + 技能 |
| [v0.8.6](#tag-v0.8.6) | 2026-08-08 | 终端编码治本 + LOOP 韧性 + 文件名识别 + 死开关清理 |
| [v0.8.5-fix](#tag-v0.8.5-fix) | 2026-08-07 | 权限三档（Phase 0-6）+ 累积修复 |
| [v0.8.5](#tag-v0.8.5) | 2026-08-06 | 🔒 安全加固批次（审计必修项） |
| [v0.8.4-fix](#tag-v0.8.4-fix) | 2026-08-06 | 安全加固 + run-plan 拆分 |
| [v0.8.4](#tag-v0.8.4) | 2026-08-06 | 内容工作区 + Mesh 图文通讯 |
| [v0.8.3-fix](#tag-v0.8.3-fix) | 2026-08-06 | Agnes 视频创作台能力补齐与修复 |
| [v0.8.3](#tag-v0.8.3) | 2026-08-05 | Agnes 视频上限放开 + 百炼/GLM/API Key 链接 |
| [v0.8.2-fix](#tag-v0.8.2-fix) | 2026-08-05 | 工作区文件索引 + 攒留 4 项修复 |
| [v0.8.2](#tag-v0.8.2) | 2026-08-05 | 附件修复 + 技能库管理 + Slash 命令菜单 |
| [v0.8.1](#tag-v0.8.1) | 2026-08-04 | 稳健基座版（审计修复 + 全局纠错） |
| [v0.8.0-fix](#tag-v0.8.0-fix) | 2026-08-04 | 模型本地/自定义 key 修复 + 微信/QQ bot 通讯修复 + 构建产物对齐 |
| [v0.8.0](#tag-v0.8.0) | 2026-08-04 | 通讯接入A + 大模型接入统一模块 + hesi-switch 网关 |
| [v0.7.9](#tag-v0.7.9) | 2026-08-04 | 12项审计bug全修 + 冗余清理 (0.7.x 收尾) |
| [v0.7.8-fix](#tag-v0.7.8-fix) | 2026-08-04 | 端口统一 + bundle 入库，Source code 开箱即用 |
| [v0.7.8](#tag-v0.7.8) | 2026-08-04 | 可视化打磨 + 两处交互修复。 |
| [v0.7.7](#tag-v0.7.7) | 2026-08-04 | 核心新功能：钉住（Hesi 剪切板） |
| [v0.7.6](#tag-v0.7.6) | 2026-08-03 | Qwen 推理强度双拓扑 + Agnes 设置/侧边栏修复 + 入口收敛 |
| [v0.7.5](#tag-v0.7.5) | 2026-08-03 | 全站主题跟随 + 持久化修复 + Agnes 拖拽卡顿修复 |
| [v0.7.4-fix](#tag-v0.7.4-fix) | 2026-08-03 | 推理强度下拉 + 加固修复 |
| [v0.7.4](#tag-v0.7.4) | 2026-08-02 | 深度思考透传 + 工具内联折叠 |
| [v0.7.3](#tag-v0.7.3) | 2026-08-02 | Plan 步骤气泡化 + 思考流光 + 滚动小贴士 |
| [v0.7.2](#tag-v0.7.2) | 2026-08-02 | 终止机制方案完整落地 + 全访问开关 |
| [v0.7.1-fix](#tag-v0.7.1-fix) | 2026-08-02 | 协作流收尾修复包 |
| [v0.7.1](#tag-v0.7.1) | 2026-08-02 | 协作流终止机制 P0 + 界面修复包 |
| [v0.7.0-fix](#tag-v0.7.0-fix) | 2026-08-02 | 修复 & 优化包 |
| [v0.7.0](#tag-v0.7.0) | 2026-08-02 | 全自动协作工作流 |
| [v0.6.6](#tag-v0.6.6) | 2026-08-01 | AI 讨论面板 / CLI Agent 检测回归修复 |
| [v0.6.5](#tag-v0.6.5) | 2026-08-01 | 聚焦「历史 Plan 面板可见性根因修复」与「CLI Agent 上下文注入的硬编码清除 + 遗… |
| [v0.6.4](#tag-v0.6.4) | 2026-07-31 | v0.6.3 验收修复 + 讨论伙伴多选 + 安全整改 |
| [v0.6.3](#tag-v0.6.3) | 2026-07-31 | 三大半吊子功能打磨完整（RAG 闭环 / 多角色讨论 / 自动重试） |
| [v0.6.2](#tag-v0.6.2) | 2026-07-31 | 低风险增强包（Plan 执行稳定性 + 可配置化） |
| [v0.6.1](#tag-v0.6.1) | 2026-07-31 | 全自动 Phase 1 + Plan 执行全链路修复 |
| [v0.6.0](#tag-v0.6.0) | 2026-07-30 | 全自动 Phase 1 闭环 + Plan 执行修复 + 模块精简 |
| [v0.5.9](#tag-v0.5.9) | 2026-07-30 | 打磨季开篇：去冗余、修 bug、为全自动铺路 |
| [v0.5.8](#tag-v0.5.8) | 2026-07-30 | 圆桌模板 + Plan 审批闸 + 阶段审查 + 产权就绪 |
| [v0.5.7](#tag-v0.5.7) | 2026-07-29 | 托盘（tray）健壮性修复 |
| [v0.5.6](#tag-v0.5.6) | 2026-07-29 | 个性化入口 + 弹窗样式统一 |
| [v0.5.5](#tag-v0.5.5) | 2026-07-29 | chat-panel 模块化拆分 + 本地 LLM 修复 + 并发安全 |
| [v0.5.4](#tag-v0.5.4) | 2026-07-29 | TTS 回落同步 + 聊天安全熔断器抽离 |
| [v0.5.3](#tag-v0.5.3) | 2026-07-29 | 核心修复：聊天体验大幅提升 |
| [v0.5.2](#tag-v0.5.2) | 2026-07-29 | 全自动 Plan 执行器 + TTS 段落停顿消除 |
| [v0.5.1](#tag-v0.5.1) | 2026-07-28 | 语音输出 / 工具调用稳定性修复 |
| [v0.5.0](#tag-v0.5.0) | 2026-07-28 | 验证优先模式 + 语音方案 + 圆桌落座接管 + 记忆时间轴 |
| [v0.4.5](#tag-v0.4.5) | 2026-07-28 | 工程健康度收口（phase0 低风险项落地），无新功能、无破坏性变更。 |
| [v0.4.4](#tag-v0.4.4) | 2026-07-28 | npm 发布包与 CLI 入口修正 |
| [v0.4.3](#tag-v0.4.3) | 2026-07-28 | P0 收口：对话模式两级分类选择器 + 离线便携包修正。 |
| [v0.4.2](#tag-v0.4.2) | 2026-07-28 | 聊天体验增强 + 多轮回滚 |
| [v0.4.1](#tag-v0.4.1) | 2026-07-27 | 围炉圆桌统一引擎 + 结论汇总修复 |
| [v0.4.0](#tag-v0.4.0) | 2026-07-27 | 多 Agent 协作稳定性 + 上下文可见化 |
| [v0.3.0](#tag-v0.3.0) | 2026-07-26 | 用量可见化与深层优化 |
| [v0.2.9](#tag-v0.2.9) | 2026-07-26 | 工作空间上级目录导航等修复 |
| [v0.2.8](#tag-v0.2.8) | 2026-07-25 | 全局工作空间选择器 + 文档拆层 |
| [v0.2.7](#tag-v0.2.7) | 2026-07-25 | Lint 归零 & agnes-ai 崩溃修复 |
| [v0.2.6](#tag-v0.2.6) | 2026-07-25 | 新手指引气泡精修 + 默认亮色 |
| [v0.2.5](#tag-v0.2.5) | 2026-07-25 | 侧栏新手引导 + 欢迎页打磨 + 代码审查修复 |
| [v0.2.4](#tag-v0.2.4) | 2026-07-25 | 侧栏/右面板布局精细化 + 对话框多媒体输入 + 全新品牌 Logo。 |
| [v0.2.3](#tag-v0.2.3) | 2026-07-24 | AI 多媒体生成 + 聊天框链接可点击 |
| [v0.2.2](#tag-v0.2.2) | 2026-07-24 | 依赖安全升级 + LLM Key 持久化 |
| [v0.1.0-optimized](#tag-v0.1.0-optimized) | 2026-07-21 | 优化方案落地（Phase 0–4） |

---

<a id="tag-v0.10.0"></a>

## [v0.10.0] — 2026-12-16

> 云端指挥官闭环 + CDP profile 持久化

> 基线：`eefbb81` → `1983b79`（tag `v0.10.0`，27 files，+2850 / −64）；README_en 对齐在紧随其后的 `5014ac9`。

### 🛰️ 云端指挥官（cloud-commander）

网页版 Gemini / ChatGPT（免费层）当指挥官、本地 Agent 当执行官：网页只做规划与下发结构化指令，本地负责执行、验收、如实回报，直到 `<<<PROJECT_DONE>>>` 或触发熔断。

- **传输层** `lib/web-commander.js`：双引擎适配（含 2026-12 ChatGPT 新界面 `[data-dil-response]` 选择器）、模拟人工发送、完成判定（停止按钮消失 + 文本稳定 2.5s + 协议哨兵）、正文提取、协议解析与指令校验、异常识别（登录失效 / 验证码 / 限流 / UI 改版 / 空回复）
- **HTTP 路由** `routes/browser/routes-commander.js`：`/api/browser/commander/{open,ask,new_chat,screenshot}` + `status`；页面选择绝不触碰 Hesi 管理页，逻辑状态一律 200 + `success:false`
- **MCP 工具**：`commander_open / commander_ask / commander_new_chat / commander_screenshot / commander_status`
- **Skill** `skills/builtin/cloud-commander/`：六阶段闭环流程、安全门（L0–L3 指令分级 / workspace 牢笼 / 发送前脱敏 / 熔断）与 PROTOCOL / TASK_CARD / REPORT / STATE 模板
- **设计文档** `docs/cloud-commander-design.md`：三层架构 + 完成判定与异常矩阵 + M0–M4 落地状态

### 🔧 CDP 浏览器 profile 持久化

- `lib/cdp-profile.js`：拉起浏览器前**只清会话恢复文件**，Cookie / 登录态 / localStorage / 设置全部保留；退出标记写 Normal，不再弹「要恢复页面吗」
- `lib/browser-profiles.js`：浏览器农场支持 `persist` 会话名，`storageState` 落盘 `data/browser-profiles/`，同名会话自动恢复——**登录一次长期复用**

### 🐛 修复与元数据

- **版本纪律**：`package.json` 停在 0.9.11 而 CHANGELOG 顶部仍是 v0.9.10（`check:version` 在 main 上本就是红的）→ 统一 0.10.0 并补条目
- **license 对齐**：`license` 字段 `MIT` → `Elastic-2.0`（与 LICENSE 文件一致），`repository` / `bugs` / `homepage` 指向 原私有归档仓库
- **文档**：README 与 README_en 重写——v0.10 横幅、原私有归档仓库 链接与 badges、云端指挥官与 profile 持久化章节

### ✅ 验证

- `node --test`（web-commander / cdp-profile / browser-profile）**19/19 通过**
- eslint 变更文件 **0 error**（补 `/* global window, document, location */` 消除 page.evaluate 内 DOM 全局误报）
- `npm run check:version` 通过

### ⚠️ 已知

- 技能库 catalog 是缓存：往 `skills/builtin/` 新增目录后需点技能库「🔄 重新扫描」（`POST /api/skills/ingest`）才进 AI 检索池；本次已对 `cloud-commander` 执行一次，registry 的 mtime 漂移自动重建尚未实现

<a id="tag-v0.9.12"></a>

## [v0.9.12] — 2026-08-28

> 玻璃拟态视觉风格 + 主题编辑器

### ✨ 新功能

#### 玻璃拟态视觉风格
- 新增 `[data-style="glass"]` 作用域：Glassmorphism 光源光斑 + 噪点纹理 + 香槟金强调色
- 全局 DOM 自动 glass 化（sidebar / right-panel / modal / 气泡 / 输入框 / 终端区 / 抽屉面板）
- 视觉风格切换集成到主题选择器（默认 / 🔮 玻璃拟态）
- 所有配色 × 风格可自由组合

#### 主题编辑器
- 6 组颜色选择器（背景 / 文字 / 强调色 / 边框 / 终端 / 语义色）
- 实时预览卡片 + 消息气泡
- 保存自定义主题到 localStorage

#### 导入/导出
- 导出当前主题为 JSON 文件
- 导入 JSON 注册为新主题
- 企业版 ↔ 个人版 JSON 主题文件可互通

### 📦 变更
- 11 files changed, +1855 / -231
- 新增 theme-editor.js + theme-editor.css
- 升级 theme-registry.js（自定义主题管理）
- 升级 theme-switcher.js（视觉风格层）
- 升级 theme-selector.js（编辑器/导入按钮）

<a id="tag-v0.9.11"></a>

## [v0.9.11] — 2026-08-27

> Hesigit 结构化日志与任务回放

### ✨ 新增 Hesigit（结构化日志 + 任务回放黑匣子）

- 四路埋点：terminal / tool.call / agent.turn / 全局错误，JSONL 追加写入 `data/hesigit/`，零原生依赖
- 全部埋点 try/catch 包裹，采集失败不影响宿主运行
- Issue / Label / Milestone / Lesson 组织层（GitHub 模式本地化）
- Lesson 失败案例库 + Jaccard 相似失败推荐（UI 手动触发，不注入 prompt）
- 旧 `.workbuddy/memory/*.md` 一次性导入为 Lesson（幂等去重）
- 分层 retention：热数据 10 天 JSONL + 超期 gzip 冷归档 + Lessons/Issues 永久保留，透明读写归档
- 敏感字段脱敏（apikey 等）+ 大文本 side-file offload
- `/hesigit` 回放页面：三栏紧凑布局（任务列表 / 时间轴播放器 / 详情抽屉），Mermaid 模板风格导航
- 时间戳本地时区显示修复（UTC → 浏览器本地，避免 8 小时错位）
- 未授权访问显式错误横幅（401/403/5xx 不再静默空列表）

### 🛠 附带修复

- fix(shared-cli): isAdmin 空引用防御（未登录请求 req.user undefined 时 500）

### 控制开关

- `HESIGIT_ENABLED=0` 关闭采集
- `HESIGIT_KEEP_DAYS`（默认 10 天）/ `HESIGIT_KEEP_MAX`（默认 3000 条）
- `HESIGIT_AUTO_PRUNE=0` 关闭自动归档

<a id="tag-v0.9.10-fix"></a>

## [v0.9.10-fix] — 2026-08-25

> 防御性修复「邀请 AI 协作」

- 根因：`routes/shared-cli.js` isAdmin 判断 `req.user.role` 无空引用保护，未登录请求 req.user=undefined → TypeError 500
- 修复：`!!(req.user && req.user.role === 'admin')` 短路保护
- 影响：登录态下无感知；未登录请求不再 500

<a id="tag-v0.9.10"></a>

## [v0.9.10] — 2026-08-25

> DSH 完整集成 + 共享终端协作

### 🐋 DSH 完整集成（零 C 盘依赖）
- DSH_HOME 锚定项目内 `data/dsh-home/`（路径修复，不再共享 H 盘根目录）
- 凭证通用化：内置/自定义 provider（qwen/glm/ollama/qq…）配置的 key 均写入 DSH
- provider 从 Hesi「模型服务」`_default` 读取（不再硬编码 deepseek）
- init 幂等静默（仅首启打日志）

### 🛠️ 共享终端「邀请 AI 协作」
- 任意 CLI（含 WSL）hover 邀请 → AI 半路接入真实 PTY
- 安全闸：敏感命令二次确认 / 写锁 / typing 避让 / 非行式屏蔽
- `session_collab` / `session_cli` 工具 + `/cli` 斜杠命令

### 🧩 其他
- web-grounding 插件版本对齐 0.1.1
- 版本纪律修正：package.json / CHANGELOG / lock 三方统一（check:version 通过）

<a id="tag-v0.9.9-fix8"></a>

## [v0.9.9-fix8] — 2026-08-25

> 共享终端 AI 协作 + /cli 接管

> 基线：`da20733`（v0.9.9-fix7）→ `52c690b`（本次），8 commits。
> 主题：**共享终端「邀请 AI 协作」全链路落地 + cli-collab-v2 升级**。

### 新功能：共享终端「邀请 AI 协作」

用户可在 Hesi 打开的任意 CLI（含 WSL）会话上 hover「邀请 AI 协作」，AI 半路接入**同一个真实 PTY** 协作——非新建、非外部窗口。

- **Phase 0 桥**：userId↔tabId 共享映射 + `POST /api/cli/:tabId/share|unshare` 登记接口；ws-handler 常驻 200KB 环形输出缓冲 + `readTabOutput/writeTab`；MCP 工具 `session_collab`（tail 硬限、单次任务制、非行式屏蔽 vi/top/less 等）。
- **P1 安全闸闭环**：
  - 敏感命令二次确认（rm/sudo/kill/git push/curl -X DELETE/format… 命中返回 `confirmRequired`+一次性 confirmToken，凭 `session_collab_confirm` 才真写）；
  - 并发写锁（10s TTL 自动释放防死锁）；
  - 用户 typing 信号（1.5s 内敲键 → AI 暂缓写入，防覆盖输入中的命令）。
- **P1b/P1c AI 感知打通**：`session_collab`/`session_collab_confirm` 进入主聊天工具表（`ALLOWED_TOOL_NAMES` + `MCP_TOOL_NAMES` 双白名单），主聊天 system prompt 注入能力引导，userId 可省略（自动回退当前共享会话）。
- **P1d `/cli <指令>` 斜杠命令**：自动接管「激活中的 CLI」执行一条指令（免 hover 邀请），独立一轮返回输出、不入通用历史省 token；敏感命令同样二次确认。
- **P2 `/cli` 语义修正**：前端 `/cli` 菜单选中 CLI = **接管已开同名终端**（切过去+自动邀请协作）而非新建空终端；后端 `/cli` 定位改为「优先已共享 tab → 回退最近激活 tab」。

### cli-collab-v2（执行历史 + 智能等待 + 结构化上下文）

- 执行历史记录与回放；命令执行智能等待（非固定 2.5s）；结构化上下文返回；
- `/cli` 升级为三级模式；防循环（无休止来回保护）；
- refactor：清理冗余代码、修复内存泄漏、补充非行式程序列表、.gitignore 补全。

### 文件面（主要）

- `lib/shared-cli-bridge.js`（共享映射/写锁/typing/敏感确认/执行历史/executeOnActiveCli）
- `lib/sensitive-commands.js`（新增，危险命令正则集）
- `mcp/tools/session.js`（session_collab / session_collab_confirm / session_cli）
- `routes/chat/index.js`（/cli 路由 + SELF_AWARE_PROMPT 引导）
- `routes/chat/tools.js` + `mcp/bridge.js`（MCP 工具白名单）
- `routes/shared-cli.js`（新增，share/unshare 登记接口）
- `ws-handler.js` / `ws/message-dispatch.js`（输出缓冲、readTabOutput/writeTab、typing 信号、findActiveTabByUser）
- `public/components/slash-menu.js` / `public/tabs.js` / `public/css/terminal.css`（/cli 接管、hover 邀请入口、紫边+🤖 共享态）

### 验证

- 逻辑测试全过：P1 闸门 10/10、P1b 4/4、P1d 7/7、P2 接管语义 5/5（mock，均删临时文件）。
- 后端改动文件 `node --check` 全过；`public/bundle.js` 已重建（`npm run build:main`）。
- 本地全量测试基线：减法冲刺后 fail 数不增（11 个预存失败均不在改动面）。

### 状态

- 稳定性与修复继续追加（fix9 候选开放）。
- 已知项：`runRoundtable` 无 key 测试在常驻本地 LLM 环境下为环境假阳性（非回归）。

<a id="tag-v0.9.9-fix7"></a>

## [v0.9.9-fix7] — 2026-08-24

> 减法冲刺 / debt sprint

基于 `baseline-0.9.9-fix6` 的纯减法重构，导出契约 100% 不变，全量回归零新增失败。

### 改动范围（P0–P4）

- **P0 绿基线**：`npm ci` 锁定依赖（619 包 / 0 漏洞），建立可回归的测试基线。
- **P1 legacy 清理**
  - `lib/ensure-agent-config.js`：移除 `LEGACY_MARK_*` 常量与 `stripLegacyBlock` 剥离逻辑（不再兼容旧上下文块）。
  - `lib/context-window.js`：`LEGACY_COMPACT_THRESHOLD` / `LEGACY_MAX_OUTPUT` → `SAFETY_CAP_COMPACT_THRESHOLD` / `SAFETY_CAP_MAX_OUTPUT`（数值 / 语义不变）。
- **P2 插件测试补齐**
  - `test/plugins-manifest.test.js`：复用 loader `validateManifest` 校验 5 个插件 manifest。
  - `test/plugins-web-grounding.test.js`：对 `cleanText` / `formatResult` 纯函数补单测。
- **P3 解耦 shim**
  - `routes/ai-tools/plan-policy.js`：删除 `_pathTokens` 兼容转发与 `isSystemPath` 薄包装，调用点直连 `lib/command-path-tokens.js`（`commandPathTokens` / `isSystemPath`）。
- **P4 run-plan 模块化**
  - 将 `runStepViaChatLLM` 抽至新模块 `routes/ai-tools/run-step-chatllm.js`，通过函数体内懒 `require('./run-plan')` 规避循环引用；`run-plan.js` 由 1784 → 1729 行，导出契约（`planStepTools` / `PLAN_STEP_SYSTEM_PROMPT` 等）零变更。

### 验证

- **Tier 0** 模块加载 / 语法：✅ `run-plan` + `run-step-chatllm` 无循环 require。
- **Tier 1** 隔离单测：✅ plan 20/20、plugins 11/11、scope 脚本 10/10。
- **Tier 2** 全量回归闸门：✅ 去重失败集合 == 已知 11 个预存失败，**零新增**。
  - 注：闸门曾报 1 个疑似新增失败（`runRoundtable 无 API Key 时安全返回`），经核查来自 `routes/chat/discuss.js` 的 `runRoundtable`，**不在本冲刺改动文件集内**；根因为本机常驻 LM Studio（默认本地 provider，空 key 直接调）使该测试断言 `cleanFinish===false` 不成立。环境相关，非减法回归。

### 已知 / 待观察

- 越界命令拦截（`plan-policy` scope 校验）在 admin / 全权限档默认放行；需用非 admin 员工角色或显式 `forbidden` 计划方可见证拦截。
- `web-grounding` 对纯内部词（如 “Hesi v0.9.10 减法冲刺”）公网检索无结果属正常。

### 状态

本发版为减法冲刺落地；稳定性测试与后续小修将继续在 `master` 上追加提交后推送。

<a id="tag-v0.9.9-fix6"></a>

## [v0.9.9-fix6] — 2026-08-23

> web-grounding 默认搜索 + Local open 档放宽 + 模型选择器可编辑

### 新功能
- **web-grounding 默认搜索**: AI 助手默认使用 web-grounding 本机浏览器搜索，不可用时自动降级到 API 链
- **Local 模式 open 档全链路放宽**: open 档跳过 Agent 白名单、deny 配置注入、Feature Flags 过滤、AI-exec 严格策略、命令策略 blocklist
- **模型选择器可编辑**: 模型下拉改为 input + datalist，支持自由输入自定义模型名
- **新增模型按钮**: 模型输入框旁 + 按钮，可将输入值加入下拉建议

### 修复
- open 档 agent:launch 全链路 tier 透传（12 处调用点覆盖）
- _chatTier 作用域修复（定义提到 if(!apiKey) 块外）
- 阿里云百炼 keyHint 文字过长导致排列变形
- 模型配置卡片改为每行 3 个 + 响应式布局
- llm-providers.html 语法错误（button 标签缺少引号包裹）
- 补充一个 renderMarkdown 双重转义修复文件 先提取代码块再转义  

### 审查优化
- cmd 空值校验提前到策略检查之前
- cwd 存在性校验（buildAgentDenyConfig）
- 合并 _tier 重复定义（chat/index.js）
- 补充 JSDoc 和扩展性注释

**安全保证**: 企业模式 maxTier='default'，所有放宽仅在 local 模式 open 档生效

<a id="tag-v0.9.9-fix5"></a>

## [v0.9.9-fix5] — 2026-08-21

> web-grounding 插件全面优化

### web-grounding 插件全面优化
- **真并发**：每次 read 独立 context/page（4.8x 加速），并发上限信号量（默认 4，HESI_WG_MAX_CONCURRENCY 可调）
- **安全**：fetch SSRF 防护（拒绝内网/回环/保留段）+ 验证码/风控检测
- **反爬**：context 拟人化 + cookie 持久化 + 等待 jitter
- **资源**：磁盘缓存上限 + 启动清理 + 空闲回收（30min，HESI_WG_IDLE_MS）
- **性能**：60s 结果缓存 + 并发同键去重
- **token 优化**：search 单次 ≈293 tokens（-73%，对齐 Tavily 量级）

### 安装
复制 `plugins/web-grounding` 到 `plugins/` 并重启。

<a id="tag-v0.9.9-fix4"></a>

## [v0.9.9-fix4] — 2026-08-21

> 合入 web-grounding 插件（本机浏览器联网检索）

### 合入 web-grounding 插件（本机浏览器联网检索）
- 新增 `Hesi-web-grounding`：本机浏览器默认引擎搜索 + 活 DOM 正文抽取（无截图/无视觉识别/零 API key）
- 插件复制即用：`plugins/web-grounding` 内嵌 lib 核心，playwright 复用宿主，零环境变量
- AI 可感知 `web_grounding_search` / `web_grounding_fetch` / `web_grounding_status`
- 另含 stdio MCP server（供 DSH/opencode 等标准 client 挂载）与 CLI 回归工具

### 安装
复制 `plugins/web-grounding` 到 `plugins/` 并重启即可。

<a id="tag-v0.9.9-fix3"></a>

## [v0.9.9-fix3] — 2026-08-19

> AI 讨论链路两处修复 + logi-pay 物流收支插件接入

企业版 fix3 发版：AI 讨论链路两处修复 + logi-pay 物流收支插件接入。

**🐛 修复（AI 讨论链路）**
- discuss.js 接回 resolveForChat 的 provider 默认模型，不再硬回落 gpt-4o-mini；讨论跟随 AI 助手统一设置，与 DSH 完全分离。
- partner-store.js 建全量 registry 索引，收藏夹勾选但被误归为 tool 的 CLI 可识别为讨论伙伴。

**✨ 新增（logi-pay 模块）**
- plugins/dulizhan：物流（快递鸟/快递100）+ 收支（微信支付V3/支付宝/PayPal）一体化，core 零外部依赖，独立服务 + Hesi 插件壳双形态，凭证 AES-256-GCM 加密保险库，node --test 23/23 全绿。
- docs/logi-pay-module-plan.md 规划 v2。

**版本**：0.9.9-fix → 0.9.9-fix3（package.json + CHANGELOG 一致，check-version 通过）。

<a id="tag-v0.9.9-fix2"></a>

## [v0.9.9-fix2] — 2026-08-18

> HTTPS 判定与证书可读性对齐

修复 server-factory 中 HTTPS 判定与证书文件可读性不一致的问题：

- 证书半缺失（发布包漏带 server-key.pem）时，HttpsConfigured 曾仅按环境变量是否设置返回 true，而实际服务回退为明文 http，导致会话 cookie 被标 Secure 却在 http 连接上被浏览器丢弃，局域网登录无法持久化。
- 抽取 resolveCertKeyPaths() 作为单一事实源；isHttpsConfigured 现校验证书/私钥文件真实可读，与 createServerFactory 行为一致。
- 证书缺失时优雅降级为 http + 非 Secure cookie，登录仍可持久化。

部署提示：
- 发布包需包含 hesi-certs/server-key.pem；若缺失，在 hesi-certs 目录以管理员身份运行 gen-cert.bat <LAN_IP> 重新生成并安装根 CA。
- 局域网访问请使用 https://<IP>:4264（自签证书/SAN 已含局域网 IP，首次访问点一次信任警告即可，mesh 依赖安全上下文）。

<a id="tag-v0.9.9-fix1"></a>

## [v0.9.9-fix1] — 2026-08-18

> DSH 沙箱与 Hesi 鉴权对齐

- lib/dsh2/engine.mjs: 按 getAuthMode() 注入 DSH_PERMISSION_MODE（enterprise → workspace-write，local → danger-full-access）；enterprise 模式下动态剔除 composition.yml 的 danger-full-access 预设
- lib/dsh/runtime.js: .env.local 存在时允许 Phase 1 DSH Web UI 启动（本地管理员调参台）；企业模式退役该全局 full-access 入口
- routes/dsh2.js: /api/dsh2/status 返回 sandboxMode 只读字段
- public/components/chat/side-panels.js: DSH 引擎副标题显示当前沙箱模式
- public/index.html: DSH Web UI 按钮 tooltip 改为「系统管理员可用」
- public/bundle.js: 重建主包以包含 side-panels 改动
- .gitignore: 忽略运行时生成的 lib/dsh2/composition.active.yml

<a id="tag-v0.9.9-fix"></a>

## [v0.9.9-fix] — 2026-08-16

> 员工端局域网访问 DSH / Mesh 全链路修复

> 企业版修复发版：员工通过局域网 IP 访问内嵌 DSH 面板与 Mesh 通讯的完整问题链。

### 🐛 修复（DSH 内嵌面板）

- **`crypto.randomUUID` polyfill**：http 局域网 IP（不可信 origin）下 `randomUUID` 缺失导致选工作区/设置页报错——代理层注入 getRandomValues 版 UUID v4 polyfill
- **`/plugins/*` 回源**：DSH 前端 HMR 的 `EventSource("/plugins/events")` 绝对路径打到 Hesi 自身 404——新增 pluginsFallback 中间件
- **WebSocket 握手透传**：`forwardUpgrade` 曾漏透传 `Connection: Upgrade` 头导致握手失败 `retry #N` 循环
- **连接中止不再杀全服务**：员工刷新/关闭 DSH 页面时 `ECONNABORTED` 曾被当 FATAL 优雅关停整个服务——源头 try-catch + 白名单降级
- **DSH 用户隔离**：不信任客户端 cwd，按 `req.user` 计算沙箱；agent 缓存 key 加 userId 双因子防跨用户复用

### 🔒 Mesh 加密通讯

- mesh 身份生成依赖 `crypto.subtle`（仅 https/localhost 可用），http 局域网下无法 polyfill，**https 是唯一解**
- https 落地修正：`server-key.pem` 私钥不入库，缺失会静默回退 http——文档补生成方法

### 📄 文档

- 新增 `docs/governance/DSH-员工端访问边界.md`：安全上下文边界、COOP 警告、WebSocket 事件流、https 落地坑、验证方法

<a id="tag-v0.9.9"></a>

## [v0.9.9] — 2026-08-16

> 功能权限界面与授权微调

### 变更摘要

####   功能
- 叠加了完善的DSH全量调试，未来可更新正式版DSH
- 权限相关合理调整

#### ✨ UI / 交互
- 左侧栏保留入口大图标，去除中文导航标签自带 emoji 字符（成员与权限 / 连接器 / 人设 / 待审批 / 多维表格 / Mesh 通讯 等），仅保留纯文字标签。
- DSH 引擎模式输入框提示改为无背景、蓝色加粗、呼吸式淡入淡出动画；隐藏原生 placeholder，避免两行文字重叠。
- DSH 引擎状态条移除，改为输入区「🐋 ON」药丸按钮；去除 GitHub 支持入口与分类标题前的小图标。

#### ⚖️ 授权
- 许可证由 MIT 变更为 Elastic License 2.0（半开源）：源码可见，但限制作为托管/云服务对外提供商业竞品。

#### 📌 其他

- 版本号升至 0.9.9，同步 CHANGELOG。

<a id="tag-v0.9.8-DSH"></a>

## [v0.9.8-DSH] — 2026-08-15

> DSH 引擎移植 + 跨平台修复

### 新增：DSH（DeepSeek Harness）引擎
- **Phase 1 子进程**：`lib/dsh/runtime.js` + `routes/dsh.js`——`/api/dsh/status|start|stop|restart`，托管 `dsh web` 官方 Web UI（iframe 接入）
- **Phase 2 进程内**：`lib/dsh2/engine.mjs` + `routes/dsh2.js`——DSH 核心直接 boot 进 Hesi 进程，聊天框直连 `/api/dsh2/chat`（SSE），思考/工具/用量事件渲染进 Hesi 聊天框
- **圆桌 MCP 工具**：`roundtable_discuss` 暴露为 MCP 工具（复用企业原生 `runRoundtable`）
- **前端**：AI 助手 ⇄ DSH 一键切换按钮、引擎状态条、iframe 面板
- **安全**：所有 DSH 路由挂 `requireToken + requireAuth + requireRoleByMethod`，企业权限层完整保留

### 修复
- 构建脚本改用 esbuild JS API（修复 Linux/macOS 下 `node bin/esbuild` 崩溃）
- DSH 运行时 Windows 兼容（.cmd shim / where / netstat / shell:true）
- dsh2 引擎加载失败可重试；getStatus 透出 boot 错误
- composition 移除硬编码 4264 URL，交 mcp/config 按 isHttps+PORT 推导

### 依赖
- `@deepseek-ai/dsh@0.1.0-rc.6`

<a id="tag-v0.9.8"></a>

## [v0.9.8] — 2026-08-15

> Windows → Linux 迁移整合版

> 自 v0.9.7-fix 以来的整合发布：git 历史重建（784 commits 接入）+ 跨平台 node-pty 预编译 + Linux 一键部署 + 权限平衡方案落地 + 运行时 bug 修复。

### 🚀 部署与平台
- **跨平台 node-pty 预编译**（Terminal unavailable 根治）：`node-pty` → npm alias `@lydell/node-pty`，按平台自动安装预编译二进制，免本机 C/C++ 编译工具链，Linux / Windows 各自拉起对应平台构建
- **一键拉起脚本** `scripts/start-all.sh`：前置检查 → 拉起主服务（含 MCP 子进程 + CDP 浏览器）+ kb-bridge 默认启动，健康检查 / 优雅停止 / 后台模式 / status
- **systemd 沙箱部署**（`docs/deploy/hesi.service`）：ProtectSystem=strict + ProtectHome + 低权账号 + NoNewPrivileges，OS 级兜底
- **git 历史重建**：私有仓库完整历史（784 commits / 84 tags）接入本地，v0.9.8 起恢复版本控制

### ⚖️ 权限平衡方案（内网部署 + OS 层兜底前提）
- 员工个人工作区 + 团队共享区（`HESI_SHARED_ROOTS`）自由读写，看不到他人沙箱 / Hesi 源码 / 系统目录；AI 助手与 CLI Agent 工具调用不受影响
- 应用层收紧放开：终端全开 `HESI_ALLOW_INTERACTIVE_TERMINAL=1`、browser evaluate 放开、权限档位放开、上传扩展 zip/docx/xlsx/ppt、命令黑名单移除 git push / npm i -g / pip --user
- 证书模式可切换：`HESI_HTTPS=0` 强制纯 http（mesh 不可用）；默认 HTTPS（mesh 可用，浏览器点一次「继续前往」即过）
- 方案文档：`docs/权限平衡方案-Linux部署.md`

### 🐛 修复（迁移期实测）
- **AI 内置工具全线 404（严重）**：`internal-api.js` 的 fetchGet/fetchPost 未带 `/api` 前缀，`list_clis / list_agents / list_workflows / read_file / write_file / exec_terminal / browser_refresh` 全部打到不存在端点 → 统一幂等补前缀
- **Chat SSE 重复响应 → 500**（`routes/chat/index.js`）：无 API Key 分支流式写头后抛错被吞 → `ERR_HTTP_HEADERS_SENT`，加 `headersSent` 守卫
- **微信 Bot 会话删除/追加 500**（`lib/memory/session.js`）：路径穿越加固正则误禁 `@` → 白名单字符集放行 `@`（穿越防护不受影响）
- **netforge-plugin 启动加载失败**：`type:module` 误声明，handlers 实为 CJS，删除后恢复
- **doc-convert 命令注入面**：pandoc 调用改 `execFile(路径, 参数数组)`，不再经 shell 解析

### 📦 专家库迁移
- 专家数据（93 包 / 447 位专家 + 2 头像）恢复至 `vendor/experts/`（随包分发、进版本库），`ws/experts.js` 合并读 vendor 静态库 + data 运行时导入；原 `data/experts/imported/` 从版本库移除（`data/` 为运行时目录）

---

**注**：按以往惯例，本 Release 不附带二进制资产；Windows 托盘 / 便携 node 等随部署环境准备（`node-linux/` 因超出 GitHub 单文件 100MB 限制不入库，部署时单独下载）。

<a id="tag-v0.9.7-fix"></a>

## [v0.9.7-fix] — 2026-08-15

> 安全审查 + 进销存修复 + memory 做强

> 基于 v0.9.6-ERP+ 的独立发布线：安全审查 S0-S3 全量落地 + skill-scoped 白名单 + 进销存修复移植 + memory 做强。

### 🔒 安全修复
- **memory 做强（S3-2）**：`HESI_MEMORY_MAX_MSGS` 容量硬上限（默认 2000）+ rollback 边界测试 4/4（损坏 checkpoint 安全降级 / 连续回滚栈重建 / 检查点文件有界）
- **metrics:read-all 权限拆分（S3-1）**：process-detail 越权缝隙根治
- **审查报告 5 项修复**：sessionId 穿越 / SSRF 重定向 / 路由遮蔽 / 编号丢失 / 进程越权
- **fetchSafe SSRF 集中化** + **path-safe 统一收口** + **路由遮蔽防御（route-guard）** + **404 JSON 兜底**
- **安全基线扫描脚本**：`scripts/security-audit.mjs`

### 📦 进销存 ERP
- 移植 另一版本线 4 缺陷修复 + 审计脚本 + 操作 SOP skill
- 低库存误报根因：minStock=0 无货商品漏报 + AI 编造「库存充足」
- 无商品数据如实报告——封堵 AI 编造另一根因

### ⚙️ 工程
- skill-scoped 工具白名单（场景包解锁）+ AI 采购助理场景包
- fs-personal-root flaky 根治（https 模式继承 + 固定端口）
- kb-bridge/data/index.json 移出跟踪

### 📋 验证
- memory 关键回归 24/24；rollback 边界 4/4；压测 500 轮 4.6s、检查点受控 30
- 15 个 commit（v0.9.6-ERP+ → v0.9.7-fix）

<a id="tag-v0.9.7"></a>

## [v0.9.7] — 2026-08-15

> 安全审查 S0–S3 落地 + 场景包机制 + 进销存修复移植 + memory 做强

> 自 v0.9.6-ERP+ 以来 14 commits 的累积发布。

### 🔒 安全审查修复（S0–S3）
- **Critical—sessionId 路径穿越**：任意 JSON 文件读写漏洞收口（白名单字符集 + 显式拒绝 `..`，非法即抛错）
- **High—SSRF 重定向绕过**：逐跳跟随 + 每跳重校验公网 IPv4，≤6 跳，跳内网即拒绝
- **High—路由遮蔽**：`/products/stock` 被 `:id` 吞掉静默 404 → 字面路由前置
- **Medium—期初导入并发同号**：withLock 补 await，取号回锁内
- **Medium—process-detail 进程越权**：viewer 仅可查本人 PTY 会话 pid
- **S3-1 权限拆分**：新增 `metrics:read-all`（admin/leader），process-detail/kill 权限驱动
- **S3-2 memory 做强**：消息数硬上限（默认 2000）+ rollback 边界测试 4/4 + 压测 500 轮 4.6s
- **基础设施收口**：fetch-safe / path-safe / route-guard / 404 JSON 兜底 / security-audit 扫描脚本

### 🛠 skill-scoped 工具白名单（场景包）
- SKILL.md `tools:` 声明 → 服务端护栏过滤（危险工具 fail-closed）→ chat 命中解锁
- keywords 触发词入 BM25 索引（中文检索命中率提升）
- 首个场景包 **purchase-assistant**：低库存 → 建议量 → 采购草稿 → bot 确认 → 人工过账 SOP

### 📦 进销存 4 缺陷修复移植
- 调拨移动加权 blend / 负盘点正数流水 / 红冲 Math.abs 反向 / AI 建单金额分契约（不再 ×100）
- 新增 `scripts/inv_audit.mjs` + `inventory-ops.md` SOP
- **低库存误报根因修复**：minStock=0 无货漏报 + 无商品数据如实报告（封堵 AI 编造「库存充足」）

### 🧹 工程卫生
- kb-bridge/data/index.json 移出跟踪（自动生成文件不入库）
- fs-personal-root flaky 测试根治（https 模式继承 + 固定端口）

### 🚀 部署
- 源码包（zipball）不含 node_modules：服务端先跑 start.bat（doctor --fix 自动 npm install）
- 部署模型 = 单进程单实例：HOST=0.0.0.0 + AUTH_MODE=enterprise

<a id="tag-v0.9.6-ERPplus"></a>

## [v0.9.6-ERP+] — 2026-08-14

> 进销存加入识图 + Bot 图片链路 + 入口管理 + 独立页滚动修复

> 自 v0.9.4-RELODE 以来 124 commits 的累积发布（含 v0.9.5-ERP 进销存模块与两轮安全审查修复）

### ✨ 本轮亮点（2026-08-14）
- **进销存 另一版本线完善完整复刻到企业版**：CSV 导出（与导入模板互逆）/ 商品图片（魔数双校验）/ AI 视觉档案（识别·特征生成·盘点差异·能力探测）/ **审批闸真闭环**（超阈值·作废·删除挂起 → 老板批准后执行器续跑）/ 条码查商品
- **Bot 图片链路端到端打通**（微信 iLink）：CDN AES-128-ECB 加密媒体提取 → 下载（URL 编码 + FullURL 优先）→ 解密 → 魔数判型 → 视觉注入 → 模型识别；含 SSRF 防护（仅公网 IPv4）
- **内部转发适配 https 模式**（bot 消息恒失败核心根因）：零依赖 internal-request（协议自适应 + 自签容忍 + SNI）
- **上传附件三修复**：M2 子目录命中（AI 读不到附件真凶）/ JSON 端点补 url+mime / TTL 1h→36h / PDF 文本解析
- **前端入口管理**：左侧栏「⚙️ 入口管理」面板（管理员逐入口开关，UI + AI 感知联动省 token）+ 成员级 hidePageEntries
- **独立页滚动修复**：standalone-nav.css overflow:hidden → auto（成员/连接器/表格等全部可下滑）
- 管理入口新标签打开 / 进销存视觉档案 tab / png 上传修复

### 📋 v0.9.5-ERP（前序累积）
- 进销存模块（ERP v1.2）+ 两轮审查修复（fs root whitelist / approval workflow / token 指引 / 记忆 auth-gate / 企业 auth 401）
- 专家广场（447 市场专家导入）+ 定时任务引擎 + 12 内置模板库
- 托盘独立进程加载 .env + CDP 修正 https

### 🚀 部署
- 源码包（zipball）不含 node_modules：服务端先跑 start.bat（doctor --fix 自动 npm install）
- 部署模型 = 单进程单实例：HOST=0.0.0.0 + AUTH_MODE=enterprise

<a id="tag-v0.9.6"></a>

## [v0.9.6] — 2026-08-13

> 专家广场 + 定时任务（自动化）

### 🧑 专家体系（181 个 WorkBuddy 专家包集成）
- 专家广场页：447 位专家（2 真专家 + 技能包 agent），分类浏览/搜索/详情/设为当前角色/收藏
- 幂等导入：`wb:市场:包:agent` 稳定 id，导入脚本可重复执行增量更新
- 员工端可用：全员可浏览选用专家；导入仅管理员

### ⏰ 定时任务（自动化任务）
- 周期/单次任务，零依赖 rrule 解析（DAILY/WEEKLY/MONTHLY/HOURLY/MINUTELY + BYDAY/BYMONTHDAY/多值 BYHOUR）
- 12 个内置模板（每日AI新闻/工作周报/历史上的今天等，默认暂停防误触发）+ 用户自定义模板
- 执行身份恒为创建者（user 档）+ 高危步骤审批闸；任务 owner 隔离（他人 404/403）
- 管理页：从模板创建/立即运行/运行历史（≤50 条）

### 🔒 安全
- 定时任务执行 `role=owner.role` 绝不 admin；cwd 收敛 + scope_paths 白名单
- persona 只作文本不执行；内置模板只读 403

### 📚 文档
- 专家体系与定时任务使用指南、知识库桥使用方式等 3 篇入知识库

### 🔧 修复
- experts/automations 页面加载崩溃（cacheDom 调用顺序）、新建任务按钮无效（wrap 字段大小写）、模板卡片文字溢出

<a id="tag-v0.9.5-fix"></a>

## [v0.9.5-fix] — 2026-08-13

> 内置 HTTPS 全套 + 审查v4 三批次修复 + 部署开箱即用

在 v0.9.5 基础上累积 13 个 commit：安全审查修复、内置 HTTPS（解决局域网 mesh 加密通讯不可用）、部署分发补全。

### 🔒 安全审查 v4 三批次修复
- **批次 A（8 项）**：WS 握手校验 device scope（设备令牌不能连主通道）、bootstrap 先校验后消费（修首启死锁）、agent:launch 日志脱敏、PTY 定时器残留、心跳 pong 不计配额、accounts.persist 失败可感知、listDirRecursive 传 baseDir、context:clear 收敛仅 admin。
- **批次 B（4 项）**：memory 会话 IDOR 全收口（本人/无主/admin，他人 404）、teams 成员/owner 校验（非成员 403、加人仅 owner/admin）、web-executor SSRF 接入 validateUrl、run-plan 验收 SSRF 防护。
- **批次 C（3 项）**：docker --mount 宿主根挂载 deny、kubectl 写操作 deny、$()/反引号内嵌命令递归校验、webhook 缺签名校验不注册端点（fail-closed）。

### 🔐 内置 HTTPS（重点：局域网 mesh 加密通讯恢复）
- **Hesi 自己终结 TLS**（`lib/server-factory.js`）：`.env` 配 `HESI_SSL_CERT`/`HESI_SSL_KEY` → https server，ws 自动 wss；未配则 http 完全向后兼容。
- **`hesi-certs/` 证书套件随包分发**：mkcert.exe + server.pem/server-key.pem（SAN 含服务器 IP）+ rootCA.pem + gen-cert.bat + 换机迁移/员工安装 README。
- **HTTP 引导端口**（`HESI_HTTP_REDIRECT_PORT=80`）：误输 http:// 自动 301 到 https，不再 ERR_EMPTY_RESPONSE。
- **mesh 身份生成修复**：局域网纯 HTTP 下 `require is not defined` → 明确提示需 HTTPS/localhost。
- **tray 托盘同步**：打开浏览器/CDP 走 https（含独立进程加载 .env 的真根因修复）。

### 📦 部署开箱即用
- **`.env` 入库随包分发**：HOST/AUTH_MODE/CLI 白名单基线 + HTTPS 配置（真密钥约定放 .env.local）。
- **`cli-registry.json` 入库**：nonAdmin 标记随包，新部署员工立即可见白名单内 CLI（无需手动点🔓）。
- **`HESI_NONADMIN_AGENTS=opencode,codex,claude`**：discover 自动打 nonAdmin 标记（只升不降）。

### ⚠️ 升级/部署提示
1. **员工访问请用 `https://<服务器IP>:4264`**：把 `hesi-certs\rootCA.pem` 分发安装到员工电脑「受信任的根证书颁发机构」，否则有证书告警（TLS 信任模型，无法绕过；换机迁移指南见 hesi-certs/README.md）。
2. **启用 HTTPS**：`.env` 里 `HESI_SSL_CERT/KEY` 已默认指向 `hesi-certs/server.pem`（证书绑定本机 IP，换 IP/换机跑 `hesi-certs\gen-cert.bat <新IP>` 重新生成）。
3. **管理员注意**：新部署的 CLI 白名单以 `HESI_NONADMIN_AGENTS` + registry 入库标记为准；原手动🔓标记保留。
4. claude/codex 装机后仍需实测其配置文件是否被接受（同 opencode 教训，字段基于官方文档）。
5. 本机桥（员工算力/文件桥）已在此前版本移除，本版不含。

### 验证
- 13 个 commit 全部定向回归通过（审查批次 64/64+51/51+168/168、CLI 防御 57/57、server-factory 6/6 等）；eslint 0/0。
- HTTPS 实测：TLS 握手 200、证书链 certutil -user -verify 建立、wss 带根 CA 握手成功、明文 HTTP 失效。

<a id="tag-v0.9.5-ERP"></a>

## [v0.9.5-ERP] — 2026-08-13

> 进销存模块 + 专家广场 + 定时任务 + 两轮审查修复

### 📦 进销存（ERP v1.2 可移植模块）
- 14 种单据声明式规则引擎：采购入库/销售出库/调拨/盘点(±)/报损报溢/组装拆装(BOM)/收付款/期初，移动加权成本、红冲留痕、recompute 对账
- 按月分文件存储 + withLock 原子过账 + 存储内存缓存（大数据量保障）
- **CSV 批量导入**（商品/往来/期初库存，batchId 幂等防重复）+ AI 助手感知（查库存/低库存预警/建草稿/整理导入；AI 只读+只建草稿不过账）
- 独立页 `/inventory.html`：概览/商品(含BOM)/采购/销售/库存(流水/调拨/盘点/组装)/往来/报表/设置
- **可移植性**：compat.js 能力探测，v0.7.x–v0.8.1 个人版可整体安装（缺审批/方法级权限自动降级）

### 🧑 专家广场 + ⏰ 定时任务（v0.9.6 基础 + 修复）
- 447 位市场专家（数据已入库，随 Release 源码包分发）+ 专家广场页
- 定时任务引擎 + 12 内置模板（执行身份恒 user 档+审批闸+owner 隔离）
- 前端 P0 修复：cacheDom 顺序 / wrap 字段大小写 / 模板卡片溢出

### 🔧 两轮代码审查修复（数据正确性优先）
- 历史区间报表**期末重放**（期末=快照−to 后流水）+ store 月内**日级过滤**（scanMonths 深层 bug）
- 期初往来「每 partner 首张计一次」+ 作废红冲对称回滚 + recompute 一致
- 收付款不绑商品（stock:'none' 跳过商品校验）；盘点允许 ± 数量（盘盈/盘亏）
- plan-git 测试 cleanup 递归修复、ws-handler 缓冲/限流上界、timer unref、workflow 超时对齐 10min、orchestrator PTY settled 守卫、sidebar emoji 转义、主题兜底统一 xuan
- 测试补盲区 8 组 → inventory 22/22；全量回归 615/616 通过、0 失败

### 🚀 运维
- NSSM 自动重启方案（docs + scripts/nssm-hesi.bat，崩溃自动拉起+开机自启）
- 版本三件套同步 v0.9.5-ERP；CHANGELOG 补 v0.9.6/v0.9.5-fix 条目
- 知识库新增：进销存使用说明（含批量导入/备份/AI 边界）

### 📦 资产说明
- 源码 zipball/tarball 自动生成（含 447 专家数据 data/experts/imported/ + 全部模块）
- 部署：解压后 `npm install` → `start.bat`（或 NSSM 服务）→ 重启访问 4264

<a id="tag-v0.9.5"></a>

## [v0.9.5] — 2026-08-13

> 非管理员 CLI 白名单 + CLI Agent 写锁沙箱

### 安全加固（本版核心）

#### 非管理员 CLI 白名单模式
- 替换原 §5 A+（非 admin 全禁交互终端）：改为**按 CLI 逐个标记 `nonAdmin`** 的白名单模式——员工仅见/可启动被标记的 CLI，fail-closed 默认看不到。
- admin/leader 在侧边栏 🔓/🔒 开关实时开放/收回；`GET /clis`、`/discover`、`/clis/health`、`/folders` 均按角色过滤（防绝对路径/存在性枚举）。
- 启动白名单闸（createPTY）+ 修复员工启动卡死（前端 error 显式提示）。

#### CLI Agent 写锁沙箱（opencode/claude/codex）
- 非 admin 启动 agent：cwd 收敛本人沙箱 + 启动即注入 deny 配置（交互终端通道补齐）。
- **opencode**：v1.18 权限模型（permission.read/edit/bash 模式映射 + instructions 数组）——edit 白名单式「默认拒绝 + 仅放行 cwd」，bash 自动拒绝（不弹窗）+ 只读白名单，凭证禁读，越界路径 deny。
- **claude**：`.claude/settings.json` Edit-only deny + `defaultMode=reject`（cwd 外自动拒绝）。
- **codex**：`.codex/config.toml` `default_permissions=:workspace` 写锁 + 凭证 filesystem deny（修正 codex.json 无效 bug）。
- **freebuff**：官方零配置无限制入口 → 对非 admin 不开放。
- 三通道白名单闸对齐（agent:launch / workflow / agent_pool）+ L2 破坏性命令检查（createPTY 补齐）。

#### 执行面纵深
- deny L1 全量扩面：Hesi 安装根代码目录 + OS 系统目录整体只读（opencode/claude 生效）。
- P1-A Windows 反斜杠绝对路径漏判修复（`C:\...` 越沙箱读写绕过关闭）。
- 枚举逃逸守卫、agent:launch RCE 修复、AI 工具角色闸等（延续前批）。

#### 全量审查修复
- 双代理实证审查 daf0e01..HEAD：修复 5 高危（/clis/health 信息泄漏、反斜杠绕过、opencode edit 误杀沙箱、workflow 白名单缺失、checkAgent 矛盾）+ 5 中危（/folders 过滤、跨用户 context、createPTY L2、host 端口归一化、ws 判空）。

### 说明
- L5 低权账号部署指南：`.workbuddy/11/L5低权账号部署指南.md`（OS 级禁写落地，Windows/Linux）。
- 踩坑经验：`.workbuddy/11/CLI-Agent安全加固-踩坑经验.md`。
- 测试：全量 1360 通过（1 例预存环境失败与本版无关）；CLI 防御套件 89/89。

### 升级提示
- 服务重启加载后，admin 需在 CLI 面板为要开放给员工的 agent（如 opencode）点 🔓。
- claude/codex 若启用，装机后需先实测配置被接受（见踩坑文档 §1）。

<a id="tag-v0.9.4-RELODE"></a>

## [v0.9.4-RELODE] — 2026-08-12

> 重载干净基座：移除本机桥

在 v0.9.4 基础上的「重载干净基座」版本：**彻底移除本机桥（员工算力/文件桥）代码**，保留 KB 桥与网页端个人工作区，作为后续「服务端+客户端」新方案的干净起点。

### 主要变更
- 移除本机桥全部源码与挂载点：`bin/hesi-bridge.js`、`lib/bridge-{client,fs,llm,registry,sync,tokens,tools}.js`、`ws/bridge-handler.js`、`mcp/tools/local-bridge*.js`、`routes/bridge-{status,tokens}.js`、前端「运行位置」分段控件 / 桥令牌管理 UI 及相关 CSS
- 后端剥离桥挂载：`routes/index.js`（`/api/bridge/*`）、`ws-handler.js`（`/ws/bridge` 通道）、`routes/chat` 的 `viaBridge` 分支、`lib/user-settings`（viaBridge / getBridgeAllow / setBridgeAllow）、`routes/auth`（删账号吊销桥令牌）、`bin/hesi.js`（bridge 子命令）、`tray.js`（startLocalBridge）、`mcp/bridge.js`（local_* 工具集）
- 保留 v0.9.4 其余功能：BYOK 个人模型、会话 TTL、UI 改良、安全加固、KB 桥、网页端个人工作区
- 修复预存的 `ws-auth` 测试（非本机来源鉴权判定，测试侧修正，鉴权语义不变）
- 重建前端 bundle

### 回归
- eslint 改动文件 0 问题
- `node --test`：**1207 通过 / 0 失败 / 4 跳过**
- 真实启 4264 冒烟：服务正常监听，桥路由已不存在

### 说明
本机桥方案实测未达预期，已整体摘除；后续以「服务端+客户端」新方案重新设计。本版本即该方向的干净基座。

<a id="tag-v0.9.4"></a>

## [v0.9.4] — 2026-08-11

> 本机桥加固 + BYOK 个人模型 + 员工自助运维

> 本机桥（hesi bridge）全链路加固与一键化 + BYOK 个人模型 + 员工自助运维能力（自 v0.9.3-fix 起 21 个 commit）。

### 本机桥（hesi bridge）
- **一键配对（两台机器各一个动作）**：管理员「签发 → 复制配对串 / 下载 bridge.pair」→ 员工「双击 run-bridge.bat（或粘贴配对串）」即连，无需手填 server/token/uid；便携 node 免安装。
- **安全加固 Batch A–E**：每用户桥令牌 + 身份绑定、allowlist 收紧为只读、realpath 防符号链接逃逸、双阶段清单 + 同步限流 + 双基线冲突检测、SSE 心跳/超时层级 + viaBridge 审计。
- **删除账号自动清理**：吊销其桥令牌 + 删除个人设置，杜绝「账号重建后孤儿 uid 身份错位」导致桥连不上的坑。

### 个人模型（BYOK / 本机模型）
- 成员在「AI 设置」配置个人模型（个人优先、全局兜底）；「我的模型在本机电脑上（经桥转发）」开关——用自己的算力跑对话，数据不出本机。
- 对话命中个人模型时打印排障日志，一眼确认是否真正走个人模型。

### 权限与工作区
- **per-user 本机命令白名单**：成员可追加自己本机允许的命令；生效白名单 = 管理员全局防线 ∪ 个人追加项，桥侧双重校验（只能追加、不能突破本地防线）。
- **AI 默认个人工作区**：`exec_terminal` 默认在「当前登录用户的个人工作区」干活；本机 admin / `HESI_TERMINAL_CWD=global` 回退全局工作区。

### 账号与安全
- **员工自助修改密码**：账号信息区「修改密码」（验当前密码 + 新密码 ≥8 位）；改密后所有已登录会话立即失效；全程落审计。
- 会话过期双保险（不活动 7 天 / 绝对上限 30 天），可用 `HESI_SESSION_TTL_MS`、`HESI_SESSION_MAX_LIFETIME_MS` 收紧。

### 界面与体验
- 个性化设置改回单列紧凑排版，权限大块默认折叠。
- 个性化设置新增「账号信息/关于」区（登录身份 / 账号 ID / 版本 / 部署模式）。
- 成员与权限页补桥令牌管理（签发 / 刷新 / 吊销，明文仅展示一次）。
- 本机桥在线时对话注入能力提示，引导 AI 优先使用 `local_*` 工具。

---

**验证**：全量测试 1195/0 失败；本轮改动 lint 0 error 0 warning；bat 编码守卫 4/4；桥相关测试 17/17。

<a id="tag-v0.9.3-fix"></a>

## [v0.9.3-fix] — 2026-08-11

> per-user 个性化 + MCP 本机桥（Local Bridge）

基于 v0.9.3 的增量版本（8 个提交）：让「每个账号的主题/偏好/记忆/人设互不干扰」，并让服务器 AI 的「手」伸到员工本机。

### per-user 个性化（三阶段）
- **一期 偏好与事实按账号隔离**：条目带 userId（null=团队共享）；注入与 API 按人过滤；个人项仅本人可改删、共享项仅 admin；上限拆「共享 50 + 每人 50」；画像按人落 profiles/<uid>.md；MEMORY_ROOT 跟随 HESI_DATA_DIR（企业数据盘迁移/备份对记忆生效）。
- **二期 主题服务端 per-user + 会话 ownerId**：/api/settings/theme 按账号存取；前端切换主题即同步；会话创建记 ownerId，列表/回收站按归属过滤（无主共享 / 本人 / admin 全量）。
- **三期 个人人设覆盖层**：请求字段 > 个人覆盖 > 全局默认；/settings/profile 存取。

### MCP 本机桥（Local Bridge）
- **阶段 1** per-user 个人工作区 + 双向同步引擎（manifest/hash 冲突检测、.conflict 双份保留、穿越防御、2MB 上限）。
- **阶段 2** /ws/bridge 出站通道 + `hesi bridge` 本机桥：员工本机 WS **出站客户端**（零入站端口，防火墙/杀毒友好）；握手令牌+账号校验；30s 双向同步；断线退避重连。
- **阶段 3** local_terminal / local_file_read / local_file_write / local_app_launch 进 AI 工具链 + **三重闸**（角色 workspaces:write + 本人绑定按 req.user.id 路由 + 桥令牌/命令白名单）+ 审计。
- **默认关**（HESI_BRIDGE_ENABLED=1 + HESI_BRIDGE_TOKEN 启用），存量零行为变化。

### 运维与文档
- docs/governance/BRIDGE.md 部署 + 12 步测试清单（含虚拟机场景）+ 排查表。
- .env.example 桥配置段；知识库新增「权限与访问」「企业部署与文件同步」+ FAQ 扩至 13 条。

### 验证
- 全量测试 **1172 通过 / 0 失败**；lint 0 error 0 warning；4264 真实启动冒烟通过。

<a id="tag-v0.9.3"></a>

## [v0.9.3] — 2026-08-11

> 企业安全加固 + 运维能力 + 使用说明知识包

基于 v0.9.2-fix 继续演进的企业加固版本（14 个提交累积，mesh 频道 ACL 暂缓待设计定稿）。

### 安全加固（Phase1–Phase8）
- **Phase1 零风险速赢**：fs 路径白名单 Windows 大小写绕过修复；管理后台审计行 XSS 转义；`HESI_PERM_TIER_MAX` 服务端档位封顶（企业模式封顶 open 档）。
- **Phase2 chat 角色闸 + context 读写分离**：exec_terminal / write_file / session_write / execute_cli 按 workspaces:write 硬闸（viewer/guest 无法调用）；context 读操作降为读档。
- **Phase3 AI-exec 链式命令校验**：引号感知切分 `&&`/`;`/`|` 逐段校验，堵住链式绕过。
- **Phase4 调度器重试护栏**：失败上限 3 次移入 failed/，成功原子防重跑。
- **Phase6 bot 通道硬化**：bot 恒注入受限权限档 + 群消息默认只读 + per-sender 令牌桶/月度预算。
- **Phase7 browser/evaluate 企业默认关**：任意 JS 执行端点企业模式默认 403，可 `HESI_BROWSER_EVALUATE=1` 开启。
- **Phase8 P2 卫生**：日志脱敏扩展（Bearer/CLI 标志/键值对/URL userinfo）；12 处错误直出收敛为泛化响应；清死代码。

### 企业运营
- 补「最后一个活跃 admin 不可降级」护栏（防锁死）。
- 每日自动备份脚本 + 部署说明（Windows robocopy / Linux tar.gz，操作系统层调度）。
- browser/evaluate 403 中文提示（原因 + 开启方式）。
- Hesi 全功能口语化使用说明知识包（kb-bridge：6 篇文档 + 9 条 FAQ）。

### 验证
- 全量测试 **1147 通过 / 0 失败**；lint 0 error 0 warning；4264 真实启动冒烟通过。

<a id="tag-v0.9.2-fix"></a>

## [v0.9.2-fix] — 2026-08-11

> 安全加固（波次 1）+ 容量护栏（波次 2）

在 v0.9.2 之上补齐安全加固（波次1）与容量护栏（波次2）。全部经本机 4264 真实启服冒烟 + 全量回归（1123/1123 通过，0 失败，4 跳过）+ lint 0 error 验证。

### 波次1 · 安全加固（P0 / P1 / P2 共 6 项）
- **P0-1 跨用户终端 / Agent 劫持**：孤儿会话与标签打 `ownerId` + 重挂所有权校验；`agent-*` / `tab-*` / orchestrator `wfId` 三处顺序 ID 全换 `crypto.randomUUID()`。
- **P0-2 context 入站闸**：`context:get/query/snapshot/stats` 补 `wsCanWrite` 闸（只闸入站，不动 contextStore）。
- **P1-1 原子读写**：六处 JSON read-modify-write 改为 `storage.readJSON/writeJSON`（原子 `renameSync` + `.bak`）。
- **P1-2 MCP hub 写回**：`mcp/hub.connect` 成功路径改重读后再写（避免用陈旧快照覆盖）。
- **P2-1 数字员工归属**：`ownerId` + `unregister` owner 闸。
- **P2-2 定向广播**：新增 `broadcastTo(userId, data)`（仅 owner + admin），`de:task-*` 全部改定向，缺省退回全局广播。

### 波次2 · 容量护栏（C1–C4 + M-sec + P3）
- **C1 Agent 并发配额**：per-user（默认 4）+ 全局硬顶（默认 24），`userId` 透传链贯穿 `chat → registry → pool/agent`。
- **C2 / C4 PTY 会话配额**：per-user（默认 8）+ 全局（默认 40），孤儿按 `ownerId` 派生计入（零手动计数器，天然覆盖 C4），超限优雅拒。
- **C3 WS 连接护栏**：`maxPayload` 100MB 显式化；连接数超限发 `too-many-connections` + `ws.close(1013)`（per-user / 全局双闸，身份落定后才计 per-user）。
- **M-sec Token 日志脱敏**：`async-route` 错误日志对 URL 内 `?token=` 脱敏（新增 `redactSensitive`）。`open` 档 `isSafeCommand` 与 shell 元字符收敛按纪律交 P3 配置，未强行改代码。
- **P3 部署即效**：`lib/config` 集中 7 项容量 env 读取（默认全 > 现状）。

### 部署即效配置（可选，P3）
| 变量 | 默认 |
|---|---|
| `QCLI_MAX_AGENTS_PER_USER` | 4 |
| `QCLI_MAX_AGENTS_GLOBAL` | 24 |
| `QCLI_MAX_PTY_PER_USER` | 8 |
| `QCLI_MAX_PTY_GLOBAL` | 40 |
| `HESI_WS_MAX_CONNECTIONS_PER_USER` | 40 |
| `HESI_WS_MAX_CONNECTIONS` | 400 |
| `HESI_WS_MAX_PAYLOAD` | 104857600 (100MB) |

### 验证
- 全量 `node --test`：1123/1123 通过，0 失败，4 跳过。
- `eslint` 0 error（存量 warning 为无关死代码）。
- 本机 4264 真实启服冒烟通过：auth-gate 生效（401）、WS 握手成功；C3 集成测试在真实 server 验证连接超限 1013 拒 / 大帧拒。

### 提交
- `9922175` 安全与容量加固多批次落地（波次1）
- `9ecfc6b` 波次2 容量护栏 C1–C4 + M-sec + P3

<a id="tag-v0.9.2"></a>

## [v0.9.2] — 2026-08-11

> 透明登录 + 权限闸串扰修复(P0) + 协同乐观锁

Hesi v0.9.2 发布说明

本版本聚焦安全加固与权限模型收口，含 1 个 P0 架构缺陷修复。

### 核心修复
- **P0 权限闸串扰（mount-guard）**：修复 Express 前缀挂载导致「先注册路由器的闸吃掉后面全部 /api/* 请求」的串扰。新增 `lib/auth/mount-guard.js`，仅对 router 自身能处理的 method+path 跑闸门链，嵌套子路由器递归下钻。修复后 user 的 POST 不再误撞 CLI 的 `config:write`、viewer 的 GET 不再被 agent-install 拦成 403。
- **内部自调用鉴权**：进程内 AI 工具自调用改为仅凭 `x-hesi-internal` 随机令牌识别（role=user），与「机主/回环」判据解耦，对反代/非回环更健壮。
- **机主判据改请求来源 IP**：`loopbackOwner` / 设置令牌下发 / WS 鉴权统一改用 `isLoopbackRequest(req)`（来源 IP + 反代保护），解决 `HOST=0.0.0.0` 企业部署把机主当外人的死锁。

### 权限 / RBAC
- 全模式按 `rbac.can` 分级（已移除 local 短路）。四角色 admin > user > viewer > guest。
- 新增 `comms:read` / `comms:write`：mesh 通讯加权限闸，guest 拿不到 channelKey、viewer 只收不发。
- 403 响应补 `role` / `required` / `hint` 诊断字段；访客防越权闸钉死。

### 透明登录 & 设置令牌
- 退役 B1 自动令牌 -> 透明登录：回环自动 admin 免登录、非回环强制登录。
- 设置令牌三处可取：`data/setup-token.txt`（最可靠）/ 控制台带框输出 / 本机 login.html 自动填充；令牌落盘 0600、消费即删。

### 其他
- 协同编辑乐观锁（version 校验，冲突 409 前端提示刷新）。
- WebSocket 鉴权改读 `hesi_session` cookie + 来源 IP，修复打开即断线「重连中」。
- 多维表格新增删除出口。
- `tray.bat` / `start.bat` / `build-tray-exe.bat` 编码修复（纯 ASCII + CRLF + 无 BOM），消除 `The AT command has been deprecated` 报错。

### 验证
- 全量 `node --test` 1077/1077 全过；ESLint 全仓 0 error；真实服务 enterprise 冒烟 0 失败。

详见仓库提交 de6bb15。

<a id="tag-v0.9.1"></a>

## [v0.9.1] — 2026-08-10

> 企业模式加固 + 审批闭环 + 安全深查

本地优先的企业 AI 中枢。本版本在 v0.9.0 能力闭环基础上，补齐企业模式鉴权缺口、落地命令/连接器审批闭环，并完成一轮全面 bug 与冗余代码深查。

### 企业模式鉴权修复（阻断级）
- 修复 `requireAuth` 前缀误匹配导致企业模式 `/api/auth/login` 也被拦截、登录永远 401 的阻断 bug：将 `createAuthRouter()` 挂载点前移，仅鉴权路由本身不进 requireAuth 前缀。
- 修复企业模式「新建会话」栏消失：前端 `MemorySession` 此前无鉴权，未登录时 health 返回 401 → 侧栏隐藏。新增零依赖 `public/components/auth-gate.js` 登录浮层，登录后通过 `hesi_session` httpOnly Cookie 重探活，侧栏恢复；`local` 模式不受影响。

### 审批闭环（锁②：老板审批闸）
- 新增 `lib/approvals.js` + `routes/approvals.js`：命令写操作、连接器 onboard、`POST /api/memory/preferences/profile` 全局人设档写端点统一走审批队列。
- 新增审批独立页 `public/approvals.html` + `public/js/approvals.js`，样式并入 `users.css` 设计系统（外壳/按钮/空态与现有管理页统一）。
- 审批触发条件：`requireApproval===true`、`approvalPolicy==='all'`、或敏感主机写（`detectSensitiveHostWrite`）。

### 安全 / 文件系统收敛
- `routes/fs.js` 新增 `getFsRoots` / `isWithinRoots`，文件系统操作收敛到白名单根目录。
- `lib/token-guidance.js` + `server.js` 集成：token 使用引导与收敛提示。

### 全面深查修复
- `server.js` 重排 `if (!started)` 块缩进（编辑引入的混用空格，仅 cosmetic）。
- `auth-gate.js` 登录/退出成功后 `location.reload()`，修复管理页登录后受控数据不刷新。

### 新增规划文档
- `docs/planning/HESI-PERMISSION-MODEL.md`：统一权限模型（网络锁 / 实例锁 / 角色锁）设计说明。

### 验证
- 服务端文件 `node --check` 全部通过；新增 `test/fs-roots.test.js`（5）、`test/token-guidance.test.js`（4），全量测试通过。
- 企业模式演示实例（4265，admin/<本地测试密码>）实测：登录、会话栏、审批流均正常。
- 按发布纪律：改动经 维护者 在本地实测副本验证后推送。

### 待续（下版本）
- 锁①作者签发 license（未做）。
- 锁②分级审批。
- 细粒度 RBAC（P0-1）。

<a id="tag-v0.9.0"></a>

## [v0.9.0] — 2026-08-10

> 能力补全与加固

本地优先的企业 AI 中枢。本版本完成能力闭环（后端+前端，独立页免 build），并对侧栏 UX、权限模型与多个高危 bug 进行修复加固。

### 能力补全落地
- RBAC 四角色（admin / user / viewer / guest）+ 离职回收；仅 enterprise 模式强制，local 模式短路放行。
- 连接器 onboardFree 一键导入；人设持久化（默认人设档，逐字段覆盖模型：全局默认作基线、用户局部自定义覆盖）。
- Agnes 多平台尺寸/时长预设；Mesh×AI 协作空间独立页；表格看板 / 日历独立页。

### 侧栏与独立页重构
- 侧栏三分组：管理 / 协作 / 工具，顶部操作区压缩并横向排列，按钮高度统一 26px。
- 新增独立页设计系统 standalone-page.css（共享 .btn / .sa-nav），与首页风格统一：users / connectors / profile / workspace / tables 五页。

### 高危 bug 修复
- mcp/hub.js onboardFree 导入连接器时 entry 为 undefined，导致全部“开箱即用”连接器无法连接（高危）。已改为复用 importFromCache 正确解析 entry；隔离实测 47 个免授权连接器全部导入、0 个损坏。
- routes/auth.js 合并重复的 GET /users 死路由。
- routes/teams.js 修复 Mesh×AI 回退历史时重复发话。
- image-gen.js 修复 platformLabel 变量遮蔽导致的 TDZ 崩溃。
- 表格日历“今天”高亮由 UTC 改为本地时区，避免跨时区午夜差一天。

### 安全加固
- 全局默认人设档写端点（POST /api/memory/preferences/profile）加 config:write 角色闸：企业模式下仅 admin 可写（该档会被注入每一轮 system prompt），个人模式放行。
- lib/config.js 细化局域网（公司）部署配置配方（AUTH_MODE / HOST / 引导管理员 / 数据目录）。
- 审计日志轮转清理、各模块补充功能说明与 JSDoc。

### 待续
连接器“一键导入”等配置类写操作的统一权限方案，将结合 Hesi 整体上锁与权限分配模型在后续版本落地。

### 验证
- 全部服务端文件 node --check 通过；断点续跑隔离实测 17/17；onboardFree 隔离实测 47/0。
- 按发布纪律：改动经 维护者 在本地实测副本验证后推送。

<a id="tag-v0.8.9"></a>

## [v0.8.9] — 2026-08-10

> 代码质量审计修复（详见 docs/CODE-AUDIT-2026-08-09.html）

### 代码质量审计修复（详见 docs/CODE-AUDIT-2026-08-09.html）
- F1 插件市场路径穿越白名单校验
- F2 tier 服务端推导（只降不升）
- F3 build:lazy 接线 + 清旧 chunk
- F4 registrars 加函数/对象兼容层
- F5 server.js 全局错误中间件（异步异常兜底）
- F6 构建摘除 check:server 阻塞
- F8 connectors 最长前缀路由，消除下划线歧义导致的静默误路由
- F9 eslint 规则去重 + 新增 ESM(.mjs) 构建脚本安全 lint 块
- F10 strip-ansi 降级为 CJS 兼容版(^6)，修复 ERR_REQUIRE_ESM
- F12 eslint 规则去重（部分落地）
- N1 kb-bridge 端口探测 + 默认随机 token 鉴权
- N2 build-lazy 清旧产物

### 国际化 (i18n)
- 新增日语 (ja) 语言支持
- 语言切换支持 中 → EN → 日 三态循环
- 详见 docs/FIX-IMPACT-2026-08-09.html

### 说明
- 本次未包含独立页面（tools / plugin-plaza 等）i18n 改造，留待后续。
- 未改动服务端文案 / 连接器元数据国际化（D/E 档）。

<a id="tag-v0.8.8-fix"></a>

## [v0.8.8-fix] — 2026-08-09

> 质量门禁 + 工具生态 + 状态栏/聊天 UX + 新手引导精修

> 在 **v0.8.8**（企业知识库桥 KB-Bridge v1 + 便携 Node 随仓分发）之上的质量门禁与体验修复累积版。

### 质量门禁（Phase 0）
- **关键路径 XSS 治理**：收口 `workspace.js` / `bots.html` / `mermaid-templates.html` / `right-panel.js` 等残留未转义点，统一走 `escapeHtml`；聊天 / 搜索 / 笔记输出链路本就安全已确认。
- **前端构建稳定性**：新增 `scripts/build-bundle.mjs`——先构建到临时目录再 cp 回 `public/bundle.js`，规避 Windows 文件锁导致的裸 `Access denied`；`build:main` / `build:dev:main` 已改指该脚本。
- **测试套件修复**：修复完整套件固定 3 失败——`run-plan.test.mjs` 累计超时（根超时 30s→60s）+ `mcp-smoke.cjs` 重写为密封测试（自管 kb-server 依赖）。基线稳定 0 失败。

### 工具生态与跨会话记忆（P2 #40）
- **工具热重载闭环**：`toolRegistry` 新增 `unregister` / `onUnregister`，插件热重载时清理旧 aiTools，避免 `Tool already registered` 导致新 handler 永不生效。
- **跨会话显式偏好（Layer B）**：新增偏好系统（`lib/memory/preferences.js` + `routes/memory/preferences.js` + 前端「📌 偏好」Tab），偏好块注入 AI 系统提示（scope：general / style / workflow / tech / safety）。
- **静默 bug 修复**：`facts.js` 误用 `readJSON` 读 Markdown `profile.md`；`recall.js` 向量重排误拿 Promise 当向量（NaN）已改 `relevantAsync`。

### 状态栏与聊天 UX（P2 项5）
- **连接状态样式修复**：侧边栏 `degraded`（服务忙碌）补专属 amber 样式，与 connected / disconnected / error 形成一致状态色。
- **聊天区释放空间**：对话模式「日常开发 ▾」pill 从独立 mode-bar 行搬入 header 行内；按钮间距与对话气泡加宽（max-width 85%→95%，保留自动换行）。
- **新手引导气泡精修**：箭头锁定目标元素（精确指向）；⭐AI讨论 / ⚡自动执行 / 💬对话模式 / 📂全局工作空间 / ⚙️个性化设置 等气泡位置按实测微调；深度游新增「个性化设置」步骤。

### 工程
- 单文件反臃肿准则落地；清理遗留测试目录与空脚手架；`eslint` 0 error、全量 307 文件 `check:server` 通过。
- 版本号 `0.8.8` → `0.8.8-fix`。

---

完整变更见 [CHANGELOG.md](./CHANGELOG.md)。

<a id="tag-v0.8.8"></a>

## [v0.8.8] — 2026-08-09

> 企业知识库桥 (KB-Bridge) v1 + 便携 Node (v24.18.0)

### 企业知识库桥（KB-Bridge）v1

把「企业私有知识库」接进 Hesi：前端一键打开、AI 助手实时检索、MCP 连接器三种方式全通；便携 Node 运行时随仓分发，解压即跑。

#### 控制台入口
- 知识库桥按钮（📚 知识库桥）接入 Hesi 控制台，直接打开独立知识库检索页。
- 修复按钮点击无反应的根因（上一轮只改源码未重建 `public/bundle.js`，本次已重建并验证 8900 服务返回 200）。
- 空状态补详细使用说明（已加载包清单 / 使用步骤 / 可点击示例 / Hesi AI 联动提示）。
- 标题由「问企业知识库」改名为「Q企业知识库」。

#### AI 助手感知索引
- 内置 `kb_search` 工具，AI 对话时实时调用 KB-Bridge 的 BM25 检索，回答财税 / 行业问题时自动引用企业知识库。
- Hesi 不存索引、不重复抓取：运行时实时查询 KB-Bridge（`HESI_KB_BRIDGE_URL` 可覆盖地址），前端页地址由 `window.KB_BRIDGE_UI_URL` 覆盖。

#### 企业包即插即用
- 把符合 `pack.json` 规范的文件夹丢进 `kb-bridge/packs/` 即自动发现并建索引（`scanner.scanAll` 用 `readdirSync` 自动枚举）。
- 启动建索引，每 60s 自动 `engine.sync()` 同步；也可经 MCP `kb_sync` 手动触发。
- 对外暴露标准 MCP（SSE）连接器（`/mcp`：`GET` 建会话、`POST ?sessionId=` 收 JSON-RPC），任意 MCP 客户端可接入。

#### 质量
- 深度 bug 检查修复 6 处：
  1. `kbpack.js` 标签解析笔误（`orm:` 多余前缀）。
  2. `engine.status()` 重复 `packs` 键导致丢 `industry`，已改为 `packCount` 并补回字段。
  3. MCP `kb_sync` 异步结果被同步塞进 JSON-RPC，客户端拿到 `{}`；改为 `await engine.sync()` 返回真实索引统计。
  4. 同步轮询被 `sourcesDir` 存在性误门控，缺失目录时不触发；改为无条件轮询（`scanLocal` 对缺失目录优雅返回 `[]`）。
  5. `scanner.scanAll` 遇坏包整体崩溃；改为逐包 `try/catch` 跳过并告警。
  6. `server.serveStatic` 路径越界检查不严谨；改为 `=== webuiDir || startsWith(webuiDir + sep)`。
- 验证：`kb:test` 11/11、`kb:ci` 5/5、召回率 0.968、mcp-smoke 含 `kb_sync` 真实返回、`scanner` 健壮性单测通过。

#### 便携运行
- 仓库已内置便携 Node 运行时（v24.18.0，`node/` 目录），目标机无需预装 Node 即可 `npm run kb:serve`。

#### 发布后补丁（已含在 v0.8.8 tag 指向的提交 970720c）
- **修复便携 Node 启动报错 `Cannot find module '...\node\node_modules\npm\bin\npm-cli.js'`**：
  初版 `node/` 仅含 14 个顶层文件，缺失 Node 运行时自带的 `node/node_modules/npm` 与 `corepack`，
  导致 `tray.bat` 的依赖缺失自动安装（`node\npm.cmd install`）调用失败而无法启动。
  现已补齐 `npm`(1916 文件) + `corepack`(54 文件) 随仓分发，并增加 npm 完整性自检与清晰报错兜底。
  重新下载 Source ZIP 解压即跑，无需手动处理。

### 使用
```bash
# 启动 KB-Bridge（默认 8900 端口）
npm run kb:serve
# 浏览器打开 Hesi 控制台 → 点「📚 知识库桥」检索，或直接和 AI 聊企业财税 / 行业问题
```

### 升级方式
拉取最新后 `npm install && npm start`（Source ZIP 已自带 bundle 构建产物与便携 Node，解压即运行，无需重新 build）。

<a id="tag-v0.8.7-fix"></a>

## [v0.8.7-fix] — 2026-08-09

> Phase 1+2 工程重构（安全 / 健壮 / 可维护）

> 基于 v0.8.7，落地 Phase 1 + 2 工程重构（安全性 / 健壮性 / 可维护性）。行为层面默认零回归，仅在显式启用 token 后收紧远端鉴权。

### 安全性
- **M1 全局鉴权基线（`lib/auth-baseline`）**：远端客户端（非回环）访问 `/api` 必须携带 `QCLI_ACCESS_TOKEN`；`127.0.0.1` / `localhost` 回环地址豁免。未设置 token 时行为与旧版完全一致（零回归）。可用 `QCLI_PUBLIC_PATHS`（逗号分隔）放开白名单路径。
- **H3 XSS 结构防线**：收敛 3 处私有 `escapeHtml` 副本为 `public/escape.js` 单一规范源（`workspace.js` 经 `window.escapeHtml` 桥接复用）；新增离线 ESLint 规则 `hesi/no-unsafe-html`（warn 级），拦截未净化 `innerHTML` / `insertAdjacentHTML` 赋值，逐步清理存量风险。

### 健壮性
- **H1 消除事件循环阻塞**：系统监控启动 seed 与进程详情 / 终止等用户动作改用异步 `exec`，消除主线程瞬时卡顿（Windows 走 `taskkill`，Unix 走 `kill -0/-15/-9` 升级语义）。

### 可维护性 / 工程
- **H2 构建产物守卫**：CI 新增校验，确保 `public/bundle.js` 与 `public/lazy-chunks/` 与源码同步提交，杜绝陈旧 bundle 合入导致界面与逻辑脱节。
- **M3 统一分级日志层**：新增 `lib/logger.js`（后端）与 `public/lib/logger.js`（前端），支持 `HESI_LOG_LEVEL`（debug/info/warn/error）按命名空间分级输出；迁移 Plan / MCP 高噪声路径，默认仅保留关键信息。
- **M5 `window.QCLI` 收口起步**：新增 `public/lib/registry.js` 单一访问点 + 试点迁移，为后续全局收口铺垫（行为不变）。
- **`routes/index.js` 拆分**：gallery / capabilities / plugin-management 提取为独立子路由，降低单文件复杂度。

### 升级方式
拉取最新后 `npm install && npm start`（Source ZIP 已自带 bundle 构建产物，解压即运行，无需重新 build）。

<a id="tag-v0.8.7"></a>

## [v0.8.7] — 2026-08-08

> LLM 限流探测与自动切换 + UI 体验 + 技能

### LLM 限流探测与自动切换（quota）
- **限流探测 + 软限流退避（Phase1+3）**：后端轮询 quota 接口 / 解析 429 响应头，识别限流后按指数退避 + 抖动调度，避免硬失败。
- **自动切换备用 provider（Phase2）**：429 / 断连时自动漂移未限流冷备；`resolveWithFallback` 跳过已限流 / 排除列表中的 provider。
- **顶部栏限流倒计时 + 切换提示**：状态栏显示剩余限流时间（如 `⏳ 名 限流 0:42`）与「正在切换备用模型」提示。

### 状态栏常驻当前模型 + 悬停气泡（阶段一）
- 后端 `quota-state.js` 新增 `setActiveProvider` / `getActiveProvider` / `setActiveContext` / `getActiveContext`，`/api/quota-state` 返回 `{active, context, states}`。
- 前端常态 `🟢 模型名 · 模型`，悬停气泡显示模型 / 上下文 / 限流 / 剩余配额。

### UI / 体验
- **WS 延迟本机显示「服务忙碌」**：本机高延迟实为服务端主线程被占（非网络卡），改为显示「服务忙碌」避免数字焦虑，精确毫秒值移入 tooltip。
- 右侧栏「笔记」Tab 改名「阅读」（MD 文件阅读器入口更贴切）。

### 技能
- 摄入 personal-homepage 个人主页生成技能（规则 + 模板，22 文件，不搬 React 源码，避免依赖膨胀）。

### 工程整洁度
- release-notes 归位 + 根治测试临时目录泄漏；新增 `npm run cleanup` 脚本与 pretest 自动清理机制。

### 限流探测应急开关
- 设 `HESI_QUOTA_DETECT=off` 可关闭限流探测（不影响其他功能）。

### 升级方式
拉取最新后 `npm install && npm start`（Source ZIP 已自带 bundle 构建产物，解压即运行，无需重新 build）。

<a id="tag-v0.8.6"></a>

## [v0.8.6] — 2026-08-08

> 终端编码治本 + LOOP 韧性 + 文件名识别 + 死开关清理

终端编码治本 + LOOP 韧性 + 文件名识别鲁棒性 + 死开关清理。

### 核心修复：终端命令输出字节解码（Windows GBK→UTF-8 治本）
根治 `渲染.glb` 被误读为 `污染` 的编码管道断裂问题（根因：cmd CP936 → PTY 字节捕获 → 按 UTF-8 误解）。
- 新增 `lib/terminal-encoding.js`：`HESI_TERMINAL_DECODE`（auto/gbk/off）+ `process.platform==='win32'` 守卫，GBK 字节经 `TextDecoder('gbk')` 正确还原，合法 UTF-8/ASCII 零误伤。
- 三批次接入：`routes/tools.js`（批次A）、`routes/ai-tools/run-plan.js`（批次B 命令执行）、`ws/pty.js`（批次C headless 子进程路径，治本）。
- 应急开关：异常时设 `HESI_TERMINAL_DECODE=off` 即退回原行为，无需回滚代码。

### 文件名识别鲁棒性（治"渲染"→"污染"）
- 阶段1 术语钉死：lockedTerms 提示 LLM 原样引用专有名词/文件名。
- 阶段2 误写兜底：编辑距离 file-hint 纠正疑似误写。

### LOOP 执行增强
- 可观测性：P1 Plan 控制台 LOOP 状态条 + P2 聊天徽标（改为仅在真发生 LOOP 动作时按需显隐）。
- 韧性批次 A/B/C：非流式工具轮对齐流式 + 修 capToolRounds 伪造成功信号 + 语义 compact（默认关）。

### 清理
- 死开关清理：删除无消费方的 `HESI_MEMORY_EMBED_MODEL`（EMBED_MODEL_PATH）与 bot 平台占位字段（M2+ 未实现，设了静默无效）。

### 验证
- eslint 0 error；terminal-encoding 9/9 + plan-filename-robustness 8/8 + loop/plan 46/46 单测全过；check:server 通过。
- 端到端：运行服务 POST `/api/tools/exec` 跑 `dir`，stdout 正确含 `渲染.glb`，`污染` 零出现。

<a id="tag-v0.8.5-fix"></a>

## [v0.8.5-fix] — 2026-08-07

> 权限三档（Phase 0-6）+ 累积修复

基于 v0.8.5（19ce00d）的累积修复版本，单 commit 12d77f6，未引入破坏性变更。

### 权限三档（Phase 0-6）
- lib/permission-tier.js：上下文上限推导改为 min(窗口派生, 窗口封顶)；open 档 windowRatio 0.9 / maxHistoryTokens 400000
- 新增 lib/url-guard.js、mcp/security/capabilities.js、routes/permissions.js 及权限路由与测试
- 侧栏权限档位快捷按钮（public/index.html + permission-panel.js + boot.js 双向同步 localStorage）

### AI 通信 / 模型设置修复（参考 opencode / workbuddy 参数）
- lib/context-window.js：本地模型上下文兜底 32K → 128K（HESI_LOCAL_CONTEXT 可微调）；子串匹配 → 前缀匹配；补 gpt-4o 系列精确键
- routes/chat/stream-*.js + index.js：注入 LLM_TEMPERATURE（默认 0.7，推理模型 o-series/DeepSeek-R1/Anthropic thinking 跳过）；本地模型名回退（HESI_LOCAL_MODEL / local-model）

### 复查补漏（AI 助手链路一致性）
- 非流式 nonStreamingOpenAI / nonStreamingAnthropic 补齐温度守卫，对齐流式，避免推理模型 400
- 非流式补齐历史裁剪（trimHistory + capToolRounds），避免 Plan 执行器多轮上下文雪球
- 新增 / 更新权限、SSRF、上下文窗口相关测试

### 验证
- eslint 改动文件 0 error
- plan-agent-selection 66/66 全绿；全量 532 项 0 fail
- git fsck 无 missing / broken（仓库健康）

<a id="tag-v0.8.5"></a>

## [v0.8.5] — 2026-08-06

> 🔒 安全加固批次（审计必修项）

### 🔒 安全加固批次（审计必修项）
- **P0-1 鉴权补挂** · **P0-2 MCP 策略收紧** · **P0-3 XSS 面收敛** · **P0-4 SSRF 防护** · **P0-5 SVG 风险收敛**
- **P0-6 CSP 收紧**：CDN 白名单 7→1，mermaid 图表本地化（去除外部 CDN 依赖）
- **P1-4 TTL 失效** · **P1-5 重启计数护栏** · **P1-6 preset 循环防护** · **P1-9 堆栈脱敏**

### ✨ 新功能
- **AI 自动发现**：AI 可自动发现并调用 Hesi 一方功能（多维表格 / 内容工作区 / Agnes / Mesh），无需硬编码接线，LLM 通过工具清单动态调用
- **多维表格**：WS 实时广播（多端编辑即时同步）· 列排序 / 单字段筛选 / 多选批量 · AI Agent 扩展建表 / 改字段（带强制审批闸）· 附件字段上传 UI
- **Mesh 通讯**：channelKey 持久化 + keyId 版本化（重启后历史消息可解密）· 心跳 pong 响应
- **内容工作区**：实时列表同步 · 版本历史回滚 · 搜索分页
- **Obsidian 式文档编辑器**：块级所见即所得（点击段落内联编辑 / 点击空白续写 / 任务列表 checkbox / 源码模式切换 Ctrl+Shift+M）

### 🐛 修复
- 会话历史保留附件元数据（`normalizeMessage` 透传 `attachments`）
- Mesh 单测适配 channelKey key 环新结构（Phase 2A 回归修复）

### 📦 发布范围
- 共 **15 个 commit**：安全加固批次 + AI 自动发现 + 表格/Mesh/工作区增强 + Obsidian 编辑器 + 版本元数据（v0.8.4-fix → v0.8.5）
- 代码层全流程测试：ESLint 0 error；专项单测 29/29；全量套件 1267/1269（唯一失败为历史已知 run-plan 全量超时环境项，单文件复跑 23/23 通过）

<a id="tag-v0.8.4-fix"></a>

## [v0.8.4-fix] — 2026-08-06

> 安全加固 + run-plan 拆分

### 🔒 安全修复（4 项）

- **pty-policy 死代码**：删除从未被调用的 `checkInputLine()`——消除"普通模式拦截黑名单命令"的安全假象
- **env-filter 裸 `_KEY` 泄露**：补段边界匹配 `/(^|_)KEY(_|$)/i`——`DEEPSEEK_KEY` / `MOONSHOT_KEY` 等此前会从 `GET /api/settings/env` 泄露
- **限流回环全豁免** → `max×10` 高阈值：本机失控循环/泄漏也有封顶（正常 UX 不受影响）
- **finance.js `esc()` 补单引号转义**（4→5 字符，与 escape.js 口径统一，堵属性逃逸 XSS）

### 🔧 重构：run-plan.js 阶段 1 拆分

2093 行 → **1387 行（-34%）**，拆出 4 个纯函数模块（接口零变化，调用方零改动）：
- `plan-result.js` — 失败分类 / 错误行提取 / 验证解析
- `plan-store.js` — 状态持久化 IO（7 天 TTL 清理）
- `plan-policy.js` — **安全核心**（审批 / 拦截 / 敏感写入护栏 / 命令形态判定），从此可独立单测
- `plan-shell.js` — shell 能力打分择优 / WSL 路径转换 / Windows 命令重写

新增 **27 个单测用例**，安全逻辑覆盖从"不可测"变"逐条可测"。

### 🧹 清理

- 祛除 `get_stock_data` 死引用（后端无 `/stocks` 端点，工具必失败）
- 删除 `plugin-market.html` 死文件

### ✅ 质量

- 关键测试 57/57（mesh 12 + table-store 9 + env-filter 4 + rate-limiter 5 + plan 新模块 27）
- run-plan.test.mjs 23/23（单文件基线一致）；全量回归 460 tests 459 pass 0 fail
- eslint 0 error；check:server 272 通过

<a id="tag-v0.8.4"></a>

## [v0.8.4] — 2026-08-06

> 内容工作区 + Mesh 图文通讯

### 🆕 新增

#### 内容工作区（P0–P5 完整落地）
- **`/workspace` 工作区基座**：table / doc / deck 三类内容节点，统一 REST CRUD，侧边栏「🗂️ 内容工作区」入口
- **文档编辑器**：Markdown 左编辑右实时预览
- **Obsidian 三件套**：`[[wikilink]]` 双向链接可点击跳转 + 反向链接面板 + `#标签` 聚合 + 本地关系图（SVG 圆形布局）
- **知识库**：BM25 关键词搜索（真实 score）+ 勾选「语义」向量召回重排 + 一键重建索引
- **实时协作（P4）**：WS 中继（opt-in 确认、last-write-wins），断线重连自动重订阅
- **幻灯片（P5）**：结构化编辑器（标题+要点+3 模板）+ 零依赖 OOXML PPTX 导出

#### Mesh 通讯
- **图文发送**：🖼️ 选图 / **Ctrl+V 粘贴** / **拖拽** 三种入口；图片浏览器端压缩后 base64 内联进**加密 payload**（中继者看不到图）；待发预览、点击放大、发送时间

#### 其他
- 工作区 / 表格 / Mesh 三页空状态加使用说明卡

### 🔧 修复

#### Mesh（本次修复重点）
- **X25519 → ECDH P-256**：浏览器 WebCrypto 不支持 X25519，此前浏览器端 mesh 从未真正跑通过
- `/mesh-lib/crypto.js` 路由 404（路径少升一级）
- 签名串绑定 `from/fromX/to`（防改投/冒名）；离线队列 500 条上限；welcome 前发送兜底；解密失败留日志

#### 工作区 / 表格
- register ref 白名单校验，**堵 `../` 路径穿越**
- doc wikilink 首次加载全「未找到」修复 + 输入防抖
- deck 导出 PPTX 前自动保存（WYSIWYG）
- table-store 并发读写 per-id 串行化（杜绝互相覆盖）
- 表格实时更新不再打断 select/textarea 编辑
- 表格 AI 助手 LLM provider **fallback** + 具体错误提示
- PPTX 0 页导出自动补 1 页

#### 安全
- tables / workspace-nodes 路由挂 `requireToken`，与 `/api/workspace` 对齐

### ✅ 质量
- eslint 0 error；check:server 269 文件通过
- 单测：mesh-crypto 4/4、mesh-hub 8/8（含篡改拦截）、table-store 9/9
- 全量回归 421 pass / 0 fail

<a id="tag-v0.8.3-fix"></a>

## [v0.8.3-fix] — 2026-08-06

> Agnes 视频创作台能力补齐与修复

基于 v0.8.3 的补丁版，主要是 Agnes 视频创作台的能力补齐与若干修复（均为插件层改动，无破坏性变更）。

### 新增
- **Agnes 关键帧动画（keyframes）生成模式**：视频表单新增「生成模式」分段控件（文生视频 / 图生视频 / 关键帧动画）；关键帧模式下可上传 2–3 张有序图片，调用 Agnes Video V2.0 的 `mode:"keyframes"` + `extra_body.image` 数组，视频在各关键帧之间平滑过渡。任务卡片新增模式徽章，历史持久化剔除关键帧 base64 以节省配额。

### 修复
- **Agnes 视频帧数 400**：按分辨率 tier 修正最大帧数（1080p 上限 241，720p/480p=441），取消强制 8n+1；后端若仍要求会自动吸附重试。
- **视频队列满友好提示**：`video_queue_full`（503）改为提示「视频生成队列已满，请稍后重试」。
- **关键帧上传 UX**：修复多图上传后删除/排序按钮被透明 input 遮挡无法点击；API 实测仅接受 2–3 张，UI 上限/文案/校验同步修正。
- **Plan 自动执行路径越界**：白名单改为「运行目录 + 工作区目录(git 根) + 环境变量」，修复其他盘/F 盘副本测试被越界拦截。

### 校验
- `npm run lint` 0 errors；`node --check` 通过。

> 说明：本次为纯插件/前端修复与一项视频能力补强，可执行文件与既有配置不受影响。

<a id="tag-v0.8.3"></a>

## [v0.8.3] — 2026-08-05

> Agnes 视频上限放开 + 百炼/GLM/API Key 链接

### Agnes 视频生成上限放开
- 放开视频/故事板单次生成上限：帧数 `97 → 441`（须 8n+1，由 `snapFramesToValid()` 自动吸附并夹紧 [9,441]），补 60fps；分辨率选择器此前是死设置（不发宽高），现按 `VIDEO_RESOLUTION_SIZES` 真正发送 `width/height`（480p/720p/1080p）。30fps 下最大 ≈14.7s。

### 修复
- 修复 Agnes 创作台插件提交报 `413 PayloadTooLargeError`（`express.json` body limit 提至 50MB，可 `HESI_BODY_LIMIT` 覆盖）。
- 修复 Agnes 历史写入 localStorage 配额超限（新增 `AgnesStorage` 安全存储，历史全装 + 按保留期定期清理）。
- 修复 Agnes 视频任务**无限排队**（`startPolling` 参数 `taskId` 与 DOM helper 重名导致状态卡死）。

### LLM Provider（模型广场）
- 新增 **阿里云百炼（bailian）** provider：端点 `dashscope.aliyuncs.com/compatible-mode/v1`，独立 `DASHSCOPE_API_KEY`，与 `qwen` 同网关不同 key；国际站/北京专属版用 `HESI_LLM_BAILIAN_BASE_URL` 覆盖端点。
- 修复 **GLM 端点拼接 bug（P1 既存）**：`buildApiUrl` 旧规则对含路径的 baseUrl（如 GLM `.../api/paas/v4`）错误补 `/v1` 导致 404；现改为按 URL 路径判断，仅裸主机补 `/v1`。
- 所有卡片加「🔑 获取 API Key ↗」（云端）/「📖 官网文档 ↗」（本地）入口，仅允许 `http(s)`，`javascript:` 等协议被拦截防注入。
- 百炼卡片 `keyHint` 明确区分「模型服务 Key（新版 sk- 开头，旧版无前缀亦可）」与「阿里云 AccessKey（LTAI 开头，不能调模型）」；提示可走「➕ 添加自定义 Provider」填北京专属版域名。
- GitHub Models 已于 2026-07-30 全面退役，未接入（平替见 `.env.example`）。

### 样式
- 补齐 `.standalone-nav`/`.sn-link`/`.sn-sep`/`.sn-current` 样式，统一 `llm-providers.html` / `skills.html` 顶部面包屑导航字体风格。

### 说明
- 本版本包含此前累积未推送的 9 个 commit + 本发布文档，共 10 个 commit。
- 完整变更见仓库 `CHANGELOG.md`。

<a id="tag-v0.8.2-fix"></a>

## [v0.8.2-fix] — 2026-08-05

> 工作区文件索引 + 攒留 4 项修复

### 新增：工作区文件索引（AI 换目录后认识新文件）

换工作区后，AI 能「认识」新目录下的文件了（此前缺失的功能）。

- 新增 `lib/workspace-index.js`：BM25 检索复用 `lib/memory/index-store`（零依赖、本地离线），扫描文本类文件建索引，落盘 `data/workspace-index.json`（不入库）
- 触发：`POST /api/workspace` 成功后异步 fire-and-forget 重建；另有 `POST /api/workspace/index/rebuild` 手动重建、`GET /api/workspace/index` 查状态
- 复查补漏（同轮）：启动预热（服务启动即按持久化工作区建索引）、stale 自愈（索引过期自动重建不再静默返空）、索引缓存（按 mtime 缓存避免每轮对话重解析数 MB JSON）
- AI 注入：chat 路由按用户输入 BM25 检索 top-3 工作区文件，拼 `<workspace-files>` 参考块注入（non-fatal）
- 默认关闭、零硬编码：`HESI_WORKSPACE_INDEX=1` 才启用；上限/忽略列表全从 env 读；CLI（终端 cwd）维持现状

### 攒留修复（4 项）

- **fix(slash)**：父命令选中不再被清空——`/skill /cli /role` 正确进入二级菜单（此前表现像「取消」）；技能选中改为「标记留在输入框」`[技能：名称]`，先选技能再补内容一起发送，不再直接消失
- **chore(security)**：AI 执行策略改回 blocklist 模式 + 补 code-exec 拦截（node -e / python -c / bash -c 等）——此前 AI 误配 allowlist 仅 officecli 导致锁死；`.cli-q-policy.json` 验证 14/14
- **fix(workspace)**：全局工作区持久化——重启不再回默认（落盘 `data/workspace.json`，启动读盘恢复）
- **fix(workspace)**：修复工作区选择器显示 stale localStorage 旧值的问题（服务端为唯一事实源）
- **chore**：.gitignore 补漏（`$null` / aider 历史 / `.git-broken*` 灾备副本不再误入库）

### 验证

- eslint 0 error（3 个 warning 为既有代码）
- 相关单测 23/23 通过
- 工作区索引功能：双工作区 A/B 切换、stale 自愈、缓存命中、禁用开关返空均验证通过

<a id="tag-v0.8.2"></a>

## [v0.8.2] — 2026-08-05

> 附件修复 + 技能库管理 + Slash 命令菜单

### 附件读取修复（本地 LLM 路径）
- **AI 助手读不到附件（致命修复）**：无 API Key 分支（本地 LLM / LM Studio）在附件注入之前提前返回，附件从不进入模型视野。修复后有无 key 两条路径都覆盖，`/api/chat/tools` 路由也补齐注入。对照实验实锤：修复前模型报 "no attachment data"，修复后准确读出文件内容。

### 技能库管理
- **技能库独立页面**（左栏「🛠 技能库」）：技能列表 / 搜索 / 分类过滤 / 统计，支持激活、停用、删除、重新扫描；停用后不再注入 AI，删除经 overrides 持久化（重新扫描不复活）。
- **原生技能独立入口**（左栏「🪄 原生技能」）：原生 / 全部双 tab，直达 skills/builtin 内置技能。
- **builtin 目录形态 skill**：递归识别 &lt;dir&gt;/SKILL.md（WorkBuddy 约定），references/scripts 附件不单独成技能；修复重新扫描冲掉自定义技能的问题。
- 说明：启用 ≠ 全量注入，AI 每次仅按当前问题检索 top-2 注入摘要。

### Slash 命令菜单（opencode 风格）
- 聊天输入框 `/` 前缀触发命令菜单（浏览器环境 Ctrl+K 被劫持，`/` 是唯一零快捷键命令入口）。
- 一级命令：工具入口 / 技能 / CLI / 角色预设 / 系统动作；二级子项过滤（/skill、/cli、/role）。
- 键盘 ↑↓ / Enter / Tab / Esc + 鼠标点击均可操作；方向键滚动跟随；无候选不弹防误触。
- `/skill` 选中后完整技能指令作为消息前缀注入发送（绕过自动检索，用户精确指定）。

### 依赖安全
- npm audit fix：hono 4.12.27→4.13.0、fast-uri 3.1.4→3.1.5、ip-address 10.2.0→10.4.0（2026-07-31 ~ 08-03 新披露，非新引入依赖），现 0 漏洞。

---
完整明细见 CHANGELOG.md。

<a id="tag-v0.8.1"></a>

## [v0.8.1] — 2026-08-04

> 稳健基座版（审计修复 + 全局纠错）

v0.8.0-fix 之后的外部审查确认与全局细致纠错，目标：让 Hesi 成为「老板版 + 员工版」的稳健基座。Source code ZIP 自带构建产物（bundle.js + lazy-chunks 已入库），解压 `npm install && npm start` 即用，无需 build。

### 🔴 关键修复
1. **P0：`git stash create` 会毁掉整个仓库**（lib/plan-git.js）——实测 PortableGit 2.47.1 的 `git stash create` 报 "not a valid object" 且**删除 .git/HEAD**（Temp 与非 Temp 目录均复现）。高度怀疑是此前主仓库 .git 反复"被破坏"（refs/objects 丢失）的真实根因。已弃用 stash create，改为等价悬空 commit 手动构造（临时 GIT_INDEX_FILE + read-tree + add -u + write-tree + commit-tree），不碰用户 index/HEAD/refs，未跟踪文件永不入快照。
2. **P1：scheduler 单实例锁死锁**（lib/scheduler.js）——锁文件删除被环境层 safe-delete 拦截抛异常 + 锁残留 → plan 永远无法调度。改为进程内重入锁。
3. **P1：Windows 非法文件名**（lib/memory/storage.js）——sessionId `bot:qq:<chatId>` 含冒号导致 memory 落盘 ENOENT（QQ bot 场景必触发）。storage 层统一 sanitize 文件名（`<>:"/\|?*` → `_`）。

### 🛡️ 外部审查 3 残留问题修复
4. **主 Agent 跨页失同步**（discuss-controls.js）——subscribe 只更新伙伴不复位主 Agent，Plan 页改选择后聊天页主 Agent 残留旧值。
5. **PTY 写入无长度上限**（ws/message-dispatch.js）——terminal/agent 输入加类型校验 + 单次写入上限 256KB。
6. **/settings/import 结构校验弱**（routes/settings.js）——白名单清洗（字段/类型/长度/数量上限，未知字段剔除），脏 JSON 无法覆盖 CLI 注册表。

### 🧹 工程与测试
7. **roundtable-skins.js** 顶层 window 环境守卫（Node 单测可加载）。
8. **scripts/test.mjs** 测试运行器：串行执行消除并发随机失败 + e2e 不重复执行。
9. **全量测试 732/731/0 fail**（含 e2e）；check:server 258；eslint 0 error。

### ⚠️ 法务遗留（缓解未根治，见 THIRD-PARTY-LICENSES.md）
- edge-tts-universal（AGPL-3.0）：惰性加载 + 前端回落 Web Speech
- 授权待确认的第三方连接器：.npmignore 排除，不随包分发

<a id="tag-v0.8.0-fix"></a>

## [v0.8.0-fix] — 2026-08-04

> 模型本地/自定义 key 修复 + 微信/QQ bot 通讯修复 + 构建产物对齐

v0.8.0 发布后的集中修复版。覆盖「模型接入」与「通讯接入」两大块的实测问题，Source code ZIP 自带构建产物（bundle.js + lazy-chunks 已入库），解压 `npm install && npm start` 即用，无需 build。

### 🤖 模型接入（LLM Provider）
1. **本地/自定义 provider 无 key 判定**（核心修复）：llm-bridge / discuss / plan-routes / provider-health 统一改为「云端缺 key → 报错；**本地（lmstudio/ollama/vllm）与自定义端点（如 agnes 中转）→ 空 key 直接调**」——修复配置本地 LM Studio 时「自动执行 / AI 讨论」误报『未配置 API Key』。端到端实测：plan 生成成功、讨论流式启动、自定义端点 health=ok + PlanGen 3 步 plan 成功。
2. **模型广场「➕ 自定义 provider」入口**：_custom 存储 + 合并视图（getProviderDef/getAllDefs）+ add/update/remove + POST /api/llm-providers/custom + 前端卡片表单。
3. **模型广场加载失败修复**（addEventListener null）：自定义添加卡被通用绑定遍历 → 跳过 #llmp-custom-add 单独绑定。
4. **版本号统一**：package.json 0.7.0 → 0.8.0（AI 自检版本自动跟随）。

### 💬 通讯接入（微信 / QQ bot）
5. **微信 iLink 协议对齐（bot 收到消息不回复的根因）**：消息解析改用官方结构 `item_list[].text_item.text`（原 `m.text/m.content` 永远取空 → 消息被静默丢弃）；sendMessage 请求体重构为协议 `msg` 包装结构（含 to_user_id/client_id/context_token）；X-WECHAT-UIN 对齐 uint32→十进制字符串→base64；补 iLink-App-ClientVersion 头。
6. **通讯测试如实反映状态**：testConnection 读 bot-loop 实时状态（known/expired/lastError），不再发起与长轮询互斥的探测（getupdates 并发会被服务端挂起）；循环探测到过期 → 提示重新扫码。
7. **QQ 协议修复**：sendMessage 补 msg_type:0（官方必填）；eventToInbound 兼容官方 WS 事件 d 包裹结构。
8. **dispatch 内部转发补鉴权头**：REQUIRE_LOOPBACK=true 严格模式下不再 401 静默失败；dispatch 失败回传『⚠️ 处理失败』提示。
9. **QQ 未配置 fail-closed**：测试时直接提示扫码配置，不再携空凭证请求远端（原报 503）。

### 📦 构建产物
10. **lazy 产物对齐源码**：重建 lazy-bundle + chunk（M45GWU5V），删除孤儿 chunk（EO3GZ4H3）——Source code ZIP 资源不再 404。

### ✅ 验证
- 测试：llm-provider 36/36、bots 相关 31/31（含微信协议结构/QQ d 包裹回归）
- check:server 258、eslint 0 error
- 端到端：自动执行（LM Studio + agnes 自定义端点）plan 生成/执行/讨论全跑通

<a id="tag-v0.8.0"></a>

## [v0.8.0] — 2026-08-04

> 通讯接入A + 大模型接入统一模块 + hesi-switch 网关

**通讯软件接入（机器人模式）+ 大模型接入统一模块**，两大块一次性交付（18 commit，全经维护者实测）。

### 🔌 通讯接入 A（机器人模式）
- **QQ 机器人**：扫码连接（零依赖复刻官方协议 create_bind_task→poll_bind_result→AES-GCM 解密）+ WebSocket 网关收消息（op10→Identify→心跳→事件，断线自动重连）+ 断线指数退避
- **微信 bot**：iLink 扫码登录（ilinkai.weixin.qq.com）+ 长轮询收消息（35s 挂起 + context_token 回传）
- 通讯接入广场 `/bots.html`：平台卡片 / 📱 扫码配置 / 状态徽标 / 凭证脱敏（只留尾 4 位）
- 消息接收循环 `lib/bot-loop.js`：QQ WS + 微信长轮询，fail-closed，扫码确认自动重启
- 会话隔离：`bot:<平台>:<chatId>` 独立上下文 + 独立记忆

### 🤖 大模型接入统一模块（M0–M3）
- **12 家 provider 注册表**：OpenAI / Anthropic / DeepSeek / 千问 / GLM / Kimi / **OpenRouter / OpenCode Zen / NVIDIA NIM**（3 家免费额度）/ Ollama / LM Studio / vLLM
- 配置：env 优先 + data 文件覆盖（密钥不入库），旧 env 零配置迁移
- **角色路由**（Claude Code 式）：⭐默认服务 + 💬聊天 / 📋Plan / 🗣圆桌 / 🧠记忆 4 角色分工，请求级覆盖 > 角色 > 默认 > 自动，每请求单 provider 不冲突
- 健康探测 + 自动降级；模型服务广场 `/llm-providers.html`（侧边栏「🤖 模型服务」）
- 🔴 根治「web 端设置无法连通 bot」——浏览器 key 是私有存储，后端级配置才是全链路事实源

### 🧹 C 净化版（前端彻底去 Key）
- 浏览器不再存储/透传任何 API Key（双存储冲突归零，更安全）
- AI 设置表单瘦身（仅规划模型 + 推理强度），Key 统一到模型服务页配置
- 无 Key → 中文引导卡片指向「🤖 模型服务」
- 修复 model 优先级 bug（provider-config 默认模型曾覆盖规划/核查专用模型）

### 🔄 hesi-switch 插件（CC-Switch → Hesi 原生）
- 对外 **OpenAI 兼容网关**：Claude Code / Cline 等外部 Agent 直接调用 Hesi 模型池
- 复用 llm-provider（12 家 + 角色路由 + 自动降级），Node.js 实现零 Python 依赖
- 管理面板（Key 管理 + 用量统计）；全部插件卡片带「🔗 使用说明」入口

### 🐛 修复（两大模块完整核验 22 项 + 更早）
- **P1**：dispatch 拿不到 AI 回复（SSE 解析）、/api/bots/config 明文泄露、微信过期循环死掉、扫码后循环不启动
- **P1**：discuss/llm-bridge baseUrl 缺省打错端点（deepseek 打到 OpenAI 官方）
- 本地 provider 识别位置（配置 LM Studio 却探测 Ollama）；/models 拼接补 /v1
- 测试隔离：测试假数据不再污染真实配置

### ✅ 质量
- npm test 692+ pass（8 fail 全为既有环境性）、check:server 258 过、eslint 0 error
- 冒烟实测：**QQ 扫码链路真实连通官方**；**LM Studio 网关真实对话**（非流式 JSON + 流式 SSE 标准 OpenAI 格式）
- bundle.js/lazy-chunks 已入库，Source code 解压即跑（npm install && npm start）

<a id="tag-v0.7.9"></a>

## [v0.7.9] — 2026-08-04

> 12项审计bug全修 + 冗余清理 (0.7.x 收尾)

0.7.x 系列收尾版：全仓审计挖出的 12 项真实 bug 一次性全修 + 冗余清理。

### 🔴 安全
- **P1 鉴权绕过修复**：删除 Origin/Referer 自报头回环豁免，仅信真实 socket IP（此前远程攻击者伪造 `Origin: http://localhost` 即可绕过 QCLI_ACCESS_TOKEN 直达 /api/tools/exec）
- **P2 路径穿越**：tools safeResolve 补 path.sep 边界，堵兄弟目录前缀穿越（D:////work-secrets 这类越界）
- **P2 require 死链**：ws/message-dispatch policy:reload 的 ./mcp→../mcp（恢复热重载）

### 🟠 契约/逻辑
- **P2 事件名对齐**：plan-turn discussion-error→discuss-error（讨论阶段错误在 UI 重新可见）
- **P2 审批死锁**：plan-stream 审批 fetch 补 res.ok 检查（401/403 不再按钮永久禁用）
- **P3**：Promise.race 定时器 finally 清理 / discuss JSON.parse 双保护 / reloadPlugin kebab-case 校验

### 📄 配置/文档
- .env.example 补 QCLI_ACCESS_TOKEN / QCLI_TOKEN_REQUIRE_LOOPBACK / QCLI_CORS_ORIGINS / AGNES_API_KEY / TAVILY_API_KEY，删残留 STABILITY_API_KEY
- .gitignore 补 backup/ 单数规则（此前只有 backups/ 会误提交）
- HESI-EVALUATION.md 更新 exec 已挂 requireToken 现状

### 🧹 冗余清理
- 删 lib/browser-task.js 死代码骨架（git 跟踪 + 零引用 + 未完成）
- 删 .workbuddy/rescued-tests（已并入 test/）等残留

### ✅ 质量
- access-auth 11/11（+4 项 P1 伪造绕过回归）、tools-safepath 3/3（新增）
- check:server 242 全过、eslint 0 error
- 冒烟实测：伪造回环 Origin → 401 拒绝；真实 token → 执行成功

> 下载 Source code 后 `npm install && npm start` 即可运行（bundle 已入库，无需构建）。

<a id="tag-v0.7.8-fix"></a>

## [v0.7.8-fix] — 2026-08-04

> 端口统一 + bundle 入库，Source code 开箱即用

> 🔥 **重要更新**：本次把 `public/bundle.js` 与 `public/lazy-chunks/` 移出 `.gitignore` 并入库。**GitHub Release 的 Source code ZIP 现在自带构建产物**，下载解压后 `npm install && npm start` 即可运行，**无需 `npm run build`**——彻底解决 v0.7.7 / v0.7.8 用户下载后白屏的根因。

### 🐛 修复的真实问题（来自"整体检查"）

#### 🔴 P0 端口 3001 / 4264 分裂（默认部署内部 API 全打死端口）
- **根因**：`server.js` 默认监听 4264，但 5 处内部调用（internal-api / chat utils / browser scripts / browser helpers）兜底写死 3001。`process.env.PORT` 启动期从未被写回，默认部署下 `internal-api.js`（builtin AI 工具公共出口）连死端口；`isCLIQPageUrl` 永远返回 false → CDP 宿主页保护失效。
- **修复**：新增 `lib/port.js` 单一事实源 `getPort()` = `parseInt(PORT)||4264`，`syncPortToEnv()` 启动期同步 `process.env.PORT`；修 5 处兜底为 `getPort()` 调用。
- **你的环境实测**：未设 PORT → 当前实例内部调用实际在打 3001（潜伏 P0）；本修复让你不用改 .env 也默认安全。

#### 🔴 P0 `.env.example` 自相矛盾
- `PORT=3001`（第 5 行）却 `QCLI_API_URL=http://localhost:4264/api`（第 32 行），还残留 "QTerm" 旧名 → 照抄即 MCP 工具链开箱即断。
- **修复**：`PORT=4264`，清旧名，补 `HESI_LLM_BASE_URL` 文档。

#### 🟠 P1 CSP 端口写死
- `lib/csp.js:37 connectSrc` 写死 `127.0.0.1:4264` → 改 PORT 即 WS 被 CSP 拦截白屏。
- **修复**：动态拼接 + 补 IPv6 `[::1]`。

#### 🟡 P2 LM Studio 端口 1234 硬编码
- `routes/chat/index.js:640,821` 写死 `http://127.0.0.1:1234`，违反"LLM 地址 env 化"纪律。
- **修复**：改用 `process.env.HESI_LLM_BASE_URL`（默认 `http://localhost:11434` 适配 Ollama）；LM Studio 用户设 `HESI_LLM_BASE_URL=http://localhost:1234` 即可。

#### 🟢 P3 9222 字面量去重
- `self.js:85` 重复 `127.0.0.1:9222` → 引用 `helpers.DEFAULT_CDP_URL` 常量。

#### 配套清理
- `ws-handler.js createWSManager` 默认 3001 → 4264（lib/port 单一事实源）
- `mcp-server.js` 注释、`README.md` / `README_en.md` 默认端口 3001 → 4264
- 陈旧 "QTerm" 命名 → 全部改 "Hesi"

### 📦 安装与运行

```bash
# 下载 Source code（zip 或 tar.gz）后解压
npm install
npm start    # → http://localhost:4264
```

**无需 `npm run build`**——构建产物已在 Source code 中。

如需修改端口：

```bash
PORT=5000 npm start
```

### ⚠️ 升级提示

如果你之前的实例已设过 `PORT=3001`，升级到 v0.7.8-fix 后建议删除该设置，使用新默认 4264（或显式设 `PORT=4264`）。端口分裂根因已消除。

### 📊 改动统计

- 1 commit (`9f0c025`)
- 22 文件变更（+2474 / -27）
- 新增 `lib/port.js`（38 行）
- 7 个构建产物文件首次入库（bundle.js + lazy-bundle.js + 5 chunks）

完整差异：v0.7.8 → v0.7.8-fix

<a id="tag-v0.7.8"></a>

## [v0.7.8] — 2026-08-04

> 可视化打磨 + 两处交互修复。

可视化打磨 + 两处交互修复。

### 新增
- **P0a · MD 笔记抽屉**：右侧面板新增「📝 笔记」Tab（落在系统资源后、编排前）。安全读取白名单内的 `.md` 文件（Hesi 根 / `.workbuddy` / `data/memory`），支持面包屑逐级导航、手动路径跳转、返回键、可拖动 splitter（宽度持久化）。
- **P0b · Plan 实时 stdout 控制台**：聊天输入框上方勾选「⚡ 自动执行」触发 Plan 后，抽屉底部自动浮现可折叠控制台，实时连续输出 stdout 流（不再被 260px 折叠截断）、进度 pill、每步目标文案，结束约 6 秒自动最小化。

### 修复
- **圆桌围炉随主题变色**：此前圆桌在 `#mahjong-embed` 上把私有颜色别名硬编码成浅色值（注释明写"保证外观稳定不受主题影响"），与全局主题令牌不同名故切换主题时永不变色。现映射到全局令牌（`--bg-ground/--bg-surface/--border-default/--text-primary/--text-tertiary/--info`）并 tokenize 气泡/席位/弹窗等硬编码色，6 套主题全部跟随。
- **多 Agent 黑板拖拽不再黏住**：黑板面板是 iframe，拖拽伸缩边时鼠标移到 iframe 上被其吞掉 `mouseup` 导致拖拽卡死。现于拖拽期间插入全屏透明捕获层，强制事件留在父文档。
- **P0b 控制台挂载健壮性**：控制台挂载改用 `inputArea.parentNode` 作参考点（不再假设直接父子关系）；事件转发包 `try/catch`，控制台出错绝不连累步骤气泡。

### ⚠️ 关于构建产物（重要）
GitHub 的 "Source code" 压缩包**不含** `.gitignore` 排除的构建产物（`public/bundle.js`、`public/lazy-chunks/`），直接解压运行会白屏。本次 Release 已将以下文件作为**资产（Assets）附上**，请一并下载并放入项目 `public/` 目录：

- `public/bundle.js`
- `public/lazy-chunks/lazy-bundle.js`
- `public/lazy-chunks/chunk-*.js`

放入后按常规方式运行：
```bash
npm install
npm start          # 默认端口 4264（process.env.PORT 可覆盖）
```
然后浏览器打开 http://127.0.0.1:4264 （必须走 http 服务，`file://` 双击无效）。

<a id="tag-v0.7.7"></a>

## [v0.7.7] — 2026-08-04

> 核心新功能：钉住（Hesi 剪切板）

把终端里选中的内容一键存到本地「Hesi 剪切板」，方便在多条输出之间中转、整理与导出。

- **快速钉住入口**：终端选区浮动条 📌 + 输出片段面板 hover 图钉 📌，tooltip 统一为「将终端选中内容存至Hesi剪切板」
- **单条操作**：每条钉住支持 ✏ 改名（标题 + 标签）、📋 复制、✕ 删除
- **面板级操作（header）**：🗑 清除全部、⇅ 排序（按时间 / 来源 / 标题 × 正 / 倒序，6 态循环，每次点击都可见重排）、📥 导出全部（下载 .md 文件并复制到剪贴板，不再重复下载）
- **内联编辑器修复**：改名弹窗改为 body 级 fixed 定位，彻底解决被侧边栏裁剪、按钮点不到的问题；支持 ESC / 点击外部关闭
- 钉住数据仅存本地 IndexedDB，**不上传、不进 LLM 上下文**

### 工程改进
- **Bundle 懒加载重构**：`pin-report` 拆分到 lazy 分包，`bundle.js` / `lazy-chunks/` 加入 .gitignore 并退出索引，主包瘦身
- **主题色收敛 / 重复 UI 去重**：统一部分重复样式与组件
- **关键直测固化**：新增 reasoning-config / agnes-config 测试（双拓扑 / IPv6 / 预算钳制 / 写盘失败→500），共 16 子项全过

### 已知限制
- opencode 终端因自身 TUI 渲染，不响应 xterm 选区，故 pin 对 opencode 不生效（非 bug）
- 钉住内容不进 AI 上下文（与「发到对话」功能已按用户决策移除一致）

### 提交范围
`3d083e1` … `650942a`（共 16 个 commit，基于 v0.7.6）

<a id="tag-v0.7.6"></a>

## [v0.7.6] — 2026-08-03

> Qwen 推理强度双拓扑 + Agnes 设置/侧边栏修复 + 入口收敛

> 发布日期：2026-08-03
> 标签：`v0.7.6`（Latest 候选）
> 仓库：qiuqiukof-oss/Hesi

### 核心变更

#### 1. Qwen 推理强度双拓扑修复
**问题**：Agnes / 主应用里把 Qwen3 系列设为「深度」推理档时，旧实现向请求体塞了 `reasoning_effort`——该参数对 Qwen 系列**非法**，被 OpenAI 兼容后端（DashScope / vLLM / LM Studio）直接忽略，结果是「深度」档**伪生效**，本地部署甚至连思考都开不起来。

**修复**：
- 云端 Qwen（`dashscope.aliyuncs.com` 等）：请求体顶层注入 `enable_thinking: true/false` + `thinking_budget: N`。
- 本地 Qwen（`localhost` / `127.0.0.1` / `192.168.*` / `10.*` / `172.16-31.*` / `[::1]`）：用 `chat_template_kwargs` 包裹（llama.cpp / vLLM / LM Studio 的 OpenAI 兼容接口认的位置）。
- `thinking_budget` 受 `max_tokens - 1024` 夹断，本地默认 **8192** / 云端默认 **16000**，env `HESI_QWEN_THINKING_BUDGET_DEEP` 可覆盖。
- 修补 IPv6 回环边界：`http://[::1]:1234` 形式正确识别为本地，避免本地服务误走云端顶层格式而 400。
- 非 Qwen 推理模型（o-series / Claude / deepseek）逻辑**不受影响**。

#### 2. Agnes 设置持久化三处修复（均为真实 bug）
- **B（致命）**：「清除所有数据」按钮原用 `localStorage.clear()` 清空整个 origin，会误删主应用主题 `qcli-theme`、侧栏、隐藏 tab 等所有设置。改为仅定向删除 `agnes_*` 前缀的 5 个 key。
- **C（致命）**：后端 `saveConfig` 写盘失败被空 catch 吞掉、POST 仍返 `{ok:true}`。现改为写入失败回 500 并带错误体；前端保存失败弹「设置保存失败」toast。
- **A（体验）**：改了设置没点「保存设置」就刷新 / 关窗，之前毫无提示，易误以为不持久。新增脏标记 + `beforeunload` 弹「离开此页？」确认。

#### 3. Agnes 工作台丝滑
**根因**：Agnes 是 `window.open` 弹出的独立窗口，拖拽窗口边缘是浏览器原生行为、**不向页面派发 `pointer` 事件**，上一轮加的 `is-interacting` 守卫因此完全失效；真正卡的是 `.sidebar` 的 `backdrop-filter` 每帧重绘背后的 logo 脉冲 / spinner / 进度条 / 打字机动画。

**修复**（纯 CSS，不依赖 JS）：
- 彻底删除 Agnes 内全部 `backdrop-filter`（侧边栏 + toast + 设置/预览/提示词浮层），保留半透明实色玻璃底 + 边框。
- 新增 hover 抽屉：默认 72px 图标栏，鼠标移入 `width` + ease 平滑展开到 224px 显示文字标签；图标横排左对齐、文字淡入。去模糊后 width 动画成本极低、跟手。
- 侧边栏 `user-select: none` + `touch-action: none`，拖动不再误选中文字出现选择框。
- 清理失效的 `body.is-interacting` 守卫 CSS 段与 index.html 注入脚本（反臃肿）。
- 移动端 `@media (hover:none)` 禁用 hover 展开。

#### 4. Agnes 入口收敛（规避窄列冲突）
- Agnes 创作在「Tab 管理」中**默认隐藏**（`UIRegistry` 新增 `defaultHidden` 支持；用户仍可手动打开）。
- **工具箱新增「🎬 Agnes 创作台」独立页面卡片**，点击即全屏独立窗口打开 `/plugin-assets/agnes-ai/web/index.html`——从源头消除「窄右侧栏里嵌 Agnes 触发 hover 抽屉自动弹出」的冲突。

### 验证情况
- `npm run check:server` 242 文件全部通过；改动文件 eslint **0 error**。
- `buildReasoningParams` Node 直测 19 项全 PASS（Qwen 云/本地 deep→各自形态、off→各自形态、standard→null、o3/deepseek 不受影响、各网段/IPv6 判定）。
- 用户实测：Agnes 设置刷新不丢（此前为未点保存）、侧边栏拖拽不再黏滞、拖动无选择框。

### 升级后建议实测
1. 云端 Qwen 设「深度」/「关闭」档，确认思考真正生效 / 关闭。
2. 本地 Qwen（LM Studio / vLLM）设两档，确认生效且不 400（老版本后端若不支持 `chat_template_kwargs` 需反馈）。
3. 点「清除所有数据」后主应用主题保持、Agnes 历史清空。
4. 改设置不保存刷新 → 弹「离开此页？」。
5. 工具箱「Agnes 创作台」卡片打开独立窗口；右栏 Tab 管理默认不含 Agnes（手动可恢复）。

### 风险提示
- 本地老版本推理后端若不支持 `chat_template_kwargs`（如极旧的 vLLM / LM Studio），Qwen 深度档可能返回 400；如遇请反馈后端版本，可降级为顶层 `enable_thinking`。
- `data/plugin-data/agnes-ai/config.json` 含 Agnes API Key 明文，属 `.gitignore` 已忽略的 `data/` 目录，不会随本仓库推送泄露，但本机磁盘可读，注意本机安全。

<a id="tag-v0.7.5"></a>

## [v0.7.5] — 2026-08-03

> 全站主题跟随 + 持久化修复 + Agnes 拖拽卡顿修复

> 发布日期：2026-08-03
> 基础版本：v0.7.4-fix（e28586e）
> 包含提交：单次提交（基于 v0.7.4-fix 之上，push 后于 GitHub 查看）

### 核心功能

#### 1. 全站主题跟随（独立页面 + 插件页 + 持久化修复）
- **主题持久化修复（致命）**：`uiStore.getSavedTheme()` 旧实现只认 `light`/`dark`，把 `qcli-theme` 中的自定义主题 id（xuan / quiet / xuanye / cyber）回落成 `dark`；配合 `createStore.subscribe` 订阅即回写，导致**主应用加载瞬间把自定义主题覆盖成 dark** → 表现为主应用「设置主题后刷新即恢复默认」，且所有独立页面永远读不到自定义配色。改为经 `isValidTheme()` 保留完整 id，仅无值时按系统明暗回落。
- **独立页面跟随 6 主题**：新增零依赖注入器 `public/lib/standalone-theme.js`（同步写入 `data-theme`+`data-scheme` 到 `<html>`，并监听跨标签页 `storage` 事件实时跟随）。文档画廊 `gallery.html` 原是自包含配色页（未链 `theme.css`、私有变量只在 light/dark 定义、JS 把自定义 id 回落成明暗），现已补链 `theme.css` 并将私有变量别名映射到 Hesi 令牌、`getTheme()` 跟随完整 id；预算管理 / 图表模板 / 插件广场 / workbuddy 广场 / tools 等 token 驱动页自动跟随。
- **私有配色页（admin / blackboard / onboarding-guide / plugin-market）**：补链 `theme.css`，私有变量别名映射到 Hesi 令牌，删除旧 `light/dark` 覆盖块 → 6 主题全跟随。
- **Agnes 工作台跟随 + 拖拽卡顿修复**：`style.css` 显式映射 6 套 `[data-theme]`（含强调色与渐变，默认 `:root` 即暗色品牌）；`.sidebar`/`.settings-panel` 的 `backdrop-filter: blur(20px)` 降到 `blur(10px)`，并加 `body.is-interacting` 守卫（`pointerdown`/`resize` 期间临时关闭毛玻璃）→ 拖拽 / 缩放迟滞消除（黑板、围炉无 blur 故本就顺滑）。

#### 2. 多 Agent 黑板排版协调
- 标题色 `#3a4048`、角色标签 `#eef3fb`、日志分隔线 `#eef0f2` 三处硬编码改为 `var(--text-primary)` / `var(--bg-hover)` / `var(--border-subtle)`，随主题统一，消除「排版不协调」。

#### 3. CLI 关闭红字收敛（前序遗留，一并入版）
- `ws-router.js` 将 `[Process exited with code -1073741510]` 等退出红字收敛为中性提示，不再泄漏到其它已打开的 CLI 标签页导致轻微错位。

### 验证状态
- ESLint 改动文件 0 error；`npm run check:server` 242 文件通过；注入器 Node 模拟测试 PASS（`qcli-theme=cyber` → `data-theme=cyber/data-scheme=dark`；主应用切 `xuan` 经 `storage` 事件实时变 `xuan/light`）。
- 宿主机实测：主应用设主题后刷新保留；文档画廊 / 预算管理 / 图表模板 / 多 Agent 黑板 / 插件广场 / workbuddy 广场 / Agnes 均随宣纸·玄夜·深空整套换肤；Agnes 拖拽 / 缩放顺滑。

### 备注
- 本次为 v0.7.4-fix 之上的功能增强 + 致命持久化修复，按 v0.7.5 发布。

<a id="tag-v0.7.4-fix"></a>

## [v0.7.4-fix] — 2026-08-03

> 推理强度下拉 + 加固修复

> 发布日期：2026-08-03
> 基础版本：v0.7.4（126acaf）
> 包含提交：4335e01 → ffc9430（3 个）

### 核心功能

#### 1. 推理强度控制（L3，三档抽象）
- 新增独立下拉「推理强度」（AI 设置内，仅推理模型显示）：**关 / 标准 / 深度**。
- 与 L1 透传（推理过程可见）解耦：L1 控制"看不看得到推理流"，L3 控制"推理用多大力气"。
- 抽象档位按 provider 原生参数映射（`routes/chat/reasoning-config.js`）：
  - OpenAI o-series / DeepSeek-R1 → `reasoning_effort`
  - Qwen3 / 本地推理模型 → `enable_thinking`
  - Claude → `thinking.budget_tokens`（并关闭并行工具调用避免冲突）
- 非推理模型（gpt-4o / haiku 等）不显示开关、不注入任何推理参数。
- `HESI_REASONING_CONTROL=0` 可全局关闭该能力（兜底开关）。
- 前端 `public/lib/reasoning-config.js` 暴露 `window.QCLI.ReasoningConfig`，设置项持久化到 localStorage，切换模型/provider 时实时刷新可见性。

### 修复 / 打磨

#### 2. AI 完成态空行清理
- `chat-panel.js` 新增 `_collapseBlankLines`：回答完成后**连续 ≥3 个空行压成 1 行，≤2 个空行原样保留**，消除气泡顶部/段间大片空白。
- `chat.css` 收敛激进规则：由 `br+br{display:none}`（全压没）改为 `br+br+br{display:none}`，仅隐藏第 3 个及之后的连续换行，恰好保留 1 行空隙。
- 历史消息（`message-dom.js`）渲染后同样经过压缩，旧会话不再残留大段空白。

### 验证状态
- ESLint 改动文件 0 error；`npm run build:main` 成功；`bundle.js` 已重建。
- 宿主机实测：推理强度下拉对推理模型正确显示、选「深度」后思考更详尽/更慢；空行清理生效且不过度（段落间保留 1 行空隙）。

### 备注
- 本版本在 v0.7.4 之上的增量修复 + 推理强度能力，按 v0.7.4-fix 发布，不另立 v0.7.5 大版本号。

<a id="tag-v0.7.4"></a>

## [v0.7.4] — 2026-08-02

> 深度思考透传 + 工具内联折叠

> 发布日期：2026-08-02
> 基础版本：v0.7.3
> 包含提交：b4cbcc1 → 126acaf（7 个）

### 核心功能

#### 1. 深度思考检测 + 透传（L1）
- 后端 `stream-openai.js` 解析 `delta.reasoning_content`、`stream-anthropic.js` 解析 `thinking_delta`，按 chunk 透传 `type:'reasoning'` 事件（Anthropic 仅上游启用 extended-thinking 时下发）。
- 前端思考气泡内新增**可折叠灰色块「🧠 推理过程」**（默认折叠、可滚动、点击展开）；首个推理 chunk 到达时自动展开，并把标题从伪「🤔 深度思考中」切到真「🧠 推理中…」。
- **普通模型无 reasoning 事件 → 完全保持现状，无回归**。

#### 2. 工具调用改为随流内联折叠块
- 流式文本改为分段渲染：工具调用 `start` 时冻结当前文本段 → 在其后插入一个**内联折叠块** → 再开新段接后续文字。工具记录**精确落在触发它的那句话下方**。
- 内联块默认折叠为一行（`🔧 读取记忆 (memory_search) · 123ms ✓`），点开才展开结果预览（复用 `.tool-preview`，`textContent` 防 XSS）。
- **移除末尾 `--- 🔧 工具调用 (N)` 大段汇总 dump**，消除"输出完留大空白再总结"。
- `displayContent` 仍保留一份紧凑工具记录供刷新/历史回溯（不渲染进实时气泡）。
- plan / 讨论通道继续走旧面板列表兜底，普通对话轮不再残留"⏳ 等待工具调用…"空提示。

#### 3. 解除自检工具轮次硬帽
- `routes/chat/index.js` 移除早期为规避免费档 apihub 429 限流而加的 `isSelfCheck ? 6 : undefined` 特殊收紧。
- 现运行环境为本地 LLM / 自有 key，429 不再成立；`circuit-breaker.js` 的累计工具次数 + 15 分钟总超时仍是终极安全阀。
- 自检现在和普通对话一样最多 50 轮。

### 紧凑化修复（消除气泡内大片空白）
- `e46c5bc` 收紧思考气泡内联工具布局（flex gap → block，隐藏空面板）。
- `7ca3384` 修复 `.msg-bubble:has(.inline-tool)` flex gap 覆盖问题，进一步贴近 WorkBuddy 紧凑风格。
- `0156208` 消除文本段末尾空行导致的工具调用上方大空白（渲染前 trim 尾部空白 + 折叠空段/br）。
- `1552072` 完成态气泡剥离思考骨架（`.thinking-body/.footer/.header`），消除工具调用结束后的大片空白。
- `126acaf` 完成态把工具/推理合并折叠成一行摘要（`🔧 N 个工具调用 ▾` / `🧠 推理过程 ▾`），点开才看详情；进行态保持内联卡片展开样式不变。

### 验证状态
- `node --check` 全过；ESLint 改动文件 0 error；`check:server` 241 文件通过；`bundle.js` 已重建。
- 宿主机实测：推理灰块透传有效、工具内联块随流紧凑、完成态折叠摘要生效。

### 后续
- v0.7.5（待立项）：推理强度控制（L3），见 `.workbuddy/推理强度控制-执行方案.md`。

<a id="tag-v0.7.3"></a>

## [v0.7.3] — 2026-08-02

> Plan 步骤气泡化 + 思考流光 + 滚动小贴士

> 基于 `v0.7.2`，共 8 个 commit。全部经维护者宿主机实测通过。
> 关联设计文档：`.workbuddy/深度思考检测+透传-设计方案.md`（下个版本处理）

### 🫧 Plan 步骤并入对话时间线（P1 + P2）

- **P2 气泡视觉统一**（`4d71265`）：新增独立 `chat-bubble.css` 语义色条层，统一左右/系统气泡；
  去 3 处 JS 硬编码颜色（审批锁/错误头像/cwd chip）。
- **P1 步骤气泡化**（`e192ee4`）：「⚡ 自动执行」聚合卡片拆分为**顶部总览条**（i/N 进度 + 完成度填充）
  + **每步独立气泡**，与讨论/审批气泡共享同一时间线，消除"钉在原地/弹浮窗"的割裂感；
  拆出 `plan-step-bubble.js` 步骤状态机，autoReplan 追加步自动入列。

### 🐢 脚本路径误判修复（P3）

- **`2194057`**：`isPossibleCommand()` 现识别 `.sh/.bash/.bat/.cmd/.ps1` 裸路径 → 走 Track A 真执行
  （0 token、不进 LLM 工具循环）。实测 `/tmp/jwt-demo-verify/test.sh` 因无 shell 元字符且未命中
  `KNOWN_BASE`，原被误判为自然语言、走 Track B「Maximum tool call rounds reached」卡 279s；现已秒级完成。
  `plan-from-nl.js` 追加规则：调用脚本须写 `bash <path>`/`node <path>`，禁止裸路径。

### ✨ 思考/处理态观感

- **字幕流光**（`90f157c`）：`.thinking-title`/`.thinking-status`/运行步骤态加 text-clip 扫光
  （复用项目既有 og-shimmer 手法），不套流式正文；`prefers-reduced-motion` 下自动关闭。
- **状态条沉底 + 去冗余 Token 行**（`fc201a4`）：「深度思考中/生成回复中/✅ 完成」状态条从气泡顶部
  移到**底部**，流式内容增长时始终可见；移除每条消息末尾冗余的「— Tokens: …」行（会话级信息已由提示环统一展示）。
- **滚动小贴士**（`95e08f0` + `9f2873f` + `c437240`）：生成回复时底部状态条循环展示短提示，
  从 12 条扩到 31 条（功能用法 / 提示词技巧 / 注意要点三类）；并改为紧跟状态文字、不独占一行。

### 验证

- ESLint 改动文件 0 error（仅既有 warning）
- `npm run check:server` 241 文件语法通过
- `build:main` bundle 重建（~1005kb）
- 维护者宿主机实测：P1/P2/P3 三项功能 + 字幕流光 + 状态条沉底 + 滚动小贴士均通过

### 待下版本

- **深度思考（推理模型）检测 + 透传**：当前主聊链路丢弃 `reasoning_content`，推理模型思考流不可见；
  设计方案见 `.workbuddy/深度思考检测+透传-设计方案.md`（L1 透传 thinking 流 → L2 真标签 → L3 强度调节）。
- 整体美化版本（气泡再设计：头像圆圈 / 状态 pill / 审批闸内联按钮）待立项。

<a id="tag-v0.7.2"></a>

## [v0.7.2] — 2026-08-02

> 终止机制方案完整落地 + 全访问开关

### ✅ 终止机制方案（《协作工作流讨论与试实施方案》）五项全部落地并接入主流程

| 方案项 | 状态 | 落地 |
|--------|------|------|
| ① diverged → terminal | ✅ | run-plan 反思环：需人工介入场景不再 autoReplan 反复修订 |
| ② ReplanController 五信号 | ✅ | DONE/STALL/OSCILL/DRIFT/ESCALATE 纯函数，反思环每轮判定 + 12 测试 |
| ③ Verifier 盲审节点 | ✅ **接入** | `runDodVerification`：functional/quality 执行检查命令 + semantic evidence 路径存在性 → 二值判定 → delta list；缺失 → 强制 partial |
| ④ 探索型双轨收敛 | ✅ **接入** | `mode=exploration` → 不跑验收命令，explorationVerdict「下游可决策」判收敛（必需问题答满 + 来源可溯） |
| ⑤ DoD 模板库 | ✅ | docs/dod-templates/ 5 领域模板；plan schema 支持 dod/mode/questions 字段 |

**接线细节**：
- plan-schema `isMachineVerifiable` 允许探索型（questions）与 DoD（functional/quality）——不再被 gatePlan 拒收
- 确定性判定（`__dod__`/`__exploration__` 失败）强制 partial（不依赖 strictAcceptance）
- 新增 test/plan-dod-integration.test.mjs（4 fixture：dod 全过→done / 缺失→partial / quality 阈值 / 探索型答满与缺答）

### 🔓 「允许完全访问」开关（WorkBuddy 式）

- 「⚡ 自动执行」控件区新增显式开关，勾选后所有步骤直接执行、不再逐个弹审批
- 与「⚡ 始终允许」区别：**可随时取消勾选恢复审批**（无锁死隐患）；勾选变红提示高权限
- 后端 `requestApproval` 在 fullAccess=true 时直接通过（不挂起不弹气泡）

### 验证

- 全量测试 373 pass / 4 fail（4 个均为环境既有：msys 回收 / plan-git stash / roundtable-skins window）
- ESLint 0 error · 服务 HTTP 200

<a id="tag-v0.7.1-fix"></a>

## [v0.7.1-fix] — 2026-08-02

> 协作流收尾修复包

### 🛡️ 安全加固

- **审批闸确定性兜底**（不再依赖 LLM 自觉）：`plan-from-nl.js` 新增 DANGER_RE 危险操作检测（rm -r/-f / sed|perl -i / sort -o / curl|wget / git push|reset --hard|rebase / 写系统路径 / chmod 777|sudo / mkfs|format），sanitizePlan 命中即强制 requireApproval——修复 LLM 对复合命令（如 `if [ -f x ]; then sed -i ...`）漏标导致危险操作绕过审批
- **自动执行锁死 AI 助手**：执行方下拉不再加载外部 CLI Agent；后端外部 CLI 分支默认返回 skipped（仅 `HESI_PLAN_ALLOW_CLI_EXECUTOR=1` 显式放行）——opencode 等外部 agent 自主执行不受 Hesi 运行时拦截/审批闸约束，且每步启动 23-35s
- **讨论阶段 CLI Agent 禁止执行**：buildCliTask 提示词新增【重要约束】——讨论阶段不得执行任何修改文件系统的命令，只给观点与建议（实测 opencode 已遵守，只做只读检查）

### 🐛 循环与交互修复

- **移除协作流第 2 段「方案审查讨论」**：目标分析讨论收敛后不再强制再弹一轮（AI 自审方案 = 自证循环温床 + 每次再启动 opencode 23-35s）。链路收敛为 讨论→方案→执行→终止结论（单向不可逆）
- **审批气泡不渲染**：后端 sseEventName 把连字符转下划线（await-approval→await_approval），前端匹配连字符版本永不命中 → 气泡被丢弃。修复前端兼容两种写法
- **diverged → terminal**：需人工审批的 checkpoint / fatal 步骤不再 autoReplan 反复修订，直接终止并给明确原因

### 🏗️ P2 确定性模块（纯函数，零 LLM，独立可测）

- **Verifier 盲审节点**（lib/verifier.js）：输入白名单剥离 executorSummary/selfReport（盲审铁律），functional/semantic/quality 三层二值判定 + delta list + verdict，17 测试
- **探索型双轨收敛**（lib/exploration-verdict.js）：「下游可决策」判据，新问题只进 future-work 永不阻塞，答案必须带 source，7 测试
- **Reviewer**（lib/reviewer.js）：STALLED 时触发，质量门 + 漂移门 → CONTINUE/STOP/ESCALATE，8 测试
- **DoD 模板库**（docs/dod-templates/）：web-api / backend-service / cli-tool / refactor / exploration 5 个领域模板

> 注：P2 三个模块为独立纯函数库，尚未接入 run-plan 主流程（接线需扩展 plan schema 的 dod/questions 字段，下一步）。

### 验证

- 全量测试 369+（含新增 36 个 P1/P2 测试）· ESLint 0 error · 服务 HTTP 200
- 维护者实测确认：讨论阶段 opencode 只读不写、审批气泡正常弹出、命令真实生效（README 第一行替换成功，换行符保留，git diff 仅 1 行）

<a id="tag-v0.7.1"></a>

## [v0.7.1] — 2026-08-02

> 协作流终止机制 P0 + 界面修复包

### 🛑 协作工作流终止机制（P0 三件套，根治"循环停不下来"）

依据《协作工作流终止机制-实施计划》实施。核心洞察：**让干活的那个 LLM 同时当裁判，循环是必然的**——本次切断"自证"回路。

- **PlanBudget 冻结比对**：gatePlan 通过后冻结 acceptance hash + 预算副本，修订产出篡改验收/预算 → 判定篡改（ESCALATE 依据）
- **ReplanController 确定性收敛判断器**（新，纯函数零 LLM）：五信号 DONE / STALL（原地重复）/ OSCILL（A→B→A 震荡）/ DRIFT（计划漂移）/ ESCALATE（篡改或预算耗尽），滑动窗口 8 检测历史签名重现
- **run-plan 接入**：反思重规划环每轮调用 `decide()`，非 CONTINUE 即终止并记录 stopKind/stopReason（不再无限重试）
- **阶段分离**：执行失败不再回讨论（DISCUSS→EXECUTE→REPORT 单向不可逆），改输出确定性终止结论
- **测试**：replan-controller 12 fixture 必停断言（AAA→STALL / A→B→A→OSCILL / 漂移→DRIFT / 预算耗尽→ESCALATE / acceptance 篡改→ESCALATE 等）

实现中测试抓出 3 个真 bug 并修复（lastSig 一字段两用致 STALL 永不命中 / acceptancePassRate 单值误判 DONE / checkLoop 震荡破坏既有契约）。

### 🎨 界面修复

- **圆桌皮肤无法显示**：lazy-chunks/lazy-bundle.js 的 basename 恰为 `lazy-bundle.js` ∈ HASHED_BUNDLES → immutable 1 年缓存且 URL 无 hash → 浏览器永用旧版 → 皮肤修复全部失效。修复：HASHED_BUNDLES 改用完整相对路径，lazy-chunks/* 走 no-cache + 注入 ?v=hash
- **P2-6 批判者模板下拉显示 undefined**：safety/critic 模板误用 `name` 字段（其他模板用 `title`），listPresets 读 `p.title` → undefined。已统一为 title，模板下拉正常显示「红队安全审查（3 席）」「批判性审视（2 席）」

### 验证

- 全量测试 333 pass / 4 fail（4 个均为环境既有问题：msys 回收 6.6s / plan-git stash / roundtable-skins window，非本次引入）
- ESLint 0 error · 服务 HTTP 200

<a id="tag-v0.7.0-fix"></a>

## [v0.7.0-fix] — 2026-08-02

> 修复 & 优化包

v0.7.0 发布后的首个修复包：恢复 7 项被搁置的优化 + 修复一批实际使用中发现的问题。

### ✨ 恢复 7 项优化（此前暂存，现随本版重放）

- **P1-3 Scheduler**：常驻调度器，轮询 `data/pending-plans/` 自动执行排队 Plan
- **P1-4 数据膨胀治理**：plan-outputs 7 天 TTL 自动清理 + 步骤级断点续跑状态
- **P1-5 收敛度分数**：讨论收敛度纯计算指标（Jaccard 相似度 + CONVERGE 早停）
- **P2-6 批判者角色**：圆桌 preset 增加批判者视角
- **P2-7 浏览器隔离**：`withBrowserTask` 生命周期包装器
- **P2-8 集成测试**：HTTP 集成测试（含 WS 故障注入）
- **P2-9 前端 chunk**：lazy bundle ESM 代码分割（圆桌视图按需加载，~26KB chunk）

### 🐛 修复

- **CLI Agent 真实工作目录**：headless 路径（opencode `run`）此前默认落到用户目录
  （`HOME/USERPROFILE`）而非项目目录 —— 已通过进程 spawn cwd 注入根治，删除无效的 prompt cd 提示词
- **附件中文文件名乱码**：busboy 按 latin1 解码 multipart filename → UTF-8 无损转回
- **协作流"停不下来"前置修复**：业务级 error 事件不再触发 reader.cancel（独立页缓存问题一并解决）
- **预算管理独立页无法加载**：lazy-bundle 路径修正（`lazy-chunks/`）+ `type=module`
- **记忆面板误挂独立页**：mount 加宿主守卫（仅主应用页挂载）
- **记忆抽取静默失败**：extractFacts/compactIfNeeded 缺 baseUrl → 本地 LLM 用户 facts/画像永远为空 —— 已加 `HESI_LLM_BASE_URL` 兜底 + 显式传参
- **独立页 bundle 缓存**：budget.html 也走内容 hash 注入（此前 immutable 1 年缓存挡住所有前端修复）

### 🚀 增强

- **缓存命中 / 上下文占用圆环**：放大到 28px，并对 AI 讨论、自动执行生效（此前仅普通回复更新）
- **AI 讨论轮数**：新增「1 轮」选项；`[CONVERGE]` 早停门槛放宽到任何轮次（第 1 轮收敛即停）
- **圆桌皮肤 + CLI Agent 工作目录**：围炉圆桌皮肤修复、`_skins` 全局单例

### 验证

- 测试：discuss / plan-turn / 集成 全部通过（32+ 用例）
- ESLint 0 error
- 服务 HTTP 200，36 CLI 注册，Scheduler 已启用

<a id="tag-v0.7.0"></a>

## [v0.7.0] — 2026-08-02

> 全自动协作工作流

> 🎯 核心交付：AI 助手 + CLI Agent 多智能体协作——从讨论到交付，一条指令从头跑到底。

---

### 协作工作流（P6）

💬+⚡ 同时勾选 = 全自动闭环：

```
💬 AI 讨论（目标分析）→ 📋 总结 → 方案制定
→ 💬 AI 讨论（方案审查）→ 📋 总结 → 实施
→ 💬 AI 讨论（结果审核）→ 📋 总结 → 报告
```

- AI 助手与 CLI Agent 按回合讨论，checkpoint 步自动触发局部讨论
- 讨论结论注入 Plan 生成器，方案随讨论上下文动态修正
- 执行成功自动跳过审核；失败时一轮快速复盘
- 讨论轮数可通过 UI 控件自定义
- `plan-turn.js` 内建 2min 超时保护，讨论失败不阻塞 Plan 生成

### 审批闸对话化（P4-2）

- 审批不再弹 modal——改为**聊天线程内联气泡**（✅ 通过 / ⛔ 驳回）
- 共享审批登记表 `lib/plan-approval.js`，SSE 与 WS 两条链路统一
- HTTP 端点 `/api/plan/:execId/approve|reject` 契约不变

### plan-git 彻底去分支（P4-1 · 根治 P0 数据丢失）

- `snapshotStep` 改用 `git stash create`（悬空 commit，不切分支、不 `git add -A`、不碰工作树）
- `rollbackTo` 仅复原被跟踪文件，**未跟踪文件永不删除**
- `gcPlanBranches()` 一次性清理历史 `auto-*` 分支
- 跑 Plan 前不再需要 `git stash`——脏工作树安然无恙

### 命令型步骤真流式（P3）

- `execStepDirectly` 改为 `spawn` 异步 + 增量 `onChunk`
- 断开连接即杀子进程（`AbortSignal` → `SIGKILL`）
- 步骤输出逐字节流式推送到前端

### 错误栈保留 & 红色气泡（P4-3）

- 异常捕获附带 `e.stack`，前端红色错误气泡可展开堆栈
- 步骤卡片内也支持 `📋 查看堆栈` 展开

### 输出落盘（P4-4）

- 步骤产出写入 `data/plan-outputs/<execId>-<stepId>.log`
- plan/result JSON 摘要同目录
- `HESI_PLAN_OUTPUT_DIR` 可覆盖，默认 `data/plan-outputs`

### Plan 抽屉移除（P5/P7）

- 996 行的 `plan-drawer.js` 删除；📋 按钮消失
- 全部功能收敛到聊天对话框：讨论 / 执行 / 协作 / 审批 / 历史

### 新手引导

- 追加 ⚡ 协作工作流引导步骤
- AI 设置气泡重新定位

### 修复

- NL 生成器强制禁止 PowerShell 语法（讨论上下文不再污染 Plan）
- `sed` 定界符陷阱提示（路径含 `/` 时改用 `#` 或 `|`）
- AI讨论 + 自动执行不再互斥（三处互斥逻辑拆除）
- `scope_paths` 守卫正确拦截越界路径
- 历史列表字段映射修正

---

### 变更统计

- **86 文件**，+7.5k / -2.4k 行
- 测试全绿 · ESLint 0 error
- 简单实测以跑通

<a id="tag-v0.6.6"></a>

## [v0.6.6] — 2026-08-01

> AI 讨论面板 / CLI Agent 检测回归修复

### 修复（Regression Fix）
- **AI 讨论面板的 CLI Agent 检测失败**：圆桌/讨论控件在 `bundle.js` 同步升级 `<chat-panel>` 时触发 `connectedCallback`，而 `partner-store.js` 是 `index.html` 中后续的 `<script>` 标签，此刻 `window.PartnerStore` 仍为 `undefined`；原代码直接 `_noAgents = true` 永久退出，导致 AI 讨论面板永远显示「未安装 Agent · 点击安装」，而右侧抽屉（在 defer 的 `lazy-bundle.js` 中）正常。
  - 改为照 `chat-panel._initMemory()` 的成熟模式：用 `getPS()` 动态取 `PartnerStore`、不再捕获可能为 undefined 的闭包值，并以 30ms 短轮询（最多 5s）等待 `PartnerStore` 就绪后再装配渲染 + 订阅。
  - 修复文件：`public/components/chat/discuss-controls.js`，产物 `public/bundle.js`（经 `npm run build:main` 重建）。
  - 验证：`/api/agents` 返回 OpenCode `installed:true` 数据源正常；ESLint 0 error/0 warning。

### 顺带说明（非本次引入）
- v0.6.5 已包含：历史 Plan 面板 `flex-shrink:0` 根因修复、CLI Agent 注入 URL 端口动态化、AGENTS.md CLI-Q 遗留段清理。
- 传递依赖 `@hono/node-server` 解析为 2.0.12（父包范围 `^1.19.9 || ^2.0.5`，semver 合法），如需 pin 回 1.x 另议。

### 升级提示
- 直接拉取 `main` 分支或下载 Release 产物即可；服务默认端口 4264，离线运行。

<a id="tag-v0.6.5"></a>

## [v0.6.5] — 2026-08-01

> 聚焦「历史 Plan 面板可见性根因修复」与「CLI Agent 上下文注入的硬编码清除 + 遗…

聚焦「历史 Plan 面板可见性根因修复」与「CLI Agent 上下文注入的硬编码清除 + 遗留段清理」，均为低风险、高确定性的打磨。
### 🐞 出现 AI讨论无法选中CLI Agent bug，已在v0.6.6修复
### 🐞 修复

#### 历史 Plan 面板「点击无反应」——命中 flexbox 根因
- **现象**：点「📚 历史 Plan」滚动条动一下，但面板空白、列表不可见。
- **根因**：`.plan-embed-body` 是 `display:flex; flex-direction:column; overflow-y:auto` 的滚动容器；历史面板 `.pd-history` 带 `overflow:hidden` 且默认 `flex-shrink:1`。按 CSS 规范，flex 子项 `overflow!=visible` 时其 `min-height:auto` 解析为 **0**，内容溢出时被收缩算法压扁到 0 高度（实测 clientH:0、208px 内容被裁、仅剩 1px 边框）；此时 `scrollIntoView` 认为元素顶边已在视口内 → 拒绝滚动 → 表现为「滚动条到底了但什么都没有」。
- **修复**：`public/css/plan-drawer.css` 给 `.pd-history` 加 `flex-shrink:0`，面板恢复自然内容高（实测 210px），列表完整可见。
- 辅助：`_openHistory` 增加按钮 `.active` 高亮；`_openHistory` + `_loadHistory`（异步渲染后）双次 `scrollIntoView`，确保面板完整进入视口。

### 🔧 改进

#### 消除 CLI Agent 注入提示词的硬编码端口
- `lib/hesi-capabilities.js` 移除写死的 `url: 'http://127.0.0.1:4264'`，改为 `resolveHesiUrl()` 运行时读取 `process.env.PORT`（兜底 4264），与 `ensure-agent-config.js` / `server.js` 端口口径一致。修复了「用户改 PORT 后注入给 CLI Agent 的 URL 仍是错端口」的问题。

#### 清理 AGENTS.md 中 CLI-Q → Hesi 改名遗留段
- `lib/ensure-agent-config.js` 在写 Hesi 上下文段时，幂等移除改名前遗留的 `<!-- CLI-Q context ... -->` 段（无活写入者，不会拉锯；只删标记包裹部分，绝不碰用户内容）。消除每次会话约 1.5KB 的重复 token 与「你正运行在 X 中」自相矛盾。

### 📦 依赖
- 同步 `package-lock.json` 版本元数据；传递依赖 `@hono/node-server` 解析为 `2.0.12`（父包范围 `^1.19.9 || ^2.0.5`，语义化版本合法，即当前已运行/验证的状态）。

### ✅ 验证
- Plan B dry-run：`PORT=5000` 注入含 5000、无 4264 残留；无 PORT 兜底 4264。
- Plan A：生成器清理后 AGENTS.md 仅剩 Hesi 单段，CLAUDE.md 未受影响，二次运行幂等（「已是最新，跳过写入」）。
- 历史面板：浏览器（CDP）实测 `flex-shrink:0` 后面板 h:210、完全在视口内、列表正常渲染。
- ESLint 改动文件 0 error。

<a id="tag-v0.6.4"></a>

## [v0.6.4] — 2026-07-31

> v0.6.3 验收修复 + 讨论伙伴多选 + 安全整改

> 基线：v0.6.3（三大功能打磨完整）。本版为 v0.6.3 发布后的验收修复 + 两项体验增强 + 一次安全体检整改。
> 全部为 Bug 修复 / 体验打磨 / 安全加固，**无新增破坏性变更、无新增环境变量 gate**，升级平滑。
> 按「实测后上线」纪律：AI 全权实施 → 维护者多轮实测 → 通过后发布。

### 一、v0.6.3 验收实测缺陷修复（bed6756 + c9f32f0）

5 处真实实测缺陷：

- **历史接口瘦身**：`/api/plan/history` 外发 BM25 内部字段 `tf` → 加 `toView()` 投影，响应 112KB→36.8KB（−67%）。
- **历史状态三态**：状态改 `ok`/`fail`/`unknown`，旧记录 44/54 曾被误染红（`fail` 仅当确有错误）。
- **重试时间线可见性**：`renderAttempts` 单轮 fatal/修订异常被整块隐藏 → 仅 `kind=terminal` 才隐藏，其余显「🔎 执行诊断」。
- **autoReplan 超时提示**：LLM 超时误报「Plan 无法自动优化」→ 改为提示调大 `HESI_LLM_API_TIMEOUT_MS`（`llm-bridge` 导出 `LLM_BRIDGE_TIMEOUT_MS`）。
- **错误原因取真**：`summarizeAttemptReason` 取尾 3 行只剩 `}`/`Node.js v22.x` 噪声 → 新增 `pickErrorLines()` + 单测（7 条）。

### 二、讨论伙伴多选（ee767ac → f719bdc，含系列定位修复）

把 Plan 页「Partners」纯文本框升级为与聊天面板一致的**多选下拉**，并打通双边同步与持久化：

- **数据源复用**：Favorites + 已装 Agent CLI（与聊天「AI 讨论」同一份 `window.PartnerStore`）。
- **双边同步 + 持久化**：`partner-store.js`（localStorage `hesi-discuss-partners` + `storage` 跨标签 + `subscribe` 同页）；聊天面板 / Plan 页 / 抽屉共用、任一处改动实时同步。
- **LLM 字段持久化**：API Key / Provider / BaseURL / Model 输入即写回 `qcli-ai-*`，刷新不丢，与「设置 → AI」互通。
- **「点不出下拉」五连修**（根因为 CSS 定位上下文缺失 + 层叠上下文囚笼 + 全局选择器泄漏）：
  - `f719bdc` click handler 同步挂载（根治早于 `await` 的点击被吞）
  - `e5d737f`→`21a8dd4`→`41b2af7` 下拉从 `<details>` 搬出、`position: fixed` / 挂 `body` 顶层（最终弃用，回归普通 absolute）
  - `b12627d` **核心修复**：`.disc-partner-wrap` 补 `position: relative`，`top:calc(100%+4px)` 的 100% 不再退化相对整个视口（下拉此前被丢到屏幕外）。
  - `b7cfa8f`+`2cb8651` 右侧抽屉补齐同一套样式并**全部限定 `#plan-embed` 作用域**，修复聊天面板被全局选择器污染「修丢」。
  - `9f23118` 选项 `flex-direction: row`（左勾选框右 CLI 横向布局）。
- 下拉默认向下弹出，z-index 对齐聊天面板。

### 三、安全审计整改（f606993，对应 `AUDIT-REPORT.md` / `docs/FIX-RECORD-2026-07-31.md`）

维护者发起深度体检（发现 #1–23），落地 9 项修复 + 3 清理（最小改动、不改行为、不扩大范围）：

- **#1 崩溃修复**：`plan-routes.js` 的 `execId` 移出 TDZ（M3 前置讨论一触发即 `ReferenceError`）。
- **#2 敏感泄漏**：`env-filter.js` 升级为段边界正则，覆盖 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `QCLI_ACCESS_TOKEN` 等前缀式变量；`settings.js` 复用同一过滤。
- **#3 远程命令执行**：`access-auth.js` 的 `wsAllowed` 在 token 校验前增加 WS 握手 `Origin` 校验，阻断恶意网页经 `ws://127.0.0.1` 执行任意命令。
- **#4 XSS 转义**：`plan-view.js` / `plan-drawer.js` 的 `esc()` 升级 5 字符（`&` `<` `>` `"` `'`），封堵属性注入。
- **#5 圆桌 XSS**：`roundtable-view.js` CLI chip / 气泡 / 座席 / 自定义面板输入转义 + 新增 `sanitizeColor` 白名单（连带核查 `agent-avatars.js` 已转义）。
- **#6 产物重建**：`bundle`/`lazy-bundle` 重建，跨页同步代码进入产物。
- **#15 / #16 / #17 清理**：删除 `ws-router.js` 每条 WS 消息高频日志、`plan-view.js` 诊断日志、永不可达死代码分支。

> 遗留项 #7–14、#18–23（鉴权策略 / 设计层面，如内置鉴权方案、CSP 头、依赖审计）记录在 `FIX-RECORD` 文末，待决策，本版未动。

### 四、测试与质量（M5b）

- 全量 **715/0**（`.js` 463 + `.mjs` 252），ESLint 0 error。
- `npm run check:server`：228 文件语法通过。
- 新增/增强单测：`plan-attempt-reason.test.mjs`（7）、`plan-rag-*`、`plan-discuss-before`、`run-plan-retry` 等。

### 升级注意

- **无新增环境变量**。沿用 v0.6.3 的 `HESI_PLAN_*` 总表。
- 伙伴选择持久化于 `localStorage['hesi-discuss-partners']`；LLM 字段持久化于 `qcli-ai-*`，与「设置 → AI」互通。
- 历史 Plan 列表：Plan 页「📚 历史 Plan」标签，受 `HESI_PLAN_RAG_SINK` 控制。

### 商业化前置风险（红线，待处置）

- `edge-tts`（AGPL-3.0）与 `vendor/connectors` 中的第三方连接器（授权待确认）商业化前须处置。
- `vendor/connectors`（62 SaaS）禁止删减 / 瘦身 / `.gitignore`（离线导入必需）。

<a id="tag-v0.6.3"></a>

## [v0.6.3] — 2026-07-31

> 三大半吊子功能打磨完整（RAG 闭环 / 多角色讨论 / 自动重试）

> 基线：v0.6.2（Plan 执行稳定性 + 可配置化）。本版聚焦「v0.6.2+ 三功能从半吊子打磨到商业化级可用」：
> 执行记录可搜索（RAG 闭环）、多角色讨论方案再动手（生成前置）、干坏了自动重试（autoReplan 打磨）。
> 全部新默认行为均经 `HESI_PLAN_*` 环境变量 gate（**默认关闭/最低风险**），不干扰既有稳定链路。
> 按「实测后上线」纪律：每个里程碑独立 commit，AI 全权实施 → 维护者逐步实测 → 通过后发布。

### 模块 A：执行记录可搜索（RAG 闭环）

把原本「写入端有、读取端零调用」的空壳回流，打磨成端到端可用的检索与历史管理。

#### A1 检索服务 + 历史列表 UI（M1）
- 新增 `routes/ai-tools/plan-rag-recall.js`：`recallPlans(q, {topK, type:'plan'})`（BM25，带 title 加权与 `type` 过滤）、`listPlans({limit, offset, status})`、`deletePlan(ref)`、`clearPlans()`。
- 新增路由（均 gate by `HESI_PLAN_RAG_SINK !== '0'`）：
  - `GET /api/plan/history` → 历史列表（按 `updatedAt` 倒序）
  - `GET /api/plan/history/search?q=` → 关键词召回
  - `DELETE /api/plan/history/:ref` → 精确删除
- Plan 页 `public/plan.html` + `public/plan-view.js`（**原生加载、免 bundle 重建**）新增「📚 历史 Plan」标签：列表（标题/时间/状态/耗时）、搜索框、点击展开步骤与结论、`删除`/`重新执行`（回填 Plan JSON 到输入框）。

#### A2 回流增强 + 失败也回流（M1/M2）
- `routes/ai-tools/plan-rag-sink.js` 重构：
  - `buildPlanDocText` 扩展为结构化（执行元信息 + 每步 `action`+`status` + 产出）。
  - **稳定 ref**：优先 `plan.id`；缺失时回退 `plan:<content-hash(objective+steps)>`，更新而非新增、不互相覆盖。
  - **失败 Plan 默认也回流**（A3 决策：默认回流）：`sinkMode` 区分 ok/failed，受 `HESI_PLAN_RAG_SINK_FAILED`（默认 `1`）控制。
  - **上限截断**：单 doc text 超 4096 字符截断，防止撑爆索引 JSON（P-A2）。
  - **容量清理**：写入前检查容量，超限删最旧；上限受 `HESI_PLAN_INDEX_MAX`（默认 `500`）控制（P-A3/A5）。

#### A3 聊天召回 + 隐私闸（M2）
- `routes/chat/index.js` 新增分支：当 `HESI_PLAN_RAG_RECALL==='1'` 时，调用 `recallPlans(lastUserText, {topK:3})`，把命中摘要作为**独立 system block**（明确标注「历史执行记录」，不与记忆块混淆）注入；仅命中分数超过阈值时注入、不覆盖原记忆、失败静默跳过（P-A1/A7）。
- **默认 OFF**（决策：防污染）；仅 Plan 页列表可见，用户显式开启才进对话（P-A7）。

#### A4 隐私脱敏（M2）
- 新增 `redact(text)`：对 action 命令中的绝对路径用户段（`/home/xxx`、`/Users/xxx` 等）+ 高熵密钥模式（`sk-...`、明显 token）做轻量打码，受 `HESI_PLAN_RAG_REDACT`（默认 `1`）控制（P-A6/A7）。
- 只打码前缀与密钥，保留命令结构，提供关闭开关。

### 模块 B：多角色讨论方案再动手（生成前置）

把圆桌引擎从「仅用于 checkpoint 推导验收」接入「Plan 生成前置」，让用户能「先讨论再动手」。

#### B1 前置讨论链路（M3）
- `routes/ai-tools/plan-routes.js` `/execute` 新增：`discussBeforePlan`（bool）、`discussTemplateId`、`discussMode: 'auto'|'confirm'`（默认 `confirm`）、`discussMaxTurns`。
- 开启且 partners/template 存在时，先在 `generatePlanFromObjective` **之前**跑 `runRoundtable`，把 `summary+transcript` 作为 `discussionContext` 注入生成。
- **confirm 模式**（默认）：讨论结论经 WS 广播 `plan:discussion-result`，**暂停**生成，等用户点「据此生成 Plan」才继续；`auto` 则直接继续（B2 决策：默认 confirm，用户把关）。

#### B2 生成器注入讨论结论（M3）
- `generatePlanFromObjective(text, runtime, { discussionContext })`：在 userMsg 追加「【多角色讨论结论（仅供参考，须对齐原始目标）】…【原始目标】…请据此产出 Plan」。
- 讨论上下文过长截断（≤ 6KB，B3 防烧 token）。

#### B3 失败兜底与可追溯（M3）
- 讨论引擎无 key / 无 partner / 超时 → 自动降级为「直接生成 Plan」并提示，不阻断（B6）。
- 讨论 transcript 随 Plan 一起回流（模块 A 的 sink），历史回看「当时为什么这么定」（B5）。

### 模块 C：自动重试策略打磨（autoReplan）

把反思重规划环从「触发窄、轨迹不透明」打磨成可商用、可观测、可控熔断。

#### C1 失败分类（M4）
- `run-plan.js` 新增 `classifyFailure(stepResult)` → `retryable | fatal`。
  - **可重试**：`timeout` / `network` / `command-not-found` / 临时 `exit-nonzero` / `blocked`（运行时拦截/越界/禁用——可由修订转为合法命令）。
  - **不可重试（fatal）**：`permission` / `syntax` / 明确逻辑错误——直接 `rejected` + `fatalReason`，避免「假装修好」（P-C2）。
- 触发面扩大：除 `diverged`/占位符外，存在 `retryable` 失败 step 也进修订环（C1/C2）。

#### C2 重试上下文增强（M4）
- `revisePlan(prevPlan, prevResult, runtime, failureContext)` 新增第 4 参 `failureContext`：把「第几步失败、错误类型、最后输出」拼入 userMsg，让修订 LLM 有的放矢（C2）。

#### C3 可配置多级 + 封顶（M4）
- `maxRetries` 解析顺序：`body` > `plan` > `HESI_PLAN_MAX_RETRIES`（默认 `2`）> 旧默认 `1`；**封顶 5** 防失控（C3 决策：默认 2）。

#### C4 成本熔断 + 无进展早停（M4）
- 相邻两次修订 Plan 的 `steps` 结构签名（`planStepSig`）比对；连续两次相同视为无进展 → 早停 `rejected`（P-C1/C7）。

#### C5 轨迹透明（M4）
- 反思环构建 `attempts[]`（`{ n, planId, status, kind, reason, revised }`）。
- 前端 `plan-view.js` 新增 `renderAttempts(attempts)`：渲染「首次执行 / 第 N 次重试 · 状态 · 原因 · 已修订」时间线，消费 `result.attempts`（C5）。

#### C6 审批闸复用（M4）
- 同一 `runPlan`（同一 execId）内重试**复用**已审批步骤结论（`opts.approvedSteps` Set），不重复弹审批；仅首次/最终需人决（P-C4）。

#### 失败静默降级（全局原则）
- RAG / 讨论 / 重试任意一环失败，**绝不**阻断主流程（已有先例：`sinkPlanToIndex` 失败不影响执行）。

### 新增/增强测试（M5a）
- `test/plan-rag-sink.test.mjs`（增强）：稳定 ref（业务 id vs hash）、失败 Plan 默认回流（env 关闭验证）、脱敏、容量上限（实时 env）。
- `test/plan-rag-recall.test.mjs`（新增）：sink+listPlans 倒序、status 过滤、BM25 type 过滤召回、deletePlan、clearPlans。
- `test/plan-discuss-before.test.mjs`（新增）：`discussionContext` 注入「多角色讨论结论」块、无则不注入；`failureContext` 注入「上次执行失败详情」块、无则不注入。
- `test/run-plan-retry.test.mjs`（新增）：retryable 触发 autoReplan 成功+attempts 结构、fatal 不重试直接 rejected、无进展早停、C6 仅 1 次审批、maxRetries 封顶。

### 验证（M5b）
- 全量测试：`.mjs` + `.js` 套件跑通；ESLint 0 error。
- 预存独立测试债（与本版无关）：`compaction:169`（`degrades to keep-raw when LLM unavailable`）为 compaction 模块既有债，不在本版 scope；`run-plan.test.mjs` 含 20 个真实 git 集成测试（≈45s）属历史遗留耗时项，与本版改动无关。

### 升级注意（环境变量总览）
| 变量 | 默认 | 作用 |
|---|---|---|
| `HESI_PLAN_RAG_SINK` | `1`（开） | 总开关：回流 + 历史 API 是否启用 |
| `HESI_PLAN_RAG_SINK_FAILED` | `1` | 失败 Plan 是否也回流 |
| `HESI_PLAN_RAG_REDACT` | `1` | 回流内容脱敏（路径/密钥打码） |
| `HESI_PLAN_INDEX_MAX` | `500` | 索引容量上限（超出删最旧） |
| `HESI_PLAN_RAG_RECALL` | `0`（关） | 聊天召回历史 Plan（默认关，防污染） |
| `HESI_PLAN_MAX_RETRIES` | `2`（封顶 5） | 自动重试次数上限 |
| `HESI_PLAN_DISCUSS_MODE` | `confirm` | 前置讨论后：用户确认再生成 / 自动生成 |

- 历史 Plan 列表：Plan 页「📚 历史 Plan」标签，开箱即用（受 `HESI_PLAN_RAG_SINK` 控制）。
- 聊天召回历史：需显式 `HESI_PLAN_RAG_RECALL=1` 并重启。
- 前置讨论：Plan 页高级面板「🤝 先圆桌讨论方案」开关 + 模板下拉。

### 商业化前置风险（红线，待处置）
- `edge-tts`（AGPL-3.0）与 `vendor/connectors` 中的第三方连接器（授权待确认）仍按 合规红线：商业化前须处置。
- `vendor/connectors`（62 SaaS）禁止删减/瘦身/`.gitignore`（离线导入必需）。

<a id="tag-v0.6.2"></a>

## [v0.6.2] — 2026-07-31

> 低风险增强包（Plan 执行稳定性 + 可配置化）

> 基线：v0.6.1（Plan 执行全链路稳定）。本版为「低风险增强包」，无结构性变更，向后兼容。

### 核心变更

#### ① 审批超时支持 per-plan 配置（B4）
- `POST /api/plan/execute` 现在支持 `body.approvalTimeoutMs` 或 `plan.approvalTimeoutMs`，
  覆盖默认的 30 分钟审批闸超时。大型多步重构可单独调长，避免被误驳回。
- 回退链：`body.approvalTimeoutMs` → `plan.approvalTimeoutMs` → 路由工厂注入值 → 30min 默认。
- 向后兼容：不传任何值则行为与 v0.6.1 完全一致。

#### ② Workflow 并发限制可配置（B5）
- `MAX_WORKFLOWS`（默认 20）、`WF_TIMEOUT_MS`（默认 30min）从环境变量读取：
  - `HESI_MAX_WORKFLOWS`：最大并发工作流数
  - `HESI_WF_TIMEOUT_MS`：工作流总超时（毫秒）
- 去掉硬编码到具体部署环境的常量，符合「杜绝硬编码」原则；不设则保留原默认值。

#### ③ 清理 compaction 测试债（C6）
- `lib/memory/compaction.js` 的 `compactIfNeeded` 在 LLM 不可用（缺 Key/网络/超时）时改为
  **优雅降级为 keep-raw**（`{ degraded: true }`），不再抛出 `NO_API_KEY`。
- 修复了 `routes/chat/index.js:355` 在无 `.catch` 情况下 await 本函数时被 LLM 异常崩溃对话流的隐患。
- 验证：`test/memory-compaction.test.js` 全部通过（含 `degrades to keep-raw when LLM unavailable`）。

#### ④ 运行时逐工具强制拦截（A2 · 已存在功能，本版补测试覆盖与确认）
- v0.6.1 已实现并接线：`run-plan.js` 在 `runtimeIntercept` 开启时（fullAuto/env/显式 flag）对每个步骤命令
  经 `mcp/security/policy.evaluateAiExec` 进行 allowlist + destructive-deny 拦截（默认 blocklist 仅拦破坏性命令）。
- 本版确认该接线有效，并复用既有测试（`runtimeIntercept 开启：危险 action 被拦截 / 合法命令不被误拦 / 危险 acceptance 被拦截`）。

### 验证
- 全量测试：`.mjs` 227 通过 / 0 失败；`.js` 438 通过 / 0 失败。
- ESLint 0 error。
- 新增测试：`plan-routes.test.mjs` 的「body.approvalTimeoutMs 覆盖默认 30min」。

### 升级注意
- 无破坏性变更；审批闸/并发行为默认值不变。
- 如需调并发上限，设 `HESI_MAX_WORKFLOWS` / `HESI_WF_TIMEOUT_MS` 后重启服务。
- 如需按 Plan 调审批超时，提交 plan 时带 `approvalTimeoutMs` 字段。

### 附：本地模型（Plan 生成）兼容性修复（用户实测发现，本版一并修复）
> 适用范围：Plan 页面的「自然语言 → Plan 生成」走独立的 `lib/memory/llm-bridge` 通道（与聊天通道分离）。

#### ⑤ 超时从硬编码 120s 改为可配 + 重试（`38d7b9e`）
- **问题**：本地模型（Qwen3 等）生成 Plan 的长 JSON 常超 2 分钟，原硬编码 `AbortSignal.timeout(120000)` **无重试**直接抛 `The operation was aborted due to timeout`。
- **修复**：
  - 超时读 `HESI_LLM_API_TIMEOUT_MS`，默认 **300000（5 分钟）**，与聊天通道同环境变量。
  - 新增 `_fetchWithRetry`：仅对 `AbortError`（超时）/ `TypeError`（网络抖动）自动重试 **2 次**（指数退避 1s→2s），可用 `HESI_LLM_BRIDGE_RETRIES` 覆盖。

#### ⑥ 内容提取兼容推理模型（`7e31ea9`）
- **问题**：超时修复后 HTTP 200 成功，但 `_extractOpenAIContent` 提取不到文本（Qwen3 推理模型返回格式非标准）。
- **修复**：新增提取路径
  - `message.reasoning_content`（vLLM/llama.cpp 常用非标准字段）
  - content 数组中 `type: thinking/reasoning/thought` 块
  - 兜底：数组中任意含文本值的块
  - 全路径失败时记录完整响应结构诊断（`[LLMBridge]` 前缀日志）
  - 前端错误信息附带 `content` 类型（string/array/null）便于定位

#### 本地模型调优建议
- 若仍偶发超时：启动加 `HESI_LLM_API_TIMEOUT_MS=600000`（10 分钟）。
- 若报「模型返回空响应」：看 Hesi 终端 `[LLMBridge]` 诊断日志贴回，可进一步精确适配。

<a id="tag-v0.6.1"></a>

## [v0.6.1] — 2026-07-31

> 全自动 Phase 1 + Plan 执行全链路修复

### 核心新增
- **用自然语言描述目标即可生成 Plan**
  - 全自动执行器页面（`/plan.html`）新增「自然语言目标」输入框。填了目标就交给 AI 自动拆解成结构化、机器可验证的 Plan；留空则仍可手写 Plan JSON。
  - `POST /api/plan/execute` 支持 `body.objective`（字符串）。后端 `routes/ai-tools/plan-from-nl.js` 复用 `lib/memory/llm-bridge.complete`（openai / anthropic 通用），产出符合 `plan-schema` 的 plan，直接进入既有 `gatePlan → runPlan → 圆桌/过闸` 流水线，不改动执行引擎。
  - 兼容「高级」里的 API Key / Provider / BaseURL / Model / Partners，与手写 Plan 完全一致。
- **健壮的生成与降级**
  - 模型返回被 ```json 围栏包裹或夹带解释文字时，自动抽取 JSON。
  - plan 结构校验失败会自动带错误反馈重试一次；仍无效则返回明确错误（`code: GEN_INVALID` + 具体错误项）。
  - 缺 API Key / 模型未配置 / 模型调用失败 → 友好提示（`code: GEN_FAILED`），引导填 Key 或改手写 JSON。
- **测试**：新增 `test/plan-from-nl.test.mjs`（7 用例，注入 fake LLM caller 覆盖 正常生成 / 模型返回 null / 校验失败修复重试 / 修复后仍无效）。全量测试 146 绿 / 0 失败，eslint 0 error。

### 本轮补丁：Plan 执行全链路商用级打磨（v0.6.1 发布后修复）

针对实际部署中暴露的 Plan 执行问题，逐轮修复并验证：

- **占位符步骤不再假成功**：LLM（轻量 flash 模型）偶发返回空壳步骤（`goal=action="步骤 N"`），旧版静默标记为 done（假成功）。现改为返回 `error` + 明确诊断提示（模型不稳定/API 配置有误/网络截断）。
- **严格闸门 Fast Fail**：恢复备份版 `isMachineVerifiable` 严格逻辑——空/manual acceptance → `gatePlan` 立即拒收（不再进入「执行→错误→重试→错误」的慢循环）。`resolveCheckpoint` 无 roundtableFn 恢复严格阻塞。
- **heredoc 单行兼容**：`cat > file << 'EOF'content...EOF`（flash 模型常把 heredoc 内容输出在同一行）现在能正确匹配并用 Node.js `fs.writeFileSync` 原生写入，绕过 shell 依赖（PortableGit 缺 coreutils 也不怕）。
- **路径拦截去误判**：`_pathTokens` 恢复排除相对路径、保留绝对路径；`resolveProjectRelativePath` 简化仅处理 `/` 开头项目相对路径；`inScope` 双边盘符+分隔符归一化。
- **autoReplan 保留**：占位符检测自动启用 autoReplan（maxRetries=1）作为保护网，正常输出时 2 轮重试可恢复执行。
- **反思环修订失败明确化（内部 AI 检查报告问题2 修复）**：`revisePlanFn` 抛异常时不再返回误导性的 `partial`，而明确升级为 `rejected` + 原因「autoReplan 修订失败…」，避免用户误判为「部分成功」。
- **测试债清理**：`run-plan.test.mjs` 4 个遗留 fail（之前恢复严格闸门时断言未同步 + 被测试超时掩盖）已修正——checkpoint 无 roundtableFn → 整 plan `diverged`（退回需人补充 acceptance）；`_pathTokens` 排除相对路径 → 越界测试改用绝对路径。
- **验证**：`.mjs` 套件 226 通过 / 0 失败；`.js` 套件 436 通过 / 1 失败（仅 compaction 模块独立测试债，与 Plan 执行无关）；ESLint 0 error。

### 顺延（后续 P1 切片）
- 反思重规划环（受 PlanBudget 熔断后自动 replan）
- RAG 快照回流 index-store
- 运行时逐工具强制拦截（接 `mcp/security/policy.js`）

### 验证
- 启动后访问 `/plan.html`，在「自然语言目标」框输入目标并填写「高级」里的 API Key/模型，点「▶ 执行 plan」。
- 后端：`curl -X POST localhost:4264/api/plan/execute -H 'Content-Type: application/json' -d '{"objective":"在 README 顶部加构建状态章节","apiKey":"...","model":"gpt-4o"}'`

<a id="tag-v0.6.0"></a>

## [v0.6.0] — 2026-07-30

> 全自动 Phase 1 闭环 + Plan 执行修复 + 模块精简

### ✨ 新功能 / 改进

#### 全自动 Phase 1 四件套（②③④）
- **② 反思重规划环**（`plan-from-nl.js` `revisePlan`）：Plan 首跑 diverged/partial 时，自动基于执行结果修订并重试（`autoReplan` 开关，默认关闭，`maxRetries` 可配）
- **③ RAG 快照回流**（`plan-rag-sink.js`）：每次 Plan 执行完成自动回流到本地 index-store，聊天可召回历史 Plan
- **④ 运行时逐工具强制拦截**（接 `mcp/security/policy.evaluateAiExec`）：开启后每个步骤 action 经安全策略评估，危险命令被拦截为 `blocked`。默认关闭

#### Plan 执行器：双轨制修复（🔧 关键 Bug 修复）
- **根因**：LLM 生成的 Plan 步骤缺少 `agentId` → workflow manager 调用 `agentPool.start(undefined, ...)` → 注册表查不到 → 整步 FAILED → partial (0/1)
- **轨道 A — 直执模式**：`action` 是 shell 命令时（如 `echo`、`npm run build`、`mkdir`），绕过 agentPool 直接 `execSync` 执行。Windows 下优先 sh（Git Bash），降级 cmd
- **轨道 B — Agent 模式**：自然语言指令型步骤，自动从 CLI registry 取首个可用 Agent 作为 `defaultAgentId`
- **LLM Prompt 优化**：`plan-from-nl.js` SYSTEM_PROMPT 强烈建议生成 `type:"command"` + 具体 shell 命令，提高直执命中率
- 新增导出：`execStepDirectly()`、`shouldExecDirectly()`

#### Plan UI：聊天侧边抽屉（#plan-embed）
- 复用 Q.ChatAPI 同源 LLM 设置（与 AI 助手完全一致，不再有独立配置问题）
- 执行结果：状态卡片 + 反思概览 + 逐步详情（含 checkpoint/快照/输出）
- 错误提示优化：rejected/diverged 给出 💡 可操作建议
- 高级面板：API Key 自动填充（同源 fallback）

### 🗑️ 删除模块
- **stocks + quant**（15 文件）：股票分析 + 量化交易，scope-creep 清理
- **multimedia**（6 文件）：多媒体画廊/预览（`media.html`、`multi-media.js`、`media-preview.js`、`media.css`、`media-preview.css`），Agnes 已替代功能
- lazy-bundle 从 250.9kb → **210.5kb**

### 🔧 工程改进
- **check:server** glob 重构（`scripts/check-server.mjs`）：递归扫描 server `.js` 226 文件（原 40+）
- 前端 bundle 重建（`build:lazy`）

### 📊 测试 & 质量
- 全量 **157 测试通过**，0 失败
- ESLint **0 error**
- 新增冒烟验证：`execStepDirectly` / `shouldExecDirectly` / `planToWorkflowTasks(defaultAgentId)` 传导

### ⚠️ 已知限制
- 直执模式依赖 `sh`（Git Bash）或 Windows `cmd`；纯环境无 shell 时 Agent 型步骤仍需可用 Agent
- 反思重规划环 / 运行时拦截默认关闭（需显式开启避免回归）
- edge-tts AGPL-3.0 与第三方连接器授权残留风险（商业化前须处置）

<a id="tag-v0.5.9"></a>

## [v0.5.9] — 2026-07-30

> 打磨季开篇：去冗余、修 bug、为全自动铺路

> 打磨季开篇——去冗余、修 bug、为全自动铺路。全量 **139** 测试绿、lint 0 error。

本版本按「分阶段小发布」策略，先交付清理与稳定性底座；全自动 Phase 1（auto-Planner / 反思重规划环 / RAG 回流 / 运行时逐工具拦截）、圆桌画廊 UI、讨论衔接将在 **v0.6.0+** 陆续发布。

### 🧹 去冗余（Cleanup）

- **D1** 删除一次性 esbuild 运行时装配验证脚本 `scripts/verify-chat-panel-runtime.cjs`（README 无引用）。
- **D3** release-notes 治理：纳入正式稿 `release-notes-v0.5.8.md`；删除已被取代的 `release-notes-v0.5.7.md` 旧稿；`release-notes.md` 头部由 v0.5.3 更正为 v0.5.8。
- **D2 / D6（调研纠偏，未改动）**：`theme.css` 两处 `:root` 块实为互补增强层（变量名不重复），`public/orchestrator.js` 由 `main.js` 引用——均非死代码，保留。

### 🐛 Bug 修复（Fixes）

- **B4 圆桌 checkpoint 丢失前置上下文**：`runRoundtable` 解构未接收 `transcript`，`plan-routes` 又误包成数组，导致自动链路圆桌看不到上游讨论/摘要。改为将 `transcript` 归一化为字符串注入上下文，并补 `normalizeTranscript` 单测。
- **D4 右侧栏空指针**：`right-panel.js` 两处 `getTabs()[0]` 在注册表为空时崩溃，加空数组保护（与既有 `:706` 保护一致），重建 lazy bundle。

### 🔧 工程

- 版本号 `0.5.8 → 0.5.9`（原 v0.6.0 回挂为 0.5.x 收尾补丁）。

<a id="tag-v0.5.8"></a>

## [v0.5.8] — 2026-07-30

> 圆桌模板 + Plan 审批闸 + 阶段审查 + 产权就绪

> 圆桌模板 + Plan 执行审批闸 + 阶段审查机制 + 产权就绪。全量 **138** 测试绿、lint 0 error。

### 🗣️ P2.2 圆桌模板（Roundtable Presets）

预置 4 套协作模板，一键注入圆桌，省去每次手工搭席位 / 写协议：

- **hearth**（围炉闲聊）：轻松多人自由讨论，host 引导收束。
- **pair**（双人辩论）：正反两方固定席位，host 控制轮次与总结。
- **review**（代码 / 方案评审）：评审者 + 作者 + 观察员，结构化给结论。
- **debate**（正式辩论）：立论 → 质询 → 结辩，host 按赛制推进。

实现：模板含 `personas` + `protocol`，经 `runDiscussion → runRoundtable → runCliTurn → buildCliTask` 注入 CLI 任务提示词；前端 `roundtable-view.js` 新增模板下拉，异步拉取详情后填充席位与协议。新增 `GET /api/roundtable/templates` 与 `GET /api/roundtable/templates/:id`。

### 🚦 P2.6 Plan 执行审批闸（Approval Gate）

关键步骤可设 `requireApproval: true`，执行器遇到即**暂停**并广播 WebSocket 事件 `plan:await-approval`，前端弹出闸门卡片，人工 **Approve / Reject** 后才继续；30 分钟超时自动驳回进入回滚反思。

- 后端：`run-plan` 闭环在审批步挂起轮询；`POST /api/plan/:execId/approve`、`/reject` 端点驱动恢复。
- 前端：plan 查看器内闸门卡片 + 状态联动。
- 无浏览器也能验：新增 `scripts/smoke-plan-approval.mjs`（连 `ws://127.0.0.1:3000`，可选 `HESI_SMOKE_URL` 覆盖），自动跑「触发 → 等审批 → 批准 → 校验」全流程。

### 📊 P0.5 阶段审查机制（Audit Acceptance）

新增 plan 验收清单对账脚本 `plans/audit-acceptance.js` + 命令 `plans:audit`，把「计划承诺」与「实际落地」逐条对账，输出已落实 / 未落实 / 待核 / ✅ / 排除目录等结论，支持 `--strict` 模式。配套 6 个单测（用 `PLAN_AUDIT_DIR` 隔离）。

### 🪟 P0.1 应用层 P3（首屏可观测 + 错误边界）

- 首屏 `first-paint` 埋点，量化启动到可交互耗时。
- 全局 UI 错误边界（error-boundary），单点组件崩溃不再拖垮整页。
- onboarding 引导逻辑抽出纯函数，配套 8 个单测。

### 🧭 新手指南：接入你的大模型（气泡）

在「新手指南」coachmark 流程中新增一步，指向右上角 🤖 **AI 设置**，引导新人：
- 粘贴云端 API Key，或填本地 `Base URL`（Ollama 用 `http://localhost:11434/v1`）；
- 也可直接设环境变量 `OPENAI_API_KEY`。

（早期误放到 AI 设置弹窗内、又误做成欢迎幻灯片整页，均已撤回，最终落在「新手指南」气泡，符合引导新人「如何加自己的大模型」的初衷。）

### 🔌 Agnes 插件设置持久化修复

修复 Agnes 插件 API Key / 模型 / 温度等设置**重启即丢失**：
- `GET /api/plugins/agnes-ai/config` 原只回打码 key → 现回真实 key + 6 个偏好字段；
- `POST` 原只存 key + base_url → 现全量持久化到 `data/plugin-data/agnes-ai/config.json`；
- 新增 `DELETE /api/plugins/agnes-ai/config` 一键清空。配套 5 个单测（`AGNES_CONFIG_DIR` 隔离）。

### ⚖️ 商业化产权就绪（IP-audit）

- 为约 588 个原创源文件幂等加入 `Copyright (c) 2026 qiuqiukof-oss / MIT` 标准版权头（保留 shebang；排除 node_modules / 生成产物 / data / .workbuddy 及第三方派生连接器）。
- `LICENSE` 版权署名由 `Hesi Contributors` 改为 **qiuqiukof-oss**（MIT 不变）。
- 新增三份法务文档（公开透明，如实披露残留风险）：
  - `AUDIT-REPORT.md`：全仓侵权 / 产权审计结论与局限；
  - `DEVELOPMENT-PROVENANCE.md`：权属主张 + 「人类主导 + AI 辅助」著作权依据 + git 证据；
  - `THIRD-PARTY-LICENSES.md`：依赖与 vendor 第三方许可索引。
- ⚠️ 审计如实标注两项需人工 / 法务决策的残留风险：**edge-tts-universal（AGPL-3.0，运行时硬依赖）** 与 **某个第三方连接器内的坐标文件（第三方专有，疑似未授权）**。商业化前须处置（替换 / 获权），详见上述文档「商业化前清单」。

### 🗑️ 顺延 / 放弃

- ❌ **P2.3 拖拽编排**：放弃——最重，撞「反臃肿」红线（DAG 看板 / 运行能力已在 `orchestrator.js` 具备，仅缺拖拽编辑器）。
- ❌ **P2.4 离线 LLM 向导**：放弃——`base_url` 自定义已可用，缺的只是 ollama 一键安装向导（非阻塞）。
- ⏭️ **ai-collab-cli Phase 0**：顺延 0.6.x。
- ⏭️ **全自动 Phase 1（auto-Planner / 反思重规划环 / RAG 快照回流 / 运行时逐工具拦截）**：顺延 0.6.x。

### ✅ 质量

- 全量测试 **138** 绿（服务端 + 前端 ESM），0 失败
- `eslint` 0 error
- 新增 / 修正单测：P0.5 审计 6 例、Agnes 配置 5 例、P2.6 冒烟脚本、onboarding 8 例

### 自测要点

1. 圆桌：选模板下拉 → 一键注入席位 + 协议 → 开聊。
2. Plan 审批闸：写含 `requireApproval:true` 步的 plan → 执行到该步停 → 前端闸门 Approve → 继续；或跑 `node scripts/smoke-plan-approval.mjs` 免浏览器验证。
3. 新手指南：左栏 🚀 → 找到「接入你的大模型」气泡 → 按提示开 🤖 设置填 key / base_url。
4. Agnes：填 API Key + 模型 + 温度 → 保存 → 重启 Hesi → 设置仍在；「清空」可一键抹除。
5. 产权：仓库根目录新增 `AUDIT-REPORT.md` / `DEVELOPMENT-PROVENANCE.md` / `THIRD-PARTY-LICENSES.md`，源文件头部见版权声明。

<a id="tag-v0.5.7"></a>

## [v0.5.7] — 2026-07-29

> 托盘（tray）健壮性修复

基于 v0.5.6，聚焦托盘启动器 `tray.js` 的两个体验问题，纯 Node 端改动，**无需重建前端**。

#### 1. CDP 模式「双页」修复
- 点「打开（CDP 模式）」会启动两个页面的问题已解决。
- 根因：CDP 浏览器用持久化 `data/cdp-profile`，强杀退出后 Chrome 自动恢复上次会话页，叠加启动 URL 形成双页。
- 修复：启动前清空旧 profile 会话状态（每次全新空白 profile 只开单页）+ 重复启动守卫 + `--new-window`。

#### 2. 退出即释放服务端口
- 退出托盘（菜单「退出」或直接关 `tray.bat` 窗口）时，4264 服务端口现在**必定释放**，不再留下孤儿 server 进程。
- 修复：`stopServer()` 改为三重保险且同步执行——按已知子进程 pid 杀 → 按 `data/hesi-server.pid` 文件兜底 → **端口级兜底**（`netstat` 定位占用 4264 的监听进程强杀）。无论 server 是否已成为孤儿，端口都释放。
- 配套的 CDP 调试端口（9222）也在退出时被同步关闭。

### 升级说明
- 源码已推送，dev 模式 `node tray.js` 直接生效。
- SEA 便携版需重新打包构建才包含本版 tray 改动（前端无需变动）。
- 版本号：0.5.6 → 0.5.7（运行时 `self.js` 读取，无需重建前端 bundle）。

<a id="tag-v0.5.6"></a>

## [v0.5.6] — 2026-07-29

> 个性化入口 + 弹窗样式统一

> 个性化入口（Persona Hub）+ 弹窗样式统一。全量 **430** 测试绿、lint 0 error。

### 👤 个性化入口（Persona Hub）

把原来的「硬指标自定义指令」扩展为完备的个性化设置面板（右上角 👤 按钮），五大板块 + 拓展，全部存 localStorage，零新后端机制（复用 verifyMode 注入链路）：

- **① 个性选择**：6 个内置语气模板（balanced / terse / rigorous / socratic / creative / casual），按语言→风格→角色→工程准则的顺序注入系统提示词。
- **② 角色选择**：默认 = 当前「硬指标工程助手」；其余下拉直连项目内现有专家提示词（`/api/experts` 注册表，getPersona 注入）。
- **③ 自定义指令**：覆盖式（`customInstructions || 默认硬指标`），不回归既有工程准则。
- **④ 记忆**：`memoryEnabled` 开关闸——开启后从聊天抽取事实并带入新聊天；服务端总闸 `HESI_MEMORY_ENABLED` 仍优先。
- **⑤ 权限**：`mode / autoReview / fullAuto` 下钻 Plan 执行器——`fullAuto` 放行外部副作用，`autoReview=false` 跳过关卡闸门。
- **拓展**：语言偏好（zh/en）、配置导出 / 导入 / 重置。

### 🎨 弹窗样式统一 + 主题对比度修复

- 个性化弹窗原在 `chat.css` 用硬编码色 + 自定义类，与「🤖 AI 设置」等弹窗风格割裂；整体迁移到 `modal.css` 共用同一套 `.modal` 设计语言（卡片底色 / 圆角 / 边框 / 内距 / 字体一致）。
- 修复**明暗主题字看不清**：`<select>`/`<textarea>` 此前无样式（浏览器原生 → 暗主题白底黑字、亮主题灰字），现已主题化并加 `color-scheme` 让原生下拉 / 滚动条跟随主题；提示小字 `--text-tertiary`→`--text-secondary`（全弹窗受益）；开关滑块改为主题感知。
- 字体统一使用 `var(--font-ui)`。

### 🐞 顺带修复

- **角色 persona 真实 bug**：`personalization.js` 原 `const { getPersona } = require(...)` 解构后调用丢失 `this`，导致角色段永不注入；改为 `expertRegistry.getPersona(role)`。
- `modal.css` 中一处仓库原本就存在的孤儿注释 `*/`（HEAD 已有），已补开头 `/*` 使 CSS 合法闭合。

### ✅ 质量

- 全量测试 **430** 绿（服务端 + 前端 ESM，含个性化 9 例单测），0 失败
- `eslint` 0 error
- 新增 `test/system-prompt-personalization.test.mjs`（9 例）

### 自测要点

1. 点 👤 打开个性化设置：选个性模板、选角色（含专家）、填自定义指令、开/关记忆、设权限。
2. 切换明 / 暗主题：下拉框与文本框背景清晰、提示字可读、三个开关（记忆 / 自动审核 / 全自动）两种主题均可见。
3. 导出配置得 JSON，导入可还原，重置回默认。
4. 设 `fullAuto` 后跑 Plan 执行器会放行外部副作用；`autoReview=false` 跳过关卡闸门。

<a id="tag-v0.5.5"></a>

## [v0.5.5] — 2026-07-29

> chat-panel 模块化拆分 + 本地 LLM 修复 + 并发安全

> 14 个本地 commit 累计改动：chat-panel 模块化拆分 + 本地 LLM 回复中断修复 + 消息级回滚改良 + agent 并发安全 + 终端同名多开。全量 413 测试绿、lint 0 error。

### 🧩 chat-panel.js 模块化拆分（反臃肿）
将 ~1900 行的 `chat-panel.js` 拆分为职责单一的模块，单文件不再臃肿：
- `message-dom.js` 渲染 / DOM
- `history-session.js` 历史 / 会话 / 回滚 / 历史面板
- `side-panels.js` 侧边面板
- `attachments.js` 多模态附件
- `discuss-controls.js` 圆桌 / 讨论控件
- `mermaid-preview.js` Mermaid 实时预览
- `metrics-savings.js` 指标 / 节省展示
- `terminal-context.js` 终端上下文
- 抽取共享聊天安全熔断器 `CircuitBreaker`（OpenAI / Anthropic 双路径统一为单一可信实现）

### 🔧 本地 LLM 回复中断修复
`CircuitBreaker` 增加 `relaxed` 模式：localhost / 本地模型场景阈值放宽 3×、循环容忍 4×，并对硬熔断给出清晰原因前缀「⚠️ 回复已被安全熔断：…」，不再误杀本地模型的正常重复工具调用（此前会硬性 `[DONE]` 截断回复）。

### 🔄 消息级回滚改良（P2）
- 移除聊天框上方的回滚按钮，改为每条消息下方「✎ 重新编辑 / ↺ 重新生成 / 🕘 历史轮次」。
- **确认-发送-回滚**语义：点「重新编辑」回填输入框并挂起回滚，**发送后才回滚到该轮之前并重发**；不发送就不回滚（比「点即回滚」更安全）。
- 服务端 `MemoryStore.append` 给每轮 user + assistant 消息打 `seq`，回滚精准定位该轮之前状态；幂等重发保留已存 `seq`。
- 直播流 `append` 后回灌服务端 `seq`，AI 回复完按钮**即时可见**（无需刷新）。
- 按钮锚点移到「我的消息」下方，语义 = 重做我的这一轮。

### 🛡️ C2 修复：agent_delegate 并发安全
游离 PTY 引用从模块级全局单例改为 `Map<requestId, PTY>`；「停止生成」时精准 kill 本请求的 PTY，不再误杀并发的其他 agent 委派（审查报告 Critical C2）。

### 🪟 终端同名多开
点击 CMD / node / python 等 CLI 每次新建独立终端（不再聚焦已有同名终端），多个同名终端可并存。

### ✅ 质量
- 全量测试 **413** 绿（服务端 312 + 前端 ESM 101），0 失败
- `eslint` 0 error
- 新增回归测试：`memory-rollback-seq`（seq 打戳 / 幂等 / rollbackTo）、`agent-delegate-pty-isolation`（PTY 并发隔离）
- 版本号同步为 0.5.5（`get_self_info` 不再误报 0.5.1）

### 自测要点
1. 终端：连点 CMD 两次 → 出现两个独立 CMD 终端。
2. 回滚：发消息等 AI 回复 → 你的提问下方出现三个按钮；「重新编辑」编辑后发送才回滚重发。
3. 本地 LLM：长对话不再无故中断。
4. agent：两个会话同时 `agent_delegate`，只停一个，另一个继续跑完。

<a id="tag-v0.5.4"></a>

## [v0.5.4] — 2026-07-29

> TTS 回落同步 + 聊天安全熔断器抽离

基于 v0.5.3，两项工程优化（行为无回归，纯重构/健壮性）。

### 1. TTS 预取回落同步（perf）

- `public/voice-output.js` 的 `speakStreaming` 在 Edge TTS 失败回落 Web Speech 时，改为 `await speakUntilDone()` —— **等其真正播完**再放行下一段，消除与下一段的叠音。
- 新增 8s 兜底计时，防止 Web Speech `onend` 未触发导致播放队列永久卡死。
- 已重建 `public/bundle.js`（main 体积 ~969kb，无显著变化）。

### 2. 聊天安全熔断器抽离（refactor）

- 新增 `routes/chat/circuit-breaker.js`（`class CircuitBreaker`），把 `stream-openai.js` 与 `stream-anthropic.js` 各自复制的「降级继续 + 重复/循环检测 + 轮次/时长/次数硬上限」状态机（约 730 行 ×2）抽成**单一可信实现**，两个 stream 路径共用。
- 唯一刻意保留的差异：警告消息注入到 `currentMessages` 的 `role` —— OpenAI 用 `system`、Anthropic 用 `user`，由构造参数 `warnRole` 控制；其余逻辑逐字等价，**行为零变化**。
- 收益：消除双份维护的回归温床（以往修一处必须 mirror 另一处），后续安全策略只需改一处即可同时生效。

### 验证

- `npm run check:server` 通过；`npx eslint` 0 error；全量测试 **406 绿**（父 305 + 子 101）。
- 仅服务端逻辑 + 前端 bundle 重建，无新增依赖、无接口变更。

<a id="tag-v0.5.3"></a>

## [v0.5.3] — 2026-07-29

> 核心修复：聊天体验大幅提升

#### 多模型兼容（system 消息合并）
修复了 vLLM/SGLang 部署的 qwen/llama 等模型报 `System message must be at the beginning` 400 错误。
- 根因：Hesi 将 SELF_AWARE_PROMPT / memoryBlocks / skillBlocks / 终端上下文展开为多条 role=system 消息
- 修复：展开后合并所有前导 system 为单条（`---` 分隔），标准 OpenAI/Anthropic 行为不变

#### 安全熔断从「硬停」改为「降级继续」
参考 WorkBuddy 的上下文压缩不中断模式，将 6 个安全熔断器从 `res.end()` 硬停改为「警告 + 最后一次机会」：

| 熔断器 | 旧行为 | 新行为 |
|---|---|---|
| 总超时（15分钟） | 立即硬停 | 警告 + 继续 1 轮 |
| 工具调用安全上限 | 立即硬停 | 警告 + 继续 1 轮 |
| 精确重复工具调用 | 立即硬停 | 警告 + 继续 1 轮 |
| 窗口重复模式 | 立即硬停 | 警告 + 继续 1 轮 |
| 连续同工具集 | 立即硬停 | 警告 + 重置计数器 |
| 达到最大轮次 | 立即硬停 | 1 次无工具最终回答 |

> 首次触发 → 注入系统警告 → LLM 有一次补救机会 → 二次触发才真正硬停

#### 重复工具调用检测放宽
- 窗口从 8 轮 → **16 轮**（可配置：`HESI_DUP_SIG_WINDOW`）
- 阈值从 1 次重复 → **4 次重复**（可配置：`HESI_DUP_SIG_THRESHOLD`）
- 修复了代码探索场景（多次 read_file 同一文件）被误杀的问题

#### TTS 停顿缩短
- 句末标点 `。？！` 替换为 `，`（~500ms → ~150ms 停顿）
- 换行 `\n` 同样替换为 `，`
- Edge TTS + Web Speech 双路径覆盖
- **需重启 server + 刷新页面后生效**

---

### 变更文件（6 files, +221/-67）
- `lib/tts/edge-tts.js` — TTS 标点/换行 → 逗号
- `public/voice-output.js` + `bundle.js` — Web Speech TTS 同步修改
- `routes/chat/index.js` — system 消息合并
- `routes/chat/stream-openai.js` — 降级继续 + 放宽重复检测
- `routes/chat/stream-anthropic.js` — 降级继续 + 放宽重复检测（Anthropic 路径）

### 环境变量（可选）
```
HESI_DUP_SIG_WINDOW=16      # 重复签名窗口大小
HESI_DUP_SIG_THRESHOLD=4    # 窗口内重复次数阈值
HESI_LLM_TOOL_LOOP_GUARD=15 # 连续同工具集轮次阈值
```

<a id="tag-v0.5.2"></a>

## [v0.5.2] — 2026-07-29

> 全自动 Plan 执行器 + TTS 段落停顿消除

本版本聚焦**全自动 Plan 执行器（Phase 0 MVP）**落地，并修复了 TTS 段落停顿问题。

### ✨ 新功能：全自动 Plan 执行器（Phase 0 MVP）

把「多 agent 圆桌辩论 → 结构化可审计 Plan → 本地执行治理」串成一条闭环：

- **可验证性闸门（决策①）**：Plan 的 acceptance 必须可机器验证（command / http / script），纯 `manual` 直接拒收并提示缺哪些项。
- **git 分支快照 + 回滚（决策④）**：执行前开 `auto-<id>` 分支，每步前 `git commit` 做锚点；某步失败自动 `git reset --hard` 回滚到本步快照，爆震半径锁在分支内，`main` 不被污染（未装 git 或 git 不在 PATH 时优雅降级、不崩溃）。
- **scope / forbidden 拦截（决策③）**：`scope_paths` 之外的路径、`forbidden` 命令清单里的指令，步前静态拦截（`blocked`），外部副作用默认全禁。
- **预算熔断（`PlanBudget` + `TOOL_LOOP_GUARD`）**：按 `budget.maxRounds/maxTokens/maxMinutes` + 连续重复调用熔断，防止跑飞。
- **checkpoint 软断点（决策②）**：标记为 `checkpoint` 的步骤会转圆桌 N 轮（默认 3）推导可验证 acceptance，仍不行兜底回拒收。
- **验收 + 反思**：跑完 acceptance 命令（command/script 走 `sh`，http 走 `fetch`）后，`reflectPlan` 判定 `done / partial / diverged`。
- **后端**：`POST /api/plan/execute`（挂载于 `/api/plan`）。
- **前端**：`public/plan.html` 独立页面（Plan 编辑/示例/格式化/▶执行/逐步结果/反思面板），侧栏「📋全自动」入口。
- **文档**：`docs/plan-execution-guide.md` 完整使用说明（协议字段表、安全模型、流程图、API 参考、本地 LLM FAQ、Phase 0 局限、Phase 1 路线）。

> 测试：新增 `test/run-plan.test.mjs`(9) + `test/plan-routes.test.mjs`(3)，用 mock 的 workflowManager / roundtableFn，不依赖真实 LLM；全量测试保持绿、lint 0 error。

### 🔧 修复：TTS 段落停顿

- **完全消除段落后的停顿**：Edge TTS 与 Web Speech 两路都把连续换行（空行）替换为空格，段落之间不再有停顿（`lib/tts/edge-tts.js` + `public/voice-output.js`）。

### ⚠️ 已知局限（Phase 0 故意范围外）

- Plan 由**人工粘贴 JSON** 输入，无 LLM 自动出图（auto-Planner 列入 Phase 1 / 0.6.0）。
- `reflectPlan` 仅判定状态，**无「读结果→改 DAG→重跑」的反思重规划环**（列入 Phase 1）。
- RAG 快照未回流 `index-store`（列入 Phase 1，复用既有 BM25，零新增依赖）。
- scope/forbidden 为**步前静态扫描**，非运行时逐工具强制拦截（列入 Phase 1，接 `mcp/security/policy.js`）。

### 升级提示

从 v0.5.1 直接拉取即可，无破坏性变更。想体验执行器：起服务后访问 `/plan.html`，先用示例 Plan 验一遍无害流程最稳。

<a id="tag-v0.5.1"></a>

## [v0.5.1] — 2026-07-28

> 语音输出 / 工具调用稳定性修复

**语音输出 / 工具调用稳定性修复**——上一轮 v0.5.0 实测发现的四个问题，全部修复。

### Bug 修复

#### 1. TTS 只读最后一句（致命）
- 根因：Web Speech `_state.speaking` 只在异步 `onstart` 回调里置位，流式多句几乎同时判定「空闲」→ `synth.cancel()` 把前句全部掐断，只剩末句出声。
- 修复：**`synth.speak()` 同步置忙** + 新增 `isTtsBusy()` 队列守卫，逐句串行合成；Edge TTS 串流队列不受影响。

#### 2. Emoji 被读出来（体验）
- 修复：TTS 文本统一经 `stripEmoji()` 过滤（`\u{1F000}–\u{1FAFF}` 等 7 段 emoji 区间），**无条件关闭** emoji 朗读，保留箭头 `→`、项目符号 `•`、中英文标点。

#### 3. 工具调用状态只显示裸工具名（体验）
- 新增 `routes/chat/tool-labels.js`：映射 31 个内置工具 + MCP/未知回退「工具」。
- 状态文案改为中文「使用「读取工具」「编辑工具」「写入工具」…」，已接入 `stream-openai.js` / `stream-anthropic.js`。

#### 4. 早期对话「幽灵中断」（致命）
- 根因：本地模型（gamma4 / qwen3 等）常「同工具不同参数」循环，旧守卫只去重精确签名 / 8 轮窗口，最终撞 50 轮硬上限静默中断。
- 修复：新增 `TOOL_LOOP_GUARD`（默认 15，env `HESI_LLM_TOOL_LOOP_GUARD`，0=关）连续重复守卫，超阈优雅停止并提示「疑似循环，已停止」。

### 验证
- `npm test` **全绿（300 用例）**
- `npm run lint` **0 error**
- `npm run build:main` ✅ **969.1kb**；`npm run build:lazy` ✅ **263.1kb**
- 涉及文件：voice-output.js / stream-openai.js / stream-anthropic.js / tool-labels.js（新）+ bundle.js（重建）

### 升级注意
- 纯前端 / 路由修复，无新增依赖、无数据迁移；建议浏览器 **Ctrl+Shift+R** 硬刷新加载新 bundle。
- 跨平台说明见仓库 README：服务端与 Web 界面全平台通用（Windows / Linux / macOS 均可 `node server.js` 运行）；仅「离线单文件 SEA 二进制」为 Windows 专用，原生依赖 `node-pty` / `playwright` 为可选，缺失时终端 / 浏览器自动化优雅降级。

<a id="tag-v0.5.0"></a>

## [v0.5.0] — 2026-07-28

> 验证优先模式 + 语音方案 + 圆桌落座接管 + 记忆时间轴

**验证优先模式 + 语音方案 v1 + 圆桌落座接管（P2.5）+ 记忆时间轴（P2.1）**。
四个新能力 + 一轮系统级 bug 修复 + 体验打磨。

### 新增能力

#### 1. 验证优先模式（Verify-First）
- 聊天面板标题栏新增 🔍 核查开关
- 开启后向系统提示词注入「核查模式已开启」段，强制 AI 先调用工具取证再作答
- 要求 AI 引用具体文件路径:行号，不凭印象回答
- 关闭时零注入、零行为变化

#### 2. 语音方案 v1
**输入侧**
- 麦克风可路由到**聊天输入框**或**终端**（自动判断焦点 / 也可在 🎛️ 设置锁定默认目标）
- 识别后弹**确认条**（可编辑、点重录、切换目标、取消）
- 默认 `autoSend=关` → 确认再发送，保证高识别率（默认 `zh-CN`）

**输出侧（重点优化）**
- AI 回复**边生成边读**（按句末标点增量合成）
- 三档引擎：**Web Speech / Edge TTS / auto（Edge 优先）**
- **Edge TTS**：微软神经语音，通过后端 `edge-tts-universal` 合成（零原生依赖）
- **长文本自动切分**（`splitForSpeech`）解决 Web Speech 长 utterance 截断
- **Edge 流式串行队列**避免多句重叠
- 降级链：Edge → Web Speech → 纯文本

**设置面板**
- 标题栏新增 🎛️ 入口（紧跟麦克风）
- 三项：自动发送 / 识别语言 / 默认发送目标（auto/chat/terminal）

#### 3. 圆桌落座接管（P2.5）
- 圆桌讨论中可**接管**任意 Agent 席位：填「以该 Agent 身份发言」文本，讨论时该席位发言由人工提交代替自动生成
- 内核跳过被接管席位的自动生成，点「归还」恢复自动协作，不影响其他席位
- 纯前端状态 + 内核跳过逻辑，零新依赖

#### 4. 记忆时间轴（P2.1）
- 记忆抽屉（🧠）新增「🕒 时间轴」Tab，纵向时间轴区分消息 / 压缩检查点 / 收益累计节点
- 后端新增只读端点 `GET /api/memory/sessions/:id/timeline`（聚合消息时间戳 + 压缩检查点 + 收益记录）
- 纯函数组件 `memory-timeline.js`，可单测

### Bug 修复
- **致命**：Edge TTS 路由 mount 路径从 `/api` 改为 `/api/tts`（之前整条 Edge 链路静默 404）—— **之前 Edge TTS 一直未生效**
- **致命**：`toEdgeRate` 无效输入 fallback 从 `'+0.00%'` 改为 `'+0%'`，并 clamp 到 `[-90%, +100%]`
- **中度**：语音确认条发送后清空（避免 continuous 重复发送）
- **中度**：`onerror no-speech` 加 `voice.active` 守卫
- **体验**：CSS 变量替换暗色硬编码（亮色主题可读）；i18n 字段补全

### 验证
- `npm test` **全绿（300 用例）**
- `npm run lint` **0 error**（历史遗留警告未引入新增）
- `npm run build:main` ✅ **968.8kb**；`npm run build:lazy` ✅ **263.1kb**
- **Edge TTS 端到端冒烟**：`/api/tts/synthesize` 返回 `200 audio/mpeg`，4 种 rate 边界全测通过；`/api/tts/voices` 返回 322 音色（14 中文）

### 升级注意
- 首次启用 Edge TTS 会联网获取微软音色列表；离线自动降级
- 默认发送目标沿用 localStorage（key: `qcli-voice-input-defaultTarget`），老用户回落到 `auto`

### Commit 范围
本版本累积未推改动共 **10 批**（自 v0.4.5 起）：
1. verify-first（Phase 0 系统提示词 + 🔍 开关）
2. 语音方案 A0+A1+B-core+B-edge（输入泛化 + 流式 TTS）
3. 语音 5 项实测问题修复
4. 语音 2 项体验问题（位置 + 重录）
5. 语音 2 项（Edge null + Web Speech 长文本）
6. 语音目标切换 pin + 默认目标
7. 语音终端路由缺 tabId 修复
8. 本轮审计发现 bug（致命 #1 #2 + 中度 #3 #4 #6）+ 默认目标 UX 反馈
9. P2.5 落座接管（roundtable-view.js 接管/归还控件 + discuss.js 内核跳过 + chat-api/index 透传 takenOver）
10. P2.1 记忆时间轴（sessions.js /timeline 端点 + memory-timeline.js 纯函数组件 + memory-panel.js Tab）
- 冗余清理：移除 discuss.js 两个未使用符号（API_FETCH_TIMEOUT_MS / buildApiUrl）

<a id="tag-v0.4.5"></a>

## [v0.4.5] — 2026-07-28

> 工程健康度收口（phase0 低风险项落地），无新功能、无破坏性变更。

工程健康度收口（phase0 低风险项落地），无新功能、无破坏性变更。

### 改动
- **P0.1-a 降 lint 噪声**：`eslint.config.js` 后端 `no-unused-vars` 显式设 `caughtErrors: 'none'`，消除 92 个低信号「捕获错误未用」告警；同步清理 `--fix` 修出的模板串丑化与 `let→const`。lint 警告 **297 → 205**，0 error。
- **P0.5 前端测试可见性**：新增 `scripts/test.mjs` 两-pass 运行器（默认发现 `.js` + 显式补 `.mjs`），让 7 个前端 ESM 单测（benefit-bar / message-render / savings-icon / category-chips / context-usage / agent-avatars / roundtable-skins，共 45 用例）纳入 `npm test` 可见可跑。**全量 294 用例、0 fail**。无需装浏览器、零新依赖。
- 合入远程 README 更新。

### 验证
- `npm run build:main` 通过
- `npm test` 294 用例全绿
- `npm run lint` 0 error（205 warning，均为历史既有 `no-unused-vars`）
- `npm pack --dry-run` 21.8MB，含 `lib/ vendor/ bin/ ws/ mcp/ agents-src/ packaging/ scripts/`，剔除运行期生成的 `cli-registry.json`

### 说明
- 本版为 phase0 工程收口，未触发布局/功能面。
- 本地未推的 `f22f4dc` + `5ece92c` 随本版一并发布。

<a id="tag-v0.4.4"></a>

## [v0.4.4] — 2026-07-28

> npm 发布包与 CLI 入口修正

### 发布内容
- **npm 发布包修正（A 段）**：本地 commit `c2f7bf3` 随本版推送。
  - `package.json`：`name` → `@qiuqiukof/hesi`；新增 `bin: { "hesi": "bin/hesi.js" }`，使 `npm i -g` 后 `hesi` 直接起服务（默认端口 4264）。
  - `files` 补齐 `lib/ vendor/ bin/ agents-src/ packaging/ scripts/`，剔除运行期自生成的 `cli-registry.json`（修复此前 `npm pack` 漏打 lib/vendor 导致装完跑不起来的问题）。
  - `node-pty` 从硬依赖移到 `optionalDependencies`：`npm i -g` 常见平台自动下预编译二进制免编译；极端环境编译失败不致命、终端功能优雅降级（`require('node-pty')` 代码零改动）。
  - `postinstall` 加 `NODE_ENV!=='production'` 守卫（跳过 husky 噪音）；新增 `prepublishOnly: npm run build && npm test` + `publishConfig.access: public`。
  - 新增 `bin/hesi.js`：spawn `server.js`，透传参数/信号。

### 验证
- `npm pack --dry-run`：21.8MB / 1689 文件，含 lib/vendor/bin/ws/mcp/agents-src/packaging/scripts，剔除 cli-registry.json。
- `npm test`：248 全绿。
- eslint 0 error。

### 说明
- 本版仅推送 GitHub 源码与 Release；**未发布到 npm 公网**（npm 公网发版 + Docker 容器化方案已归档，推迟到 ≥0.8.0 再考虑）。
- 本地可用 `npm pack` 产出的 tarball 做 `npm i -g` 真机测试（见 v0.4.3 附件或重新 `npm pack`）。

<a id="tag-v0.4.3"></a>

## [v0.4.3] — 2026-07-28

> P0 收口：对话模式两级分类选择器 + 离线便携包修正。

P0 收口：对话模式两级分类选择器 + 离线便携包修正。

### 新增 / 改进
- **对话模式两级分类选择器**：主分类（日常开发 / 网站开发 / Agent 应用 / 工程效能）pill + 子分类 chip 联动切换，淡入淡出；`[当前对话模式：主 > 子]` 注入 system prompt；Skill 检索按当前模式置顶。旧单层分类 localStorage 自动迁移，对外 `"main::sub"` 字符串契约不变。
- **离线便携包修正**（`scripts/package-usb.{sh,bat}`）：补齐运行期必需目录（ws / mcp / plugins / cli-presets / workflows / vendor 等）；新增 `--no-node` 模式 + `get-node.{sh,bat}` 按需拉取 Node v22.14.0 + 启动器缺 Node 检测；`.gitignore` 加 `/hesi/`。

### 修复
- 同标签页切换对话模式不生效的隐患（发消息时改为实时读取 `getActiveCategory()`）。

### 验证
- `npm test` 248 全绿；`eslint .` 0 error；`build:main` 通过。

### 备注
- ui-optimization Step2 右栏概览、tab-switch-fix 两项经对照代码核实早已随历史提交合入，本次无改动。

<a id="tag-v0.4.2"></a>

## [v0.4.2] — 2026-07-28

> 聊天体验增强 + 多轮回滚

### ✨ 新功能

#### 分类 Chips（任务模式）
聊天面板消息区下方新增 6 个分类 Chip：日常开发 / 网站开发 / Agent 应用 / Skill 开发 / CI/CD / 文档。
- 点击高亮、再点取消、刷新保留（localStorage）
- 选中后向 AI 注入 `[当前模式：xxx]` 上下文，并使同类 Skill 在检索时加权优先

#### 粘贴 / 拖拽上传附件
- 输入框 **Ctrl+V** 直接粘贴图片或文件成为附件
- 把文件**拖入输入框**直接成为附件
- 复用既有上传链路，后端零改动；纯文本粘贴不受影响

#### 多轮回滚（rollback 增强）
- **Phase 1**：检查点升级为栈模型，聊天面板 ⏪ 旁新增 🕘 历史按钮，可回滚到**任意历史轮次**；回滚后节省图标自动联动跳回该轮基线
- **Phase 2**：`write_file` 写文件前自动快照，回滚到某轮时按规则还原文件（新建文件删除、已存在文件写回原内容）；回滚前弹出确认框列出将还原/删除的文件

### ⚙️ 技术说明
- 回滚完全基于本地会话文件快照（`<id>.ckpt.<seq>.json`），**不依赖 git 或任何外部版本控制**
- 边界：CLI 命令 / 浏览器 / 外部 API / 插件安装等物理不可逆副作用不还原；无 redo；单会话内

### 🧪 验证
- `npm test` 243/243 全绿（新增 rollback 栈 + 文件副作用测试）
- eslint 0 errors
- 全量构建（main bundle）通过

**完整改动**：commit `af158c8`

<a id="tag-v0.4.1"></a>

## [v0.4.1] — 2026-07-27

> 围炉圆桌统一引擎 + 结论汇总修复

**版本范围**：v0.4.0 → v0.4.1

<a id="tag-v0.4.0"></a>

## [v0.4.0] — 2026-07-27

> 多 Agent 协作稳定性 + 上下文可见化

0.4 主线第一个里程碑（Phase 0 + Phase 1 落地），自 v0.3.1 共 19 commits。

### Phase 1 多 Agent 稳定性（S1–S8）
- 共享黑板 lib/blackboard.js：JSON 落盘 + 字段级合并 + 乐观锁，零新依赖
- 黑板 AI 工具 blackboard_read/patch/write（可选 git 快照 HESI_BLACKBOARD_GIT=1）
- 动态角色 coder/debugger/reviewer/tester/deployer，失败自动转岗重试
- workflow 步骤边界黑板同步，单任务失败隔离恢复、不拖垮并行任务
- 可视化面板双入口：/blackboard.html 独立页 + chat 头部右侧抽屉（iframe 零逻辑复用）

### P0.6 单会话上下文占用率
- GET /api/chat/context-usage 只读端点 + chat 头部第二圆环（绿黄橙红健康度色阶）

### 模型与 AI 助手
- MODEL_CONTEXT_MAP 重构 LOCAL+CLOUD：新增 Qwen3.5/3.6、gamma4 本地检测；云端收录 2026 热门大模型
- AI 助手写入工程硬约束：反臃肿/少 bug/先方案后动手
- workflow 复杂度自评规则 + 4 个预置协作模板

### 质量
- 全量测试 223/223 绿，lint 0 error；隐私红线复核通过

<a id="tag-v0.3.0"></a>

## [v0.3.0] — 2026-07-26

> 用量可见化与深层优化

本次作为大版本起点，系统集成了 v0.3 系列的深层优化，让本地 AI 助手从「能对话」升级为「可观测、可复用、可回滚、可省 token」的完整 agent。

### 核心能力
- **用量可见化闭环（M5）**：每轮对话结束在聊天框底部结算「收益条」，展示缓存读取/写入、工具复用、经验命中、注入技能数、估算节省 token；会话列表呈现「会话级 token 节省百分比」圆环图标，切换会话各自独立体现。收益数据服务端持久化（turnMetrics 存 session 顶层），刷新/切会话不丢，并从服务端恢复累计。
- **提示缓存接入（M1）**：Anthropic / OpenAI 兼容分支累加缓存命中 token；system 块化 + cache_control 标记使长提示可命中缓存；上下文压缩（>24 条）接入对话流。
- **只读工具结果缓存 + 会话回滚（M2）**：read_file / web_fetch 等只读工具结果进程内 LRU 缓存（TTL 10min），工具复用即省 token；服务端单槽会话检查点 + 前端回滚按钮，可回退到上一轮对话。
- **经验知识库（M3）**：工具执行钩子接入经验库，经验命中复用历史成功路径，降耗提成功率。
- **Skill 按需注入（M4）**：registry 基于 BM25 检索动态注入 top-2 技能摘要，精准注入减少噪音，预留向量/embed 升级位。

### 性能
模型响应明显变快，得益于：上下文压缩 + 工具缓存 + 提示缓存 + 技能精准注入 + 经验库协同。

### 修复
- 只读工具缓存键过严导致工具复用几乎不命中（改为语义化 cacheKeyOf）。
- 检查点文件被当成会话列出导致左侧会话重复（archive list 过滤 .ckpt.json）。
- 收益条「缓存写入」恒为 0（接入 cacheCreationTokens）。
- 会话删除未清理回滚检查点影子文件（现已同步删除）。
- CDP / 自动化浏览器下聊天记录导出无扩展名且不报错：改为优先使用 File System Access API（showSaveFilePicker）在原生对话框预填带 .md 文件名，不支持的浏览器回退 <a download>；失败时弹 toast。

### 校验
- node --test 94/94 通过；check:server 全量后端语法校验通过；eslint 0 error；前端 bundle.js 已重建。

<a id="tag-v0.2.9"></a>

## [v0.2.9] — 2026-07-26

> 工作空间上级目录导航等修复

### 修复
- 全局工作空间选择器新增「上级目录」导航，现在可以选择到 Hesi 工作区之外的目录（含其它磁盘）。

### 优化
- 完整介绍页在切换到后台标签页时自动暂停全部动画并停止语音朗读，显著降低 AMD 核显（共享显存）机器的显存占用与卡顿。
- 尊重系统「减少动态效果」设置，自动关闭最吃 GPU 的全屏旋转背景与模糊光球。

### 样式统一
- 侧栏「📂 全局工作空间」「+Add CLI」按钮的流光改为默认静止、鼠标悬停才流光，与「新手指南」「⭐支持项目」按钮行为一致；系统开启减少动态效果时全部关闭。

### 升级方式
- 从 Releases 下载 v0.2.9 的 Source code，或 git clone / git pull 到最新 main 即可。

<a id="tag-v0.2.8"></a>

## [v0.2.8] — 2026-07-25

> 全局工作空间选择器 + 文档拆层

### 本次更新

#### 🫆 全局工作空间选择器（新功能）
- 终端标签栏 + 聊天工具栏各新增醒目「📂 选择工作空间 ▾」按钮
- 点击打开**服务端目录浏览**弹窗（浏览器原生选择器无法暴露绝对路径，故由后端列目录），选定即生效
- 一次性驱动：① 新开终端默认 cwd ② AI 工具 exec/文件操作默认目录，消除「终端在 A 目录、AI 在 B 目录」的割裂
- 选择持久化到 localStorage，重启自动回写；确认时可顺带把当前终端 `cd` 过去
- 新增 `lib/workspace.js` / `routes/workspace.js`（`GET/POST /api/workspace`）/ `routes/fs.js`（`GET /api/fs/dirs`），均受 `requireToken` 保护（loopback 默认豁免）

#### 📘 文档与新手体验
- README 顶部新增「🚀 30 秒快速体验」速览（零安装便携包 / 源码运行 / 让 AI 干活 三入口），并链接新手指引与贡献者指南
- 新增 `docs/getting-started.md`：面向新手的完整上手指南
- 新增 `CONTRIBUTING.md`：重点标注仓库特有地雷（bundle 双轨 build:main vs build:lazy、eslint 前端 globals、husky、gh-pages worktree、禁止 git add -A）

> 基于《Hesi 可用性缺口分析》实证复核落地——只做已证伪后仍成立的真实短板，未动已修复的旧伤（测试覆盖、根目录模块化、后端热重载）。

**完整变更**：见 CHANGELOG.md

<a id="tag-v0.2.7"></a>

## [v0.2.7] — 2026-07-25

> Lint 归零 & agnes-ai 崩溃修复

### 工程健康度修复（响应第三方实地评测复核）

#### Lint 归零
`eslint.config.js` 为 `plugins/agnes-ai/web/**/*.js` 补充浏览器全局变量（`document` / `window` / `navigator` 等），消除此前误判为 Node 后端导致的 201 个 `no-undef` 误报。`npm run lint` 由 **201 errors → 0 errors**，CI lint 步骤转绿。

#### 修复潜在运行时崩溃
删除 `plugins/agnes-ai/web/js/app.js` 中 `totalAdjusted++` 死代码：该变量从未声明、也从未被读取，在 class 严格模式下执行「场景时长分析」路径会抛出 `ReferenceError`。删之既清死代码又消除真实崩溃点。

---

> 本次仅修复工程健康度问题，未改动任何运行时功能与 UI 行为，未涉及版本主线的公网加固范围。

- Repo: https://github.com/qiuqiukof-oss/Hesi
- Landing: https://qiuqiukof-oss.github.io/Hesi/

<a id="tag-v0.2.6"></a>

## [v0.2.6] — 2026-07-25

> 新手指引气泡精修 + 默认亮色

新手指引气泡定位精修（基于自动化截图诊断）：
- 等聊天抽屉滑入动画结束再定位气泡，修复 ⭐AI讨论 步气泡悬空 ~200px
- 移除每步气泡的全屏黑色遮罩暗化（`.og-overlay` 不再 `rgba(0,0,0,0.55)`），主界面不再变暗
- 删除 `hideWelcomeOverlay()` 误判（chat-drawer z-index:6 天然在 welcome-overlay:5 之上），欢迎页始终可见、背景不再消失
- AI讨论气泡位置微调（最终 offset.y=-90，累计上移 90px）

主题：
- 默认主题改为**亮色**（首次访问/清缓存后自动亮色，预设 active 指向「亮色默认」）

<a id="tag-v0.2.5"></a>

## [v0.2.5] — 2026-07-25

> 侧栏新手引导 + 欢迎页打磨 + 代码审查修复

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

<a id="tag-v0.2.4"></a>

## [v0.2.4] — 2026-07-25

> 侧栏/右面板布局精细化 + 对话框多媒体输入 + 全新品牌 Logo。

侧栏/右面板布局精细化 + 对话框多媒体输入 + 全新品牌 Logo。

### ✨ 新增 (Added)
- **对话框多模态输入** — 聊天框可发送图片 / 视频 / 文本·代码文件，后端同机转码为 base64 喂给模型（Claude 真看视频、OpenAI 降级提示），持久化只存短 URL 不爆上下文。
- **全新品牌 Logo** — 换用「圆角方块 + 蓝青渐变 + 脑形 H」图标，统一托盘 / 应用内 / 欢迎页；托盘图标最大化至 88% 填充，与系统图标尺寸一致。
- **左栏工具去重** — 13 个工具按钮收敛为 3 个独立页面入口，其余统一以右面板 Tab 为唯一入口，消除全局重复。
- **Workflows 迁移到右面板** — 从左栏网格改为右面板独立 Tab 的卡片行样式；修复双图标重复渲染、网格化 + 悬停 tooltip。

### 🔧 改进 (Changed)
- **右面板收窄** 480→300px，并在全标签页做 UI 美化（dashboard 去重+折叠、抽共享 .rp-card 基类、插件 2 列、图表/长表默认折叠）。
- **Tab 顺序重排** + 默认强制仪表盘；修复 category 漏改与异步注册不重排导致的顽固乱序；修复 Tab 点击偶尔空白（switchTab 守卫与重排时序矛盾）。
- **无障碍** — 11 个搜索框补 aria-label；Logo 图片补 alt；文件上传 input 补 aria-label。

### 🐛 修复 (Fixed)
- **工作流面板 ID 选择器覆盖** — #rp-workflows specificity 压过 .rp-panel 导致所有 tab 内容被推到底部，改为统一由 .rp-panel.active 控制显隐。

---

完整改动见 CHANGELOG.md。

<a id="tag-v0.2.3"></a>

## [v0.2.3] — 2026-07-24

> AI 多媒体生成 + 聊天框链接可点击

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

<a id="tag-v0.2.2"></a>

## [v0.2.2] — 2026-07-24

> 依赖安全升级 + LLM Key 持久化

Maintenance drop: dependency hygiene + persisted LLM key. No breaking changes.

### Fixed
- **Dependency security upgrade** — `npm audit fix` (non-force) upgraded 42 compatible packages, eliminating `fast-uri` (high, authority-host confusion) and `body-parser` (moderate, DoS via invalid `limit`). The remaining `@hono/node-server` moderate is an unused transitive dep of `@modelcontextprotocol/sdk` (Hesi uses Express, loopback-only) — a supply-chain false positive with zero real impact.

### Changed
- **Persisted LLM API key** — `chat-api.js` now stores the key in `localStorage` instead of `sessionStorage`, so it survives browser restarts. Local single-machine scope; the key stays in the browser's Web Storage and never enters Hesi `data/` or git.

### Docs
- **README (zh/en)** — added an "On `npm audit` Warnings" note under Secure Deployment so downloaders know the `@hono` moderate is a benign false positive.

**完整差异**：v0.2.1 → v0.2.2

<a id="tag-v0.1.0-optimized"></a>

## [v0.1.0-optimized] — 2026-07-21

> 优化方案落地（Phase 0–4）

本 Release 对应提交 `7ef9d71`（feat: implement Hesi optimization plan）。

### 改动要点
- **Phase 0 文档/定位对齐**：README、SECURE_DEPLOY、AGENTS、CLAUDE 对齐到「面向个人的本地运行」定位。
- **Phase 1 工程健康度**：新增 GitHub Actions CI（build + node --test + plans）、ESLint flat config、husky pre-commit 脚手架、9 个单元测试、bundle 资源哈希（lib/asset-hash.js）。
- **Phase 2 功能落差**：数字员工圆桌真实执行（ws/digital-employee-worker.js）、headless 补全（lib/cli-headless.js）、orchestrator 按 ws 并发 workflow、托盘/USB 打包脚本。
- **Phase 3 本地安全**：localOriginGuard（server.js）+ 工具/上传接口 requireToken 加固，防御同机恶意网页盲 RCE。
- **Phase 4 前端治理**：17 处重复 escapeHtml 收敛到 public/escape.js 单一真源；AI API key 移出 localStorage（改存 sessionStorage）；新增 XSS scheme 白名单（safeImageUrl）与字段转义。

### 说明
- `window.QCLI` 全局单例收敛（~85 文件引用、~40 文件直接赋值）因初始化顺序耦合风险高，按计划显式后置为 P2，本版本未改动。
- 验证：npm test 66 通过 / 0 失败；lint 0 error；npm run plans 2/2；npm run build 成功。

