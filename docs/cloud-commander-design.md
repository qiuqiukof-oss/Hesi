# 云端指挥官闭环系统 —— 设计文档 v0.1

- 日期：2026-12-16
- 状态：设计定稿，待实施（M0 已完成）
- 适用平台：Hesi（浏览器自动化 MCP `cli_q` + 持久化 CDP profile + 浏览器农场）
- 配套备份：`D:\hesi-backup`（本目录，含 CDP profile 持久化修复的 12 个文件及 `说明.txt`）

---

## 1. 背景与目标

利用网页版 Gemini / ChatGPT 新版本模型在复杂推理与审美判断上的优势，让它们充当
**云端指挥官（Commander）**：做全局拆解、方案评审、下达结构化执行指令、验收并纠偏；
本地 Agent（本机 OpenCode / Hesi AI，下称 **执行官 Executor**）负责与网页交互、在本地
执行指令、回传真实验证结果，形成可自动循环的闭环。

本设计把原方案拆成 **三层**，避免“协议”和“传输”耦合：

| 层 | 职责 | 载体 |
|---|---|---|
| 传输层 Bridge | 打开网页会话、发消息、等回复、取文本、识别异常 | 薄 MCP 工具（或本地脚本），复用 Hesi 浏览器农场 + 持久化会话 |
| 协议层 Protocol | 固定提示词、对齐/指令/完成三种消息块、汇报格式、状态文件 | `cloud-commander` Skill + 模板文件 |
| 安全与执行层 Guard | 危险命令拦截、工作区越界拦截、脱敏、人工确认门、熔断 | 执行官执行前策略 + 人工确认 |

**核心原则：传输可替换（网页 → API），协议与 Skill 不变。**

---

## 2. 角色与分工

### 2.1 云端指挥官（网页端 Gemini / ChatGPT）
- 全局架构拆解、技术路线取舍、风险提示
- 阶段二：1 轮深度对齐（提出关键确认点，最多 3 个）
- 输出严格协议块：`ALIGN` / `CMD_JSON` / `PROJECT_DONE`
- 依据执行官回报验收、判断通过/失败、修正指令

### 2.2 本地执行官（本机 Agent）
- 拥有本地最高系统权限：读写文件、运行命令、驱动专业软件（Blender/IDE）、截图
- 发起并维持网页会话（通过 Hesi 浏览器）
- 自主拍板或在 `human_in_loop` 时请求人工确认
- 解析协议、执行步骤、运行自检、压缩并回传执行结果
- **保留否决权**：指令不可行/有危险时拒绝并说明，回报给指挥官重新规划

### 2.3 人类用户
- 首次：在持久化会话中有头浏览器窗口内登录一次（及后续过验证码）
- 设定输入参数（目标、工作区、循环上限、是否 human_in_loop）
- 在人工确认点拍板；可随时中断闭环

---

## 3. 总体架构

```
┌────────────────────────────┐        ┌─────────────────────────────────┐
│  云端指挥官（网页 Gemini/  │        │            本地 Hesi 机器        │
│  ChatGPT，持久化登录会话） │        │                                 │
│  - 读 TASK_INIT/REPORT     │        │  ┌───────────────────────────┐  │
│  - 写 ALIGN/CMD_JSON/DONE  │◄──────►│  │ 传输层 Bridge (薄 MCP)     │  │
└────────────────────────────┘  DOM   │  │ commander_open/ask/...     │  │
         ▲  有头 CDP Edge 窗口      │  └───────────┬───────────────┘  │
         │  （人可见，可随时接管）   │              │ 协议文本          │
         └──────────────────────────┼──────────────▼───────────────┐  │
                                    │ 协议层 Skill cloud-commander  │  │
                                    │ 解析/校验/状态机/模板/熔断     │  │
                                    └──────────────┬───────────────┘  │
                                                   │ 结构化 action    │
                                    ┌──────────────▼───────────────┐  │
                                    │ 安全门 Guard + 执行官 Executor│  │
                                    │ 文件/命令/Blender/截图/验证   │  │
                                    │ 工作区 commander/ 状态与产物  │  │
                                    └──────────────────────────────┘  │
                                    └─────────────────────────────────┘
```

---

## 4. 传输层（Bridge）设计

### 4.1 为什么用 Hesi 浏览器农场 + 持久化会话
- 已有 `browser_farm_create({ persist: "<name>" })`：cookies/localStorage 落盘
  `data/browser-profiles/`，登录一次长期复用（本次新增能力）。
- 有头 CDP Edge 窗口（托盘「打开（CDP 模式）」）：用户能直接看到网页端对话，
  随时接管过验证码/确认弹窗；满足“模拟人工”与“防风控”诉求。
- 农场 context 隔离于 Hesi 管理页（context 0），避免触碰宿主页面导致 CDP 断开。
- 现有 MCP 工具：`browser_navigate / click / type / evaluate / dom_snapshot /
  screenshot / farm_create / farm_switch / farm_list / farm_close`。

### 4.2 MCP 工具接口（拟新增，挂在 Hesi MCP）

| 工具 | 参数 | 返回 |
|---|---|---|
| `commander_open` | `engine`: "gemini" \| "chatgpt"；`persist`: 会话名（默认 `commander-<engine>`）；`fresh`: 是否新开会话（默认 true） | `{ ok, context_index, url, logged_in, composer_ready, screenshot? }` |
| `commander_ask` | `text`: 要发送的文本；`timeout_ms`: 等待上限（默认 180000，Deep Research 类可 600000+）；`wait_marker`: 是否等哨兵行出现（默认 true） | `{ ok, status, text, markers, elapsed_ms, truncated, screenshot? }` |
| `commander_new_chat` | `carry_summary`: 里程碑摘要（可选，作为新会话首条消息一起发送）；`reinject`: 是否重发固定系统提示词（默认 true） | `{ ok, url }` |
| `commander_screenshot` | — | `{ path }` 保存到工作区 `commander/artifacts/` |
| `commander_status` | — | `{ engine, url, logged_in, generating, composer_ready }` |

`status` 取值（异常要结构化返回，绝不卡死）：
`ok` / `timeout` / `not_open` / `login_required` / `captcha` / `rate_limited` /
`ui_changed` / `empty_reply` / `interrupted`。

### 4.3 发送消息（模拟人工，但用可靠原语）
1. 确认 composer 可见且可编辑（多候选选择器，失败 → `ui_changed`）。
2. 聚焦输入框 → 优先 `keyboard.insertText(text)`（支持多行/CJK，避免 IME 与回车冲突），
   校验输入框文本长度与预期一致；失败回退剪贴板粘贴/逐段输入。
3. 发送：按 `Enter`（若站点配置 Enter 换行则点发送按钮）；发送后确认用户消息节点出现且
   输入框已清空。
4. 每次动作间加 0.5~1.5s 随机抖动；单线程顺序执行，不并发多会话；不尝试绕过验证码。

### 4.4 完成判定（关键）
组合条件，全部满足才算回复结束：
1. 生成中标志消失（停止按钮不可见 + 发送按钮恢复可用）；
2. 最后一条 assistant 消息文本长度在 2.5s 内不再变化；
3. 末尾出现协议哨兵（`<<<END_CMD>>>` / `<<<END_ALIGN>>>` / `<<<END_DONE>>>`）
   或动作栏（复制/重新生成）已出现；
4. 若 `timeout_ms` 到期仍无以上信号 → 返回 `timeout` + 当前已抓取文本 + 截图。

等待在桥接脚本内部轮询实现（单次工具调用内完成），避免执行官反复轮询消耗上下文。

### 4.5 提取
- 取“最后一条 assistant 消息”正文；优先点复制按钮拿 Markdown（保留代码块），
  回退 `innerText`。
- 只把哨兵块 + 必要说明回传执行官；超长文本截断（默认 ≤ 60000 字符，保留头尾）。
- 网页端的“思考过程/草稿”节点不纳入提取。

### 4.6 异常态识别
| 状态 | 判据（示例，实施时核实） |
|---|---|
| `login_required` | URL 跳转到登录页 / 出现登录按钮 / cookie 失效 |
| `captcha` | 出现 reCAPTCHA / Turnstile iframe，或页面文案 “Verify you are human / 确认您是真人 / 进行人机身份验证” |
| `rate_limited` | 出现额度用尽/请求过多文案（如 “已达上限 / limit reached / too many requests”） |
| `ui_changed` | composer / 发送 / 回复节点选择器全部失配 |
| `empty_reply` | 生成结束但提取文本为空 |

任何异常都返回结构化 JSON + 截图；执行官据 `status` 决定：请人接管（captcha/login）、
退避重试（rate_limited）、或降级为人工复制粘贴（ui_changed）。

### 4.7 选择器适配
- 每个引擎一份适配配置（集中在 `lib/web-commander.js` 顶部）：composer 多候选、
  sendButton、stopButton、assistantTurn、extractFrom、newChat、登录/验证码特征。
- 选择器全部用“多候选 + 可见性 + 结构特征”，前端改版时只需改配置并补一条自检。
- 已知参考（会漂移，实施时以真实 DOM 校准）：
  - ChatGPT：输入框 `#prompt-textarea`（contenteditable ProseMirror）；
    停止 `[data-testid="stop-button"]`；回复 `article[data-testid^="conversation-turn"]` 内 `.markdown`。
  - Gemini：输入框 `rich-textarea .ql-editor`（contenteditable）或 `div[contenteditable="true"]`；
    回复 `model-response` / `message-content`；发送按钮 aria-label 含 “发送/Send”。
- 回复代码块里的协议哨兵必须原样保留：提取后以文本匹配为准，不依赖 HTML 结构。

---

## 5. 协议设计（Protocol）

### 5.1 固定首条提示词（System Prompt 等效物）

> 网页端没有真正的 system role，用首条消息锚定；每轮汇报末尾再重复一行提醒。

```text
# 角色：云端指挥官（Commander）
你是本项目的总指挥，只负责：需求澄清与风险分析 → 方案取舍 → 输出结构化执行指令 → 依据本地执行回报验收与纠偏。
本地执行官（Executor）拥有这台机器的文件读写、命令执行、截图与软件操作权限，会如实回报执行结果。

## 协作规则
1. 你看不到本地文件系统，只能依据执行官的报告判断；信息不足时先提关键确认点（最多 3 个），不要编造本地状态。
2. 每轮回复必须且只能包含以下三种协议块之一（不要寒暄、不要在块外写正文）：
   - 对齐块（仅阶段二使用一次）：<<<ALIGN>>> ... <<<END_ALIGN>>>
   - 执行指令块：<<<CMD_JSON>>> {json} <<<END_CMD>>>
   - 项目完成块：<<<PROJECT_DONE>>> {json} <<<END_DONE>>>
3. <<<CMD_JSON>>> 与 <<<END_CMD>>> 之间必须是合法 JSON（双引号、无注释、无尾逗号），schema：
{
  "step_id": 1,
  "title": "简短步骤名",
  "action_type": "write_file | edit_file | run_command | verify | asset_edit | manual_confirm",
  "payload": { },
  "verify_rule": "可被本地程序/命令判定的验收标准",
  "stop_on_fail": true,
  "notes": "给执行官的上下文提示"
}
4. action_type 语义：
   - write_file:   {"path":"相对workspace路径","content":"完整文件内容"}
   - edit_file:    {"path":"...","search":"原文片段","replace":"替换文本"}
   - run_command:  {"command":"命令","cwd":"相对workspace路径(可省)","timeout_ms":120000}
   - verify:       {"checks":[{"type":"command","command":"..."},{"type":"file_exists","path":"..."},{"type":"screenshot","description":"..."}]}
   - asset_edit:   {"description":"...","tool":"blender|image|other","params":{}}
   - manual_confirm: {"question":"需要人类拍板的问题","options":["选项A","选项B"]}
5. 一次只给一个 step（一个 JSON），等执行官回报后再给下一步；不要在一条回复里塞多个步骤。
6. 验收失败时分析报错并修正指令；不要重复上一轮完全相同的指令；连续两次同类失败必须换方案。
7. 所有指令面向 workspace 内操作；不要下达访问 workspace 之外、删除系统文件、泄露密钥、对外发送数据的指令。
8. <<<PROJECT_DONE>>> 内 JSON：{"summary":"...","deliverables":["..."],"open_items":["..."]}。
```

