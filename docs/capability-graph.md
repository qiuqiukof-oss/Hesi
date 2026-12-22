# Hesi 能力图(Capability Graph)

> Phase 0 交付物(2026-08-16)。目标:标注 Hesi 所有模块的三角色(Service Definition / Provider / Consumer),为 Phase 3(Cordis 共存)与 Phase 4(基础设施治理)提供 seam 依据。
> 三角色定义:
> - **SD(Service Definition)**:能力接口/契约定义(谁声明"有这个能力")
> - **P(Provider)**:接口实现(谁真正干活)
> - **C(Consumer)**:消费方(谁调用这个能力)
> 多 Provider 标记:⚠️ = 存在 2+ 实现(治理候选,见 Phase 4);✅ = 单一实现。

---

## 1. 核心服务 seam 总览

| # | Seam(能力) | SD(定义处) | Provider(s) | Consumer(s) | 多实现 |
|---|---|---|---|---|---|
| S1 | 认证(会话/令牌) | `lib/auth/session.js` | `lib/auth/session.js`(createSession/requireAuth)、`lib/auth/accounts.js`(账号源)、`lib/auth/idp.js`(可选 IdP) | `routes/auth.js`、`ws-handler.js`(握手)、全部受保护路由 | ⚠️ token 会话 + legacy QCLI token 双轨 |
| S2 | 授权(RBAC) | `lib/auth/rbac.js`(ROLE_PERMISSIONS) | `lib/auth/rbac.js`(can/requireRole)、`lib/route-guard.js`(requireRoleByMethod) | 全部受保护路由 + wsCan(ws/message-dispatch) | ✅ |
| S3 | 来源信任分层 | `lib/channel-policy.js`(Phase 2.5) | `lib/channel-policy.js` + `lib/exposure.js`(isLoopbackRequest) | `ws-handler.js`(握手)、`ws/message-dispatch.js`(wsCan)、`lib/auth/session.js`(requireAuth) | ✅ |
| S4 | 命令策略 | `mcp/security/policy.js`(checkCommand/evaluateAiExec) | ⚠️ `mcp/security/policy.js` + `lib/permission-tier.js`(双策略引擎) | PTY 执行(`ws/pty.js`、`ws/pty-policy.js`)、AI exec、`lib/agent-sandbox.js`、`local-agent/lib/scope-policy.js` | ⚠️ **双引擎(Phase 4 治理项 #3)** |
| S5 | 计划调度 | `lib/scheduler.js` | ⚠️ `lib/scheduler.js` + `lib/automation-scheduler.js`(双调度器) | `routes/automations.js`、`routes/ai-tools/run-plan.js`、`server.js`(listen 回调 T1/T2) | ⚠️ **双调度器(Phase 4 治理项 #4)** |
| S6 | WS 消息分发 | `ws/message-dispatch.js`(注册表,Phase 2) | `ws/message-dispatch.js` 的 `registerWSHandler`(30 个内置 handler + 插件可注册) | `ws-handler.js`(唯一调用方) | ✅(注册表化后天然多 Provider) |
| S7 | 事件总线 | `lib/event-bus.js`(Phase 1) | `lib/event-bus.js`(EventEmitter 单例) | 6 个 emit 点(audit/policy×2/approval×2/ws:before-dispatch)+ 插件 | ✅ |
| S8 | 审计 | `lib/audit.js`(log/事件) | `lib/audit.js` + `mcp/security/audit.js`(MCP 侧) | `lib/auth/session.js`、`routes/*`、`mcp/*` | ⚠️ 双实现(Hesi + MCP 侧) |
| S9 | 审批 | `lib/approvals.js`(withOwnerApproval)、`lib/plan-approval.js`(registerApproval) | 同上(双入口各自实现) | `routes/approvals.js`、`routes/ai-tools/run-plan.js`、`routes/inventory/*`(过账) | ⚠️ 双入口(事件已桥接,见 M1) |
| S10 | 文件沙箱/路径守卫 | `lib/path-guard.js`、`lib/path-safe.js` | `lib/workspace.js`、`lib/workspace-index.js`、`lib/agent-sandbox.js`、`local-agent/lib/scope-policy.js` | `routes/fs.js`、AI 工具(file 读写)、`ws/web-executor.js` | ⚠️ 多实现(normPath/globToRegExp 拷贝,Phase 4 治理项 #1) |
| S11 | LLM 流式 | `lib/llm-provider/provider-registry.js`(provider 注册表) | ⚠️ `routes/chat/stream-openai.js` + `stream-anthropic.js` + `lib/llm-provider/*`(provider-client/config/health 多实现) | `routes/chat/index.js`、`routes/chat/discuss.js`、`routes/ai-tools/*` | ⚠️ 多 provider(BYOK 设计) |
| S12 | 专家/技能 | `ws/experts.js`(ExpertRegistry)、`ws/expert-schema.js` | `routes/experts.js`、`routes/expert-market.js`、`ws/expert-import.js` | `routes/chat/*`(persona 注入)、前端专家广场 | ✅ |
| S13 | MCP 服务 | `mcp/index.js` | `mcp/tools/registry.js` + `mcp/resources/registry.js` + `mcp/security/*` | `routes/mcp-connectors.js`、`routes/mcp-status.js`、`lib/mcp-process.js` | ✅ |
| S14 | 进销存(ERP) | `routes/inventory/domain.js`(单据/库存域模型) | `routes/inventory/store.js` + `ledger.js`(过账引擎)+ `reports.js` | `routes/inventory/index.js`、`routes/inventory/ai-tools.js`、`routes/inventory/import.js` | ✅(可移植模块) |
| S15 | 工作区实时协作 | `ws/context-store.js`(subscribe pattern) | `lib/workspace-sync.js` + `lib/workspace-nodes.js` + `lib/table-store.js` | `routes/workspace*.js`、`routes/tables.js`、WS 推送 | ✅ |
| S16 | Mesh 加密通讯 | `lib/mesh/protocol.js` | `lib/mesh/hub.js` + `lib/mesh/crypto.js` + `lib/mesh/identity.js` | `ws/message-dispatch.js`(mesh:* 中继)、`routes/chat/*`、前端 WebCrypto | ✅(依赖 HTTPS,wss 下 crypto.subtle 可用) |
| S17 | 跨会话记忆 | `lib/memory/schema.js`、`lib/memory/index.js` | `lib/memory/storage.js` + `recall.js`(BM25)+ `profile.js` + `compaction.js` + `llm-bridge.js` | `routes/chat/*`(记忆注入)、`lib/assistant-profile.js` | ✅(`HESI_MEMORY_ENABLED=0` 可整体关闭) |

---

## 2. 治理候选 seam 明细(Phase 4 依据)

### ✅ G1 — 双策略引擎统一接口(2026-08-16 完成)
- **SD**:命令/工具执行许可判定(allow/deny/ask)
- **P1**:`mcp/security/policy.js` — DEFAULT_POLICY(blocklist)+ AI_EXEC_ALLOWLIST + checkCommandInternal/evaluateAiExecInternal(M1 已 wrapper 化)
- **P2**:`lib/permission-tier.js` — 权限分层(execScopeDecision 等,exec-surface-hardening 测试覆盖)
- **消费**:`ws/pty-policy.js`(PTY 启动前)、`lib/agent-sandbox.js`(AI exec)、`local-agent/lib/scope-policy.js`(路径作用域)、AI 工具链
- **已完成**:新建 `lib/policy-service.js`(29 导出):统一入口 `decide(ctx)`(契约:传 kind + 参数字段,内部路由到两引擎;未知 kind 抛错)+ 两引擎全部函数透传(方案 §Phase 4 #3);15 文件 17 处消费方改 import(agent-pool/plan-policy/terminal/web-fetch/run-plan/dispatch/chat-index/chat-tools/chat-utils/permissions/tools/pty-policy/orchestrator/message-dispatch);引擎文件零改动
- 验证:`node --check` 18 变更文件全过 + 全量回归与基线逐字段一致(tests 2172/fail 14/skipped 4 全同,失败清单行号全同,零新增)

### ✅ G2 — 双调度器统一接口(2026-08-16 完成)
- **SD**:定时任务触发
- **P1**:`lib/scheduler.js` — 计划执行(cron 式)
- **P2**:`lib/automation-scheduler.js` — 自动化任务调度(60s tick,零依赖 rrule)
- **消费**:`routes/automations.js`、`server.js` listen 回调
- **已完成**:新建 `lib/schedule-service.js`(15 导出):统一入口 `startScheduleService({source:'pending-plans'|'automations',...})`(source 校验 + 降级 try/catch 保留)+ `runNow(id)`(方案 §Phase 4 #4);server.js 两处接线改 `startScheduleService`,routes/automations.js 改 `runNow`;调度器文件零改动
- 验证:`node --check` 18 变更文件全过 + 全量回归与基线逐字段一致(零新增)

### ✅ G3 — isLoopback 三处重复(2026-08-16 完成)
- `lib/access-auth.js:42` `isLoopbackAddr(addr)`(IPv4/IPv6 回环判定)
- `lib/access-auth.js:56` `isLoopbackOrigin(origin)`(URL 源判定)
- `lib/exposure.js:92` `isLoopbackRequest(req)`(请求级判定,含 x-forwarded-* 反代识别)
- **消费**:access-auth 令牌豁免、exposure 机主判定、channel-policy 来源分层(Phase 2.5)
- **已完成**:抽 `lib/utils/network-utils.js`(3 导出,方案 §Phase 4 #2);access-auth.js / exposure.js 改为 re-export,导出面不变;channel-policy(Phase 2.5)已消费
- 验证:定向回归 20/20 通过(access-auth / exposure / channel-policy / 相关路由)

### ✅ G4 — 路径工具拷贝(2026-08-16 完成)
- `normPath/globToRegExp/matchDenyPath` 在 `local-agent/lib/scope-policy.js` 与 `lib/permission-tier.js` 各有一份(已消除)
- **已完成**:抽 `lib/utils/path-utils.js`(方案 §Phase 4 #1);permission-tier 改为消费;scope-policy 因自包含分发约束(员工机独立分发、仅依赖 ws)保留 **vendor 副本**,头部注释已标注与 path-utils 逐字节一致(5 函数字节级校验通过)
- 验证:permission-tier.test 32/32 + 定向回归 114 项仅 2 项基线已知失败(exec-surface-hardening / cli-control-sandbox 文案断言漂移,与本次无关)

### ✅ G5 — DATA_DIR 散落(2026-08-16 完成)
- `data/` 路径拼接分散在多个模块;`lib/config.js` 持有 DATA_DIR 单例(S4)
- **已完成**:`lib/config.js` 新增导出 `dataPath(...segments)` 工具函数(方案 §Phase 4 #5),18 处消费点收敛:`lib/workspace.js`、`workspace-index.js`、`workspace-nodes.js`、`table-store.js`、`mesh/identity.js`、`blackboard.js`、`bot-config.js`、`kb-bridge-token.js`、`llm-provider/provider-config.js`、`memory/config.js`、`ws/experts.js`、`ws/expert-import.js`、`ws/automations.js`、`ws/automation-templates.js`、`skills/registry.js`、`routes/workbuddy-hub.js`、`routes/finance/store.js`、`routes/inventory/compat.js`
- **保留项**:`HESI_BLACKBOARD_DIR` / `HESI_MEMORY_DIR` / `HESI_BOT_CONFIG` / `HESI_LLM_PROVIDERS_CONFIG` 环境变量覆盖优先;`routes/inventory/compat.js` 因可移植红线(不 import 宿主专属模块)用 try/require `lib/config` 回退 env/cwd;`scheduler.js` / `automation-scheduler.js` / `plan-store.js` 的 cwd 参数为刻意测试缝,不收敛
- 验证:`node --check` 19 文件全过 + 定向测试 190/190 通过 + 全量回归 pass1 1524/1538、pass2 623/627 与基线完全一致(零新增)

---

## 3. 插件化 seam 现状(Phase 3 挂载点)

| Seam | 现状 | Cordis 挂载后 |
|---|---|---|
| 插件加载 | `routes/plugin-loader.js` + `registrars.js`(6 类:CLI/Workflow/AITool/Route/Preset/MCP)+ `lifecycle.onLoad` | compatAdapter 翻译 plugin.json → Cordis bundle,双轨并行 |
| WS 消息 | `registerWSHandler`(Phase 2)已暴露运行期注册 | 插件直接注册自定义消息类型 |
| 事件 | `lib/event-bus.js`(Phase 1)6 点 emit | 插件订阅任意事件 |
| 前端 UI | `loadPluginUIs()`(fetch /api/plugins → 动态 script)| 不动(Phase 6 远期) |

**兼容边界(compat adapter 必须守住)**:
1. `/api/plugins` 响应格式不变(前端 loadPluginUIs 断链风险)
2. `cli-registry.json` 持久化路径不变
3. Express 路由不可动态卸载(热重载只清 require.cache)
4. `lifecycle.onLoad` 保持同步语义

---

## 4. 安全硬核(刻意不插件化)

| 项 | 位置 | 理由 |
|---|---|---|
| DEFAULT_POLICY 规则集 | `mcp/security/policy.js` | 安全基线保持硬编码(方案 §0.1 #3) |
| AI_EXEC_ALLOWLIST | `mcp/security/policy.js` | 同上 |
| L0 审计 | `lib/audit.js` | 同上 |
| RBAC 角色权限矩阵 | `lib/auth/rbac.js` | 授权核心不开放 |

---

## 5. 验收自检

- [x] 覆盖全部核心模块(15 个 seam)
- [x] 每个 seam 标出 SD/P/C 三角色
- [x] 多 Provider 场景全部 ⚠️ 标记(6 处:认证双轨、双策略、双调度、双审计、双审批、LLM 多 provider)
- [x] 治理候选(Phase 4)单独成节,G1-G5 与方案 §Phase 4 动作一一对应
- [x] 插件化挂载点(Phase 3)与安全硬核边界明确

> 下一步:G1/G2 已按用户指示完成接口对齐(2026-08-16),Phase 4 基础设施治理 **G1-G5 全部完成** → 可进 Phase 3 Cordis 共存(需 `@deepseek-ai/dsh` 0.1.0-rc.6 评估)。