/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Route Aggregator — mount all route modules on the Express app
// ============================================================
const path = require('path');
const { createRateLimiter } = require('../rate-limiter');
const { createRouter: createCLIRouter } = require('./clis');
const { createRouter: createFolderRouter } = require('./folders');
const { createRouter: createUploadRouter } = require('./upload');
const { createRouter: createChatRouter } = require('./chat/index');
const { createRouter: createAgentRouter } = require('./agents');
const { createRouter: createAgentInstallRouter } = require('./agent-install');
const { createRouter: createWorkflowRouter } = require('./workflows');
const { createRouter: createSettingsRouter } = require('./settings');
// Phase2 per-user：个人设置（主题）轻量路由
const { createUserSettingsRouter } = require('./user-settings');
const { createRouter: createPermissionsRouter } = require('./permissions');
const { createRouter: createWSTypesRouter } = require('./ws-types');
const { createRouter: createPresetsRouter } = require('./presets');
const { createRouter: createProjectRouter } = require('./project');
const { createRouter: createToolsRouter } = require('./tools');
const { createMemoryRouter } = require('./memory');
const { createRouter: createFinanceRouter, setupPageRoutes: setupFinancePageRoutes } = require('./finance');
const { createRouter: createTablesRouter, setupPageRoutes: setupTablesPageRoutes } = require('./tables');
const { createRouter: createWorkspaceNodesRouter, setupPageRoutes: setupWorkspaceNodesPageRoutes } = require('./workspace-nodes');
const { createRouter: createBrowserRouter } = require('./browser');
const { createRouter: createBrowserScriptsRouter } = require('./browser-scripts');
const createMcpStatusRouter = require('./mcp-status');
const { createRouter: createPluginMarketRouter } = require('./plugin-market');
const { createRouter: createWorkbuddyHubRouter } = require('./workbuddy-hub');
const { createRouter: createMcpConnectorsRouter } = require('./mcp-connectors');
const { createRouter: createApprovalsRouter } = require('./approvals');
const { createRouter: createSkillsRouter } = require('./skills');
const { createRouter: createExpertsRouter } = require('./experts');
const { createRouter: createExpertMarketRouter } = require('./expert-market');
const { createRouter: createAutomationsRouter } = require('./automations');
const { createRouter: createAutomationTemplatesRouter } = require('./automation-templates');
const { createRouter: createInventoryRouter } = require('./inventory');
const { createRouter: createTtsRouter } = require('./tts');
const { createRouter: createRateLimiterRouter } = require('./rate-limiter');
const { createRouter: createBotsRouter } = require('./bots');
const { createRouter: createLlmProvidersRouter } = require('./llm-providers');
const { createRouter: createLocalAgentRouter } = require('./local-agent');
const { PluginLoader } = require('./plugin-loader');
// ── Enterprise platform routers (security / commercial / data workflows) ──
const { createRouter: createAuthRouter } = require('./auth');
const { createRouter: createAuditAdminRouter } = require('./admin/audit');
const { createRouter: createFeaturesRouter } = require('./features');
const { createRouter: createLicenseRouter } = require('./license');
const { createRouter: createTelemetryRouter } = require('./telemetry');
const { createRouter: createMetricsRouter } = require('./metrics');
const { createRouter: createBlackboardRouter } = require('./blackboard');
const { createRouter: createTeamsRouter } = require('./teams');
const { createRouter: createRoundtableRouter } = require('./roundtable');
const { createRouter: createWorkspaceRouter } = require('./workspace');
const { createRouter: createFsRouter } = require('./fs');
const { createRouter: createPlanRouter } = require('./ai-tools/plan-routes');
// DSH（DeepSeek Harness）引擎路由——进程内（dsh2）+ 子进程（dsh）双形态
const { createRouter: createDshRouter } = require('./dsh');
const { createRouter: createDsh2Router } = require('./dsh2');
// Phase-2 #7 split: formerly-inline routes extracted to keep this aggregator lean.
const createGalleryRouter = require('./gallery');
const createCapabilitiesRouter = require('./capabilities');
const createPluginManagementRouter = require('./plugin-management');
// Optional access-token protection for sensitive HTTP routes.
// No-op unless QCLI_ACCESS_TOKEN is set (loopback clients exempt by default).
const { requireToken } = require('../lib/access-auth');
// Global auth baseline (M1): enforces token for *remote* clients on ALL /api
// routes when QCLI_ACCESS_TOKEN is set, except an explicit allowPublic list.
// Fail-open when unset → local mode behavior unchanged.
const { createAuthBaseline } = require('../lib/auth-baseline');
// Session auth (multi-user / enterprise mode). Local mode passes through.
const { requireAuth, requireRole, requireRoleByMethod } = require('../lib/auth/session');
// mountGuard：把权限闸绑定到「它守护的那个 router」，而不是整个 '/api' 前缀。
// 不用它的话，先注册的路由器的闸会拦下发往后面所有路由器的请求（见该模块头注释）。
const { mountGuard } = require('../lib/auth/mount-guard');

// ──────────────────────────────────────────────
// Rate limiter instances (shared across route modules)
// ──────────────────────────────────────────────
// NOTE:
//   - apiLimiter (600/60s) applies to ALL /api/* routes EXCEPT chat.
//   - Chat is intentionally placed BEFORE apiLimiter so it only uses chatLimiter (300/60s).
//   - This prevents double-limiting and avoids /api/chat/status bursts burning global quota.
const apiLimiter = createRateLimiter({ windowMs: 60000, max: 600, message: 'API rate limit exceeded (max 600 req/min)' });
const uploadLimiter = createRateLimiter({ windowMs: 60000, max: 10, message: 'Upload rate limit exceeded' });
const discoverLimiter = createRateLimiter({ windowMs: 60000, max: 10, message: 'Discovery already running, please wait' });
const chatLimiter = createRateLimiter({ windowMs: 60000, max: 300, message: 'Chat rate limit exceeded (max 300 requests/min)' });

// ──────────────────────────────────────────────
// Global plugin system (single instance, shared across modules)
// ──────────────────────────────────────────────
/**
 * @type {PluginLoader|null}
 * Set by setupRoutes() when an Express app is provided.
 */
let _pluginLoader = null;

/**
 * Get the global PluginLoader instance.
 * Returns null if setupRoutes() has not been called yet.
 */
function getPluginLoader() {
  return _pluginLoader;
}

/**
 * Mount all API routes on the given Express application.
 *
 * @param {express.Application} app
 * @param {object}              [opts]
 * @param {Function}            [opts.broadcastFn]  — WS broadcast for tool metrics
 * @param {object}              [opts.toolRegistry]  — ToolRegistry for AI tool registration
 * @param {object}              [opts.presetLoader]  — preset-loader module
 * @returns {{ pluginLoader: PluginLoader }}  — plugin loader instance
 */
function setupRoutes(app, opts = {}) {
  const { broadcastFn, toolRegistry, presetLoader, mcpStatusOpts, workspaceHub } = opts;

  // ── Cookie parser (zero-dep): populate req.cookies for session auth ──
  // session.js reads req.cookies.hesi_session, but cookie-parser isn't wired
  // anywhere. Minimal RFC6265-style parser; sufficient for our own cookie.
  app.use((req, res, next) => {
    const raw = req.headers.cookie;
    if (raw) {
      const cookies = {};
      for (const part of raw.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        let v = part.slice(idx + 1).trim();
        if (v.charCodeAt(0) === 34 /* " */ && v.charCodeAt(v.length - 1) === 34) v = v.slice(1, -1);
        try { cookies[k] = decodeURIComponent(v); } catch { cookies[k] = v; }
      }
      req.cookies = cookies;
    } else {
      req.cookies = {};
    }
    next();
  });

  // ── 认证路由（login/bootstrap/status）必须最先挂载，先于任何带 requireAuth 的 /api 挂载 ──
  // app.use('/api', ...) 是前缀匹配：若排在 CLI/agent/chat 等之后，那些路由里的
  // requireAuth 会泄漏到 /api/auth/*，把登录 / 首次设置 401 拦死。
  app.use('/api/auth', createAuthRouter());
  // 透明登录（v0.9.3）：除 /api/auth 外，所有 /api 路由在非回环时要求有效会话；
  // 回环（本机）自动 admin，零摩擦。
  // 例外：机器人平台 webhook 回调（/api/bots/<platform>/webhook）由适配器内的
  // 签名校验负责鉴权（fail-closed），平台服务器无法携带 HESI 会话，若经 requireAuth
  // 会被 401 拦死 → 此处显式放行，其余 /api 路由行为不变。
  const BOT_WEBHOOK_RE = /^\/bots\/[^/]+\/webhook$/;
  const isBotWebhookPath = (req) => {
    const p = req.path || (req.originalUrl || '').split('?')[0];
    return BOT_WEBHOOK_RE.test(p) || /^\/api\/bots\/[^/]+\/webhook$/.test(p);
  };
  app.use('/api', (req, res, next) => {
    if (isBotWebhookPath(req)) return next();
    return requireAuth(req, res, next);
  });

  // ── Chat routes go BEFORE global apiLimiter to avoid double-limiting ──
  // Chat has its own chatLimiter (300/60s). By registering before apiLimiter,
  // /api/chat/* requests only go through chatLimiter, preventing /api/chat/status
  // polling bursts from burning the global API budget.
  app.use('/api', mountGuard(chatLimiter, requireAuth, createChatRouter({ broadcastFn })));

  // ── Rate limiter stats route goes BEFORE apiLimiter to avoid catch-22 ──
  // If the global limiter is overwhelmed, we still need to access the stats
  // endpoint to diagnose the issue. Lightweight endpoint, no per-request limit.
  app.use('/api', createRateLimiterRouter());

  // ── Global rate limiter for all non-chat /api/* routes ──
  app.use('/api', apiLimiter);

  // ── M1: Auth baseline (global token enforcement edge) ──
  // Mounted AFTER chat/rate-limiter so chat keeps its current (ungated) behavior,
  // but every other /api route is now gated for remote clients when a token is set.
  // allowPublic is empty by default → fail-closed: the previously-unguarded
  // endpoints (tts / gallery / skills / experts / capabilities) now also require
  // the token for remote access, closing the coverage gap. Local loopback stays
  // exempt. Set QCLI_PUBLIC_PATHS (comma-separated) to widen intentionally.
  const authBaseline = createAuthBaseline({
    allowPublic: (process.env.QCLI_PUBLIC_PATHS || '')
      .split(',').map((s) => s.trim()).filter(Boolean),
    // bot webhook 回调例外：与企业模式全局 requireAuth 放行一致，平台服务器无 HESI 会话
    // / 实例令牌，鉴权由适配器内签名校验负责（fail-closed）。
    isWebhook: isBotWebhookPath,
  });
  app.use('/api', authBaseline);

  // ── 权限闸统一按「方法级」判定（见 lib/auth/session.js#requireRoleByMethod）──
  // 写方法要 *:write，只读 GET 只要对应的 *:read；否则 viewer/guest 会被连坐 403，
  // 看不到专家 / 表格 / 文档 / 模型列表，只读角色形同废号。
  // read 用 files:read 的，都是会暴露宿主机绝对路径或文件内容的接口（guest 无此权限）。
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createCLIRouter({ discoverLimiter })));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'files:read'), createFolderRouter()));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'files:read'), createUploadRouter({ uploadLimiter })));
  // Agent 列表：只有 GET，但返回体含 agent 定义与工作目录 → 至少要登录 + workspaces:read
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createAgentRouter()));
  // P3-2（2026-08-12）：agent-install 触发服务器端 npm install（postinstall = 服务器进程权限任意代码），
  // 安装(POST)收紧为 config:write（仅 admin；leader 无 config:write → 天然不可装），杜绝 user 角色装 Agent。
  // 但 GET /agents/install/registry 与 /status 仅是「查看可装清单/状态」（只读），改用 requireRoleByMethod：
  // GET→config:read（员工/viewer 可看，符合方案3「员工可用/可见 CLI」），POST 安装→仍 config:write。
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createAgentInstallRouter({ broadcastFn })));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createWorkflowRouter()));
  // 设置：GET 导出含 CLI 本机绝对路径 / env 含 PATH 主机名 → 读也要 files:read
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'files:read'), createSettingsRouter()));
  // Phase2 per-user：个人设置（主题）走独立轻量路由——仅要求登录（任何用户存自己的），
  // 不落 config:write 闸（否则普通用户改不了自己的主题）。须在主 settings 路由之前挂载。
  app.use('/api', mountGuard(requireToken, requireAuth, createUserSettingsRouter()));
  // 权限三档「可见性」接口：只读解析 + 预览，不持久化（档位仍存前端 localStorage）
  app.use('/api', mountGuard(requireToken, createPermissionsRouter()));
  app.use('/api', mountGuard(requireToken, createWSTypesRouter()));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createPresetsRouter()));
  // 项目分析：/project/analyze 与 /project/path 都会回带宿主机绝对路径 → 读要 files:read（访客无）
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'files:read'), createProjectRouter()));
  app.use('/api/tts', createTtsRouter());
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createLlmProvidersRouter()));
  // tools：POST exec/write-file 是 RCE 面，GET read-file/list-dir 是文件读取面
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'files:read'), createToolsRouter()));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'files:read'), createWorkspaceRouter()));
  // 文件系统浏览：写要 workspaces:write；读（dirs / md-read）要 files:read → guest 挡住，viewer 可看
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'files:read'), createFsRouter()));
  // 记忆库含 DELETE 事实 / 清空偏好 / 删会话等破坏性写操作，只读角色不得触碰
  app.use('/api/memory', requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createMemoryRouter());
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createFinanceRouter()));
  // 表格与内容工作区含删除/写盘能力，与 /api/workspace、/api/fs 等敏感路由
  // 对齐 requireToken 挂载策略（QCLI_ACCESS_TOKEN 未设置时是无操作中间件，
  // 回环默认豁免，本地模式行为不变；设了 token 且端口暴露时这些接口不再裸奔）。
  // 表格/文档是 viewer 的核心可见内容：GET 放到 workspaces:read（viewer、guest 都能看），
  // 增删改仍需 workspaces:write。
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createTablesRouter({ workspaceHub })));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createWorkspaceNodesRouter({ workspaceHub })));
  // 浏览器自动化涉及 RCE 风险：写死 workspaces:write（连 GET 脚本列表也不给只读角色，
  // 因为脚本内容本身就是可执行载荷）
  app.use('/api', mountGuard(requireToken, requireAuth, requireRole('workspaces:write'), createBrowserRouter()));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRole('workspaces:write'), createBrowserScriptsRouter()));
  // ── Bot 接入（通讯接入 A）──
  // webhook 端点（/api/bots/<platform>/webhook）绕过全局 requireAuth：平台服务器
  // 回调无法携带 HESI 会话，鉴权由各平台适配器内的签名校验负责（fail-closed）。
  // 该放行由上方全局 requireAuth 包装中间件统一处理，此处无需额外处理。
  // 内部 /api/bots/dispatch 端点在本机回环使用，由路由内部做回环+token 双重校验。
  app.use('/api', createBotsRouter());
  if (mcpStatusOpts) {
    app.use('/api', createMcpStatusRouter(mcpStatusOpts));
  }
  setupFinancePageRoutes(app);
  setupTablesPageRoutes(app);
  setupWorkspaceNodesPageRoutes(app);

  // ── Local Agent（C 方案）：设备令牌签发，复用登录会话身份 ──
  // 落在 requireAuth 之上（任何登录用户可为自己签发）；服务端不维护设备表，
  // 在线状态由 ws-handler 的 registry 内存维护。
  app.use('/api/local-agent', mountGuard(requireToken, requireAuth, createLocalAgentRouter()));

  // ── Mesh 去中心化通讯（P1）──
  app.get('/mesh-lib/crypto.js', (req, res) => {
    // __dirname 是 routes/，文件实际在 lib/mesh/crypto.js，需升一级
    res.sendFile(path.join(__dirname, '..', 'lib', 'mesh', 'crypto.js'));
  });
  app.get('/mesh', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'mesh.html'));
  });

  // ── Initialize plugin system ──
  const workflowList = []; // plugins push workflows here
  const cliRegistry = {
    addCLI(entry) {
      // Delegate to cli-discovery for persistence (future)
      console.log('[PluginLoader] CLI registered:', entry.id, '→', entry.path);
    },
  };

  _pluginLoader = new PluginLoader({
    expressApp: app,
    workflowList,
    toolRegistry: toolRegistry || null,
    cliRegistry,
    presetLoader: presetLoader || null,
    onPluginEvent(ev, data) {
      console.log(`[PluginLoader] Event: ${ev}`, data.name);
    },
  });

  // Scan and load all plugins from plugins/
  const loadResult = _pluginLoader.scanAndLoad();
  if (loadResult.loaded.length > 0 || loadResult.errors.length > 0) {
    console.log(`[PluginLoader] ${loadResult.loaded.length} loaded, ${loadResult.errors.length} errors`);
    for (const err of loadResult.errors) {
      console.warn(`[PluginLoader]   ✗ ${err.plugin}: ${err.error}`);
    }
  }

  // ── Gallery route (list generated HTML files in uploads/ for preview) ──
  // Extracted to routes/gallery.js (Phase-2 #7). Tokenless by design; remote
  // access is gated by the M1 auth baseline when QCLI_ACCESS_TOKEN is set.
  app.use('/api', createGalleryRouter());

  // ── Plugin market route (needs pluginLoader reference + broadcastFn for install progress) ──
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createPluginMarketRouter({ pluginLoader: _pluginLoader, broadcastFn })));

  // ── WorkBuddy 广场（只读展示本地缓存 + 内置精选目录，无需 token） ──
  app.use('/api', mountGuard(requireToken, createWorkbuddyHubRouter()));

  // ── MCP 连接器（把 WorkBuddy 连接器变为 Hesi 可调用客户端，无需 token） ──
  // 挂载在 /api/mcp-connectors 下，路由内部使用相对路径（/、/import、/:id/connect ...）
  app.use('/api/mcp-connectors', requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createMcpConnectorsRouter());

  // ── 老板审批闸（锁②）：受控写进入 pending，老板在「待审批」面板批准/驳回 ──
  // 真实执行复用 lib/approvals.applyApproval，与发起端逻辑单一来源。
  app.use('/api/approvals', requireToken, requireAuth, createApprovalsRouter());
  // 注入 WS 广播钩子，审批状态变化时实时刷新老板面板。
  require('../lib/approvals').setBroadcast(broadcastFn);

  // ── 技能库（把 WorkBuddy 连接器缓存里的 SKILL.md 摄入为 Hesi 原生技能，无需 token） ──
  // 挂载在 /api/skills 下，路由内部使用相对路径（/、/ingest、/:id、POST /）。
  app.use('/api/skills', requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createSkillsRouter());

  // ── 专家库（把 WorkBuddy 专家摄入为 Hesi 原生可选角色，无需 token） ──
  // 挂载在 /api/experts 下，路由内部使用相对路径（/、/ingest、/:id、POST /）。
  app.use('/api/experts', requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createExpertsRouter());

  // ── 专家市场（来源统计 + 触发导入；summary 全员可见，import 仅 admin） ──
  app.use('/api/expert-market', requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createExpertMarketRouter());

  // ── 定时任务（员工管理自己的任务；admin 管全部；leader 只读全部+管自己的） ──
  // 写方法需 workspaces:write（user/leader/admin），只读 GET 需 config:read（viewer 可见仅自己，guest 由路由内 403）。
  app.use('/api/automations', requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'config:read'), createAutomationsRouter());

  // ── 自动化任务模板（内置只读 + 用户自定义；guest 由路由内 403） ──
  app.use('/api/automation-templates', requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'config:read'), createAutomationTemplatesRouter());

  // ── 进销存（v1.2：模块内自带版本适配权限；读 workspaces:read / 写 workspaces:write） ──
  app.use('/api/inventory', requireToken, requireAuth, createInventoryRouter());

  // ── 平台：审计 / 许可 / 遥测 / 指标 / 团队（各自内置鉴权；认证已前置挂载） ──
  app.use('/api/admin/audit', createAuditAdminRouter());
  // 全局功能开关（单页入口显示 + AI 感知联动）：GET 登录可读 / PUT 仅 admin（路由内校验）
  app.use('/api/features', createFeaturesRouter());
  app.use('/api/license', createLicenseRouter());
  app.use('/api/telemetry', createTelemetryRouter());
  app.use('/api/metrics', createMetricsRouter());
  app.use('/api/blackboard', createBlackboardRouter()); // Phase1 S8: 共享黑板只读观测
  // 圆桌 POST /overrides 改运行时配置、POST /summary 会调用 LLM：写方法需 workspaces:write
  app.use('/api/roundtable', requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createRoundtableRouter());
  // 团队：POST /:id/agent 会拉起 agent（执行面），POST /:id/messages 写数据 → 同上
  app.use('/api/workspaces', requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createTeamsRouter());

  // ── Phase 0 全自动闭环：Plan 执行入口（gate→快照→执行→验收→反思） ──
  app.use('/api/plan', requireToken, requireAuth, requireRole('workspaces:write'), createPlanRouter({ broadcastFn }));

  // ── DSH（DeepSeek Harness）引擎：进程内（dsh2）+ 子进程（dsh） ──
  // dsh2/chat 是执行面（跑 agent）→ 写方法需 workspaces:write；status/reset GET 仅需 read。
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createDsh2Router()));
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'workspaces:read'), createDshRouter()));

  // ── 能力发现端点（无需 token）：让内置助手 / 终端 agent 动态知道「网页端点」这条路 ──
  // Extracted to routes/capabilities.js (Phase-2 #7). Tokenless by design;
  // remote access gated by the M1 auth baseline when QCLI_ACCESS_TOKEN is set.
  app.use('/api', createCapabilitiesRouter());

  // ── Plugin management routes ──
  // Extracted to routes/plugin-management.js (Phase-2 #7). The PluginLoader
  // instance is created above and passed in; this module is otherwise stateless.
  app.use('/api', mountGuard(requireToken, requireAuth, requireRoleByMethod('config:write', 'config:read'), createPluginManagementRouter(_pluginLoader)));

  // Expose pluginLoader on app for other modules
  app.set('pluginLoader', _pluginLoader);

  return { pluginLoader: _pluginLoader };
}

module.exports = { setupRoutes, getPluginLoader };