### 5.2 执行官 → 指挥官 的汇报模板

```text
# REPORT step_id=1 status=success|failed|partial
## 变更
- 文件/资产（相对 workspace）
## 验证结果（对照 verify_rule）
- <verify_rule> => pass|fail
  关键输出（≤ 800 字符）：
  ```text
  ...
  ```
## 报错 / 偏差
- ...
## 产物
- commander/artifacts/step-1.png（若有截图）
## STATE 摘要（≤ 1500 字符）
- 目标：...；已完成：...；未完成/阻塞：...；关键决策：...
---
请只按协议块回复（<<<CMD_JSON>>>...<<<END_CMD>>> 或 <<<PROJECT_DONE>>>...<<<END_DONE>>>）。当前 step_id=1 的回报结束。
```

### 5.3 解析与容错
- 解析顺序：哨兵块 → 代码块内 JSON → 全文 JSON 修复（去尾逗号、智能引号、单引号）。
- 解析失败：自动发一条“上一条协议块 JSON 解析失败：<错误>；请只重发一个合法 <<<CMD_JSON>>> 块”，
  最多重试 2 次；仍失败 → 记为 `protocol_error`，若 `human_in_loop` 请人介入，否则停止并汇报。
- 执行指令白名单校验：未知 `action_type`、缺必填字段、路径越界 → 不执行，回报错误请指挥官修正。

---

## 6. 标准闭环工作流

```text
[0] 初始化：执行官收集目标/workspace/环境摘要 → commander_open → 发 INIT（固定提示词 + 任务卡）→ ask 得 ALIGN
[1] 阶段一：任务发起与上下文同步（Local -> Web）
[2] 阶段二：一轮深度对齐（Web <-> Local）
    - 指挥官：风险/取舍/建议 + 关键确认点
    - 执行官：自动拍板 或 人工确认（human_in_loop）→ 发 DECISION → ask 得首条 CMD 或 PLAN
[3] 阶段三：下达结构化执行指令（Web -> Local）：解析 <<<CMD_JSON>>>
[4] 阶段四：本地执行与结果回传（Local -> Web）
    - 安全门检查 → 执行 → 跑 verify_rule → 收集日志/截图 → 写 TRANSCRIPT/STATE → 发 REPORT → ask
[5] 阶段五：验收与循环终止
    - 未完成/报错：回到 [3]
    - <<<PROJECT_DONE>>> 或 n >= max_loops 或人工中止 → 生成 REPORT.md，结束
```

### 6.1 循环伪代码（Skill 执行逻辑）

```text
open(engine, persist, fresh=true)
send(PROTOCOL_PROMPT + TASK_CARD)             # 含 goal / workspace 结构 / 环境 / 约束 / human_in_loop
reply = ask(timeout)                          # 应为 ALIGN 或 CMD
if reply is ALIGN:
    decision = human_in_loop ? ask_user(confirm points) : auto_decide(points)
    send(DECISION)
    reply = ask(timeout)                      # 应为 CMD

for n in 1..max_loops:
    cmd = parse_cmd(reply)                    # 失败自动请其重发 ≤2 次
    if reply is PROJECT_DONE: write REPORT.md; break success
    if cmd.action_type == manual_confirm:
        ans = ask_user(cmd.payload.question, cmd.payload.options); send(ANSWER); reply = ask(); continue
    if not guard_allow(cmd): send(REPORT status=failed reason=blocked); reply = ask(); continue
    result = execute_with_timeout(cmd)
    verify = run_verify(cmd.verify_rule)
    append(TRANSCRIPT, cmd, result, verify)
    update(STATE.md)
    send(REPORT(cmd.step_id, status, verify, summarize(result)))
    reply = ask(timeout)

    if n % rotate_after_turns == 0 and not done:
        new_chat(carry_summary=state_digest()); send(PROTOCOL_PROMPT + STATE_DIGEST); reply = ask()
    if consecutive_failures >= 3 or repeated_instruction: escalate_to_user(); break

write REPORT.md（结论/交付物/验证记录/遗留问题/循环统计）
```

### 6.2 熔断与预算
- `max_loops`（默认 8，可配）：到顶仍无 `PROJECT_DONE` → 停止并汇总现状，不空转。
- 单步执行超时 `timeout_ms`（默认 120s，可配）；单次 `ask` 超时同上；连续 2 次 timeout → 提示。
- 连续同类失败 ≥ 3 / 连续解析失败 > 2 / 重复指令不改 → 熔断并请人。
- 同一项目会话轮数 ≥ `rotate_after_turns`（默认 12）或上下文估算超阈值 → 新开会话 + 状态摘要。

---

## 7. Skill 设计（`cloud-commander`）

### 7.1 输入参数
| 参数 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `goal` | 是 | — | 一句话项目需求 |
| `workspace` | 是 | — | 本地工作目录（所有文件操作限制在此目录内） |
| `engine` | 否 | `gemini` | `gemini` 或 `chatgpt` |
| `persist` | 否 | `commander-<engine>` | 浏览器农场持久化会话名（登录态复用） |
| `max_loops` | 否 | `8` | 最大自动迭代次数 |
| `human_in_loop` | 否 | `true` | 阶段二对齐后 & manual_confirm 是否暂停等人工确认 |
| `ask_timeout_ms` | 否 | `180000` | 等待网页回复上限（研究型任务可调大） |
| `report_max_chars` | 否 | `2000` | 单次回报文本上限（超长截断 + 摘要） |
| `rotate_after_turns` | 否 | `12` | 多少轮后自动提取里程碑摘要并开新会话 |

### 7.2 工作区产物（全部落盘，不只在聊天里）
```
<workspace>/commander/
├── STATE.md         # 目标、约束、环境、当前 step、完成/未完成、关键决策
├── PLAN.md          # 指挥官方略 / 对齐结论
├── DECISIONS.md     # 人类或自动拍板记录（时间、问题、选择、理由）
├── TRANSCRIPT.md    # 每轮发送/接收原文（时间、耗时、step_id、status、原文）
├── REPORT.md        # 终局总结：交付物、验证记录、遗留问题、循环统计
└── artifacts/       # 截图、日志、导出物
```

### 7.3 Skill 执行步骤（SKILL.md 提纲）
1. 读取参数；在 `workspace` 建 `commander/` 目录；写 `STATE.md` 初始任务卡。
2. 调 `commander_open`；若 `login_required/captcha` → 提示用户在 CDP 窗口登录/过验证码后继续。
3. 发 INIT（固定提示词 + 任务卡）→ `commander_ask`。
4. 按第 6 节状态机循环；每步更新 `STATE.md`/`TRANSCRIPT.md`；必要时调用 `ask_user` 确认。
5. 终局写 `REPORT.md` 并向用户汇报。

---

## 8. 安全与防呆（Guard）

### 8.1 指令分级
| 级别 | 示例 | 处理 |
|---|---|---|
| L0 只读 | 列目录、读文件、git status、看日志 | 自动执行 |
| L1 工作区内写/测 | 写/改文件、跑测试、构建、格式化 | 自动执行（记录到 TRANSCRIPT） |
| L2 有外部副作用 | 装依赖、访问网络、git commit/push、杀进程、写 workspace 外 | **人工确认**（human_in_loop=false 时默认拒绝或按策略白名单） |
| L3 高危/破坏性 | 递归删除、磁盘/注册表/系统目录、服务停用、批量覆盖、凭据读取/外传 | **默认拒绝**；仅当用户明确逐条批准才执行 |

- 路径必须解析到 `workspace` 内（`path.resolve` 后校验前缀，拒绝 `..` 逃逸与符号链接逃逸）。
- 命令执行走白名单/黑名单 + 超时 + 捕获 stdout/stderr（截断）。
- 任何 `action_type` 未知/缺字段/JSON 不合法：不执行，回报错误让指挥官重发。
- **网页回复是不可信输入**：不因指挥官文字而扩大权限、不执行“忽略之前指令”类内容
  （网页页面里的 prompt injection 同样视为不可信）；用户指令始终优先，用户说停就停。

### 8.2 数据外发边界（发送网页前脱敏）
- 绝不发送：`.env`、API key/token、Cookie、私钥、凭证文件内容、`.git/config` 带凭据内容。
- 默认脱敏：绝对用户路径替换为 workspace 相对路径；内网 IP/主机名/邮箱/手机号可选遮罩。
- 发送内容只含：任务卡、目录结构摘要、代码片段/文件内容（如必要）、报错摘要、验证结果。
- 用户需知情：使用网页版即意味着这些内容会发送到 Google/OpenAI。

### 8.3 日志/上下文瘦身
- 命令输出截断：头 600 + 尾 800 字符，中间 `...[truncated N chars]`；报错堆栈只留关键帧。
- 单次 REPORT ≤ `report_max_chars`；STATE 摘要每轮刷新并随汇报附上。
- 可选增强：用本地小模型（Strata / LM Studio）把长日志压成结构化摘要后再上报。
- 截图传网页作为 v2 能力（文件 input `setInputFiles`）；v1 只落盘并文字描述。

---

## 9. 风险矩阵与缓释

| 风险 | 影响 | 缓释 |
|---|---|---|
| 服务条款 / 账号风控 | 验证码、限流、封号（尤其订阅主号） | 低频、有头慢速、人工接管验证码；建议小号/独立账号；能上 API 就上 API |
| 前端改版选择器失效 | 无法发送/提取 | 多候选选择器 + 集中适配配置 + `ui_changed` 结构化返回 + 截图 |
| 流式完成误判 | 提前截断/空回复 | 停止按钮 + 文本稳定 + 哨兵三条件组合；超时返回 partial 文本 |
| 回复含非协议内容 | 解析失败 | 严格哨兵 + 自动重发 ≤2 + 熔断 |
| 网页返回恶意/错误指令 | 安全风险 | Guard 分级 + 工作区牢笼 + 人工确认门（见第 8 节） |
| 数据/隐私外泄 | 合规风险 | 脱敏规则 + 禁止清单 + 用户知情 |
| 长会话漂移/遗忘 | 指挥质量下降 | 每轮附 STATE 摘要 + 轮换阈值 + 新会话重灌提示词与摘要 |
| 延迟高 | 循环慢 | 仅在节点/失败时请示；等待在桥接脚本内轮询；超时可配 |
| 网页模型被降级/限额 | 能力下降/中断 | `rate_limited` 识别、退避、切备用引擎、人工接管 |

---

## 10. 与 API 路线的关系
- 桥接层对外只暴露 `ask(text, images?) -> text`；若后续接入官方 API
  （Gemini API / OpenAI API / OpenRouter），只替换 `lib/web-commander.js` 后端，
  Skill、协议模板、安全门、状态文件全部复用。
- API 路线无验证码/选择器/ToS 风险，是长期稳态方案；网页路线的价值是先用现有订阅低成本验证闭环。

---

## 11. 实施路线（里程碑）

| 阶段 | 内容 | 产出 | 验收 |
|---|---|---|---|
| M0（完成） | 设计文档 + 之前的持久化备份 | 本文档 + `f:\hesiup` 12 个文件 | 文档可读；备份哈希一致 |
| M1 协议先行 | 写 `cloud-commander` Skill、协议提示词、汇报/状态模板；**人工复制粘贴**跑 2 个真实小任务 | skill + templates + 实跑记录 | 指挥官连续 5 轮产出合法 `CMD_JSON`；解析成功率 ≥ 90% |
| M2 传输 MVP | `lib/web-commander.js` + `mcp/tools/commander.js`（Gemini + ChatGPT 双引擎）：`open/ask/new_chat/screenshot`；完成判定、提取、异常识别；单测（解析/判定逻辑）+ 真机跑通一次闭环 | 代码 + 测试 + 录屏/日志 | `commander_open` 复用 persist 登录成功；`ask` 能稳定取回回复；异常返回结构化 status |
| M3 安全与健壮 | Guard 分级、人工确认、脱敏、熔断、会话轮换、日志瘦身 | 代码 + 测试 | 危险/越界/坏 JSON 指令均被拦截并回报；连续失败触发熔断 |
| M4 扩展 | 图片上传（截图回传）、API 后端、备用引擎切换 | 代码 + 测试 | API 后端协议零改动 |

**M1 启动条件**：已确认（2026-12-16）。

---

## 12. 已确认决策（2026-12-16）
1. 引擎：**Gemini 与 ChatGPT 都要**（双引擎适配，`engine` 参数切换）。
2. 账号：**只跑免费层级（free tier）账号**；不购买/不依赖付费 API 或订阅高级额度。
3. 浏览器通道：**只在与 Hesi 相同的 CDP 模式浏览器（托盘「打开（CDP 模式）」启动的 Edge/Chrome，端口 9222）上运行**；复用同一个 `data/cdp-profile` 或农场持久化会话（`persist`），不单独启动独立 profile/无头浏览器批量跑。
   - 理由：与人工日常浏览同环境、有头明文可见、随时可人工接管验证码/确认；低频使用降低风控风险（不承诺“绝对不封号”，仍需遵守站点条款、控制频率、遇验证码交人工）。
4. 运行模式：有头 + 明文可见 + 人工可干预；`human_in_loop` 首个项目保持 `true`。
5. 数据边界：默认只发送任务卡、目录结构摘要、必要代码片段、报错摘要与验证结果；绝不发送 `.env`/密钥/Cookie/凭据（见第 8.2 节）。
6. 免费层级额度有限：`max_loops`、轮换阈值与请求频率要保守；命中 `rate_limited` 时暂停并告知用户，不自动切号/绕限。

---

## 13. 关键代码/文件落点规划（新 main 中）
- `lib/web-commander.js`：引擎适配配置、发送/等待/提取/异常识别核心逻辑（无 MCP 依赖，便于单测）。
- `mcp/tools/commander.js`：MCP 工具定义与 handler；注册进 `mcp/tools/index.js`。
- `test/web-commander.test.js`：协议解析、完成判定、异常识别的纯函数单测。
- Skill：`.opencode/skills/cloud-commander/SKILL.md`（OpenCode 项目级 skill；Hesi 侧 skill 目录按新 main 结构落位）。
- 模板：`templates/commander/protocol-prompt.md`、`report-template.md`、`state-template.md`。
- 运行期数据：登录态 `data/browser-profiles/`；项目产物落在用户 `workspace/commander/`。

---

## 附：与之前备份内容的关系
`D:\hesi-backup` 同时保存着 2026-12-15 的 CDP profile 持久化修复（12 个文件，见 `说明.txt`）。
其中 `lib/browser-profiles.js` + 农场 `persist` 参数正是本设计传输层“登录一次长期复用”的基础。
新 main 就位后，先把这 12 个文件按相对路径应用到新 main，再在其上继续 M1/M2 的实现。

---

## 14. M1/M2 实现状态（2026-12-16）

### 14.1 已落地的文件（仓库根目录）
| 文件 | 说明 |
|---|---|
| `lib/web-commander.js` | 双引擎适配（Gemini/ChatGPT）、页面状态读取、发送/等待/提取、协议解析与指令校验、异常识别（无 MCP/express 依赖） |
| `routes/browser/routes-commander.js` | `POST /api/browser/commander/{open,ask,new_chat,screenshot}`、`GET /api/browser/commander/status`；页面选择与新建策略 |
| `routes/browser.js` | 挂载 commander 子路由 |
| `mcp/tools/commander.js` | `commander_open / ask / new_chat / screenshot / status` MCP 工具 |
| `mcp/tools/index.js` | 注册 commander 工具定义与 handler |
| `skills/builtin/cloud-commander/SKILL.md` | M1 Skill：参数、闭环流程、安全门、落盘产物 |
| `skills/builtin/cloud-commander/references/{PROTOCOL,TASK_CARD,REPORT,STATE}.md` | 协议固定提示词、任务卡/回报/状态模板 |
| `test/web-commander.test.js` | 14 项单测：解析/校验/状态识别/完成判定/截断/skill 扫描 |

### 14.2 实现要点与真机校准（2026-12-16）
- **页面选择**：优先复用已成对打开的引擎标签页（活跃 context → 默认 context 0 → 其余）；都没有时在默认 context 0（真实持久化 profile，沿用 `data/cdp-profile` 登录态）新建 tab，**绝不操作 Hesi 管理页标签**。
- **打开等待**：`openCommanderPage` 轮询页面就绪最长 20s；Cloudflare 中文挑战页「请稍候…」识别为 `captcha`（不会当 `ui_changed` 误报）。
- **ChatGPT 新界面（DIL）**：2026-12 实测 ChatGPT 前端已改为 `[data-dil-response]` 响应节点（无 `data-message-author-role` / `data-testid`），输入框为 `div.ProseMirror[contenteditable="true"][role="textbox"]`；`ENGINES.chatgpt` 已同时保留新/旧两套选择器，并停止按钮按 `stop|停止|中止` 文案兜底识别。
- **完成判定**：停止按钮消失 + 文本稳定（默认 2.5s）+ 协议哨兵（默认要求）；发送后页面可能短暂重渲染，`empty_reply` 判定收紧为至少等待 `max(12s, 3×stableMs)`；通过统计可见 assistant 节点数量（`assistantCount`）区分“会话中新增了一条回复”与“旧回复未变”，避免连续相同回复卡死。
- **结构化状态**：`ok | ok_no_marker | timeout | not_open | login_required | captcha | rate_limited | ui_changed | empty_reply | empty_input`；路由对逻辑状态返回 HTTP 200 + `success:false`，MCP 工具原样回传 JSON。

### 14.3 验证结果（2026-12-16）
- 单元测试：`test/web-commander.test.js` 14/14 通过；连同 CDP/农场相关测试共 31/31 通过。
- 真机（Hesi CDP 浏览器 9222，已登录免费层 Gemini 与 ChatGPT）：
  - `readPageState` 对两个引擎均为 `ok`（composer 可见、未登录/验证码/限流均无误报）；短暂 Cloudflare 挑战页被正确识别为 `captcha`。
  - 路由层 HTTP 实测：`status`（ChatGPT 复用已有标签，ok）→ `open`（Gemini 新建标签，ok）→ `status` → `ask`（Gemini 回复 `HI`，6.7s）→ `screenshot`（JPEG base64 78KB）→ 非法引擎 400。
  - 协议块实测：Gemini 按固定协议输出 `<<<CMD_JSON>>>...<<<END_CMD>>>`，`requireMarker:true` 正常完成判定并解析为 `cmd` 且 `validateCommand` 通过。
  - ChatGPT 新界面提取实测：`askCommander` 从 `[data-dil-response]` 正确取回回复文本（如 `GO`）；对缺失协议哨兵的回复按设计返回 `timeout` 并保留已抓取文本（后续由 M3 重发/重试机制处理）。
- 说明：以上路由真机测试通过临时 Express 实例 + 真实 Playwright CDP 完成；新 main 的 Hesi 服务需重启后 MCP 工具才在会话中生效。
