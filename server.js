/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Hesi — Entry Point
// ============================================================
// Load .env if present — defensive so a missing dotenv never crashes startup.
// 之后可选加载 .env.local（gitignored，不入库）作为本地覆盖层：只覆盖本机想要的
// 键（如 HOST/AUTH_MODE），随 Release 分发的 .env 基线保持不变。显式 path 基于
// __dirname，避免依赖 cwd（SEA/托盘等启动方式下 cwd 不可靠）。
try {
  require('dotenv').config({ path: require('path').join(__dirname, '.env') });
  require('dotenv').config({ path: require('path').join(__dirname, '.env.local'), override: true });
} catch { /* dotenv is optional */ }

// ============================================================
// 透明登录（v0.9.3）：暴露面分级见 lib/exposure.js。非回环绑定时，所有 /api
// 路由由 session.requireAuth 强制要求登录（见 routes/index.js）；本机回环自动
// admin，零摩擦。不再自动注入全局令牌（B1 已退役），首启通过登录页设置账号。
// ============================================================

const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const compression = require('compression');
const { setupRoutes } = require('./routes');
const { createWSManager } = require('./ws-handler');
const { NODE_PTY_AVAILABLE } = require('./ws/pty');
const { discoverCLIsAsync, resolveRegistryPaths, migrateRegistryCategories } = require('./cli-discovery');
const { createRouter: createHealthRouter } = require('./routes/health');
const { createRouter: createSystemRouter } = require('./routes/system');
const { requireAuth, requireRoleByMethod } = require('./lib/auth/session');
const { createServerFactory, isHttpsConfigured, createHttpRedirectServer } = require('./lib/server-factory');
const { cleanupOldUploads, UPLOAD_TTL } = require('./routes/upload');
const { GENERATED_UPLOADS_DIR, USER_UPLOADS_DIR } = require('./lib/uploads');
const { recordBind } = require('./lib/exposure');
const dshRuntime = require('./lib/dsh/runtime');
const { createDshWebProxy } = require('./lib/dsh/web-proxy');

// node-pty 1.1.0 already wraps getConsoleProcessList(shellPid) in try/catch
// (see node_modules/node-pty/lib/conpty_console_list_agent.js), so the previous
// postinstall monkey-patch is no longer needed and has been removed. The
// unhandledRejection handler below stays as defense-in-depth.
process.on('unhandledRejection', (reason) => {
  console.error('[PTY] Unhandled rejection (non-fatal):', reason?.message || reason);
  if (reason && reason.stack) console.error(reason.stack);
});
// 连接中止类错误（ECONNABORTED/EPIPE/ECONNRESET）在长连接/代理转发中是常态：
// 客户端刷新、关闭页面、断网都会触发。它们只影响单条连接，**绝不能**因此优雅关停
// 整个服务（曾因 DSH WebSocket 转发时客户端断开触发 write ECONNABORTED，导致
// 全服务退出、员工端全部 ERR_CONNECTION_REFUSED）。这类错误降级为警告；
// 其余未捕获异常仍按 FATAL 处理（优雅关停后退出）。
const CONN_ABORT_CODES = new Set(['ECONNABORTED', 'EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED']);
process.on('uncaughtException', (err) => {
  const code = err && err.code;
  if (CONN_ABORT_CODES.has(code)) {
    console.warn('[conn] 连接中止（非致命）:', code, '-', (err && err.message) || err);
    return;
  }
  console.error('[FATAL] Uncaught exception:', err);
  console.error(err.stack);
  // 先尝试优雅关闭 PTY、MCP 子进程和服务器，再退出
  console.log('[FATAL] Attempting graceful shutdown before exit...');
  try {
    if (mcpManager) { try { mcpManager.shutdown(); } catch (e) { /* already gone */ } }
    if (typeof wsManager?.close === 'function') wsManager.close();
    for (const s of servers) { try { s.close(); } catch (e) { /* already closed */ } }
  } catch (e) {
    console.error('[FATAL] Cleanup error:', e?.message);
  }
  setTimeout(() => process.exit(1), 1000); // 1s 超时后强制退出
});

// ============================================================
// Configuration
// ============================================================
const { syncPortToEnv } = require('./lib/port');
// 启动期把端口同步回 process.env.PORT，消灭散落的 `process.env.PORT || 3001`
// 这类历史写法造成的内部调用端口分裂。详见 lib/port.js。
const PORT = syncPortToEnv();
// 绑定地址由 resolveBindAddrs() 直接读取 process.env.HOST（默认双栈回环）。

// 启动时生成/刷新 agent 配置（.mcp.json + CLAUDE.md + AGENTS.md），
// 使终端里的 opencode/Claude/Codex 能连上 Hesi 的 MCP 服务器并获知运行上下文。
// 幂等、不破坏用户已有文件；失败仅告警。
require('./lib/ensure-agent-config').ensureAgentConfig({ port: PORT });
require('./lib/dsh-init').init();
// All HTTP servers we bind (one per loopback address, or a single explicit host).
const servers = [];

// Startup env validation (non-blocking warnings)
const REQUIRED_ENV = [
  { key: 'OPENAI_API_KEY', desc: 'OpenAI API key', optional: true },
  { key: 'ANTHROPIC_API_KEY', desc: 'Anthropic API key', optional: true },
  { key: 'AGNES_API_KEY', desc: 'Agnes AI API key (optional, enables AI image/video generation)', optional: true },
  { key: 'PANDOC_PATH', desc: 'Pandoc executable path (optional, enables document format conversion via convert_document tool)', optional: true },
  { key: 'BING_SEARCH_API_KEY', desc: 'Bing Search API key (optional, falls back to DuckDuckGo/Tavily)', optional: true },
  { key: 'TAVILY_API_KEY', desc: 'Tavily Search API key (optional, uses keyless mode by default)', optional: true },
  // MCP 配置
  { key: 'QCLI_CMD_TIMEOUT', desc: 'MCP command timeout in ms (default 15000)', optional: true },
  { key: 'QCLI_CMD_DRAIN', desc: 'MCP command drain delay in ms (default 2000)', optional: true },
  { key: 'QCLI_SESSION_TTL', desc: 'PTY session TTL in ms (default 900000 / 15 min)', optional: true },
  { key: 'QCLI_MAX_SESSIONS', desc: 'Max concurrent PTY sessions (default 10)', optional: true },
  { key: 'QCLI_RING_BUFFER', desc: 'Terminal ring buffer lines (default 5000)', optional: true },
  { key: 'QCLI_WS_TIMEOUT', desc: 'WebSocket connect timeout in ms (default 10000)', optional: true },
  { key: 'QCLI_MCP_TOKEN', desc: 'MCP auth token (empty = no auth)', optional: true },
  { key: 'QCLI_POLICY_PATH', desc: 'MCP security policy file path', optional: true },
  { key: 'QCLI_AUDIT_LOG', desc: 'MCP audit log file path (empty = no audit)', optional: true },
  { key: 'QCLI_WITH_MCP', desc: 'Set to 1 to auto-start MCP sub-process', optional: true },
];
for (const v of REQUIRED_ENV) {
  if (process.env[v.key]) {
    console.log(`[config] ${v.key}=configured`);
  }
}
const hasAnyLLMKey = !!process.env.OPENAI_API_KEY || !!process.env.ANTHROPIC_API_KEY;
if (!hasAnyLLMKey) {
  console.warn('[config] No LLM API key found — AI chat will try local LM Studio (localhost:1234)');
}

// ============================================================
// Express App
// ============================================================
const app = express();
// gzip 压缩：跳过 SSE（text/event-stream）响应，避免缓冲 tool_call 等小事件
// 导致前端"最后一起弹出"而非实时逐条展示
app.use(compression({
  filter: (req, res) => {
    // 不压缩 SSE 流：压缩中间件会攒批小数据块，破坏事件实时性
    if (res.getHeader('Content-Type') === 'text/event-stream') return false;
    if (req.headers.accept && req.headers.accept.includes('text/event-stream')) return false;
    return compression.filter(req, res);
  }
}));
// Relaxed CSP for a local-only loopback app (see lib/csp.js for rationale).
const cspConfig = require('./lib/csp');
app.use(helmet(cspConfig));
// ── CORS ──
// Default: only same-origin / loopback browsers are allowed. Cross-origin
// requests are denied unless explicitly listed in QCLI_CORS_ORIGINS
// (comma-separated). Requests without an Origin header (curl, SSE, server-to-
// server) are allowed. This pairs with the default 127.0.0.1 bind so a fresh
// install is not silently exposed to the LAN.
// LAN 部署下浏览器对同源 POST/PUT/DELETE/PATCH 也会带 Origin，此处通过
// originMatchesHost 放行，与 localOriginGuard 保持一致。
const allowedCorsOrigins = (process.env.QCLI_CORS_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);
const { isLoopbackOrigin, originMatchesHost, requireToken } = require('./lib/access-auth');
function isAllowedCorsOrigin(origin, host) {
  if (!origin) return true;                       // curl / same-origin nav / no Origin
  if (isLoopbackOrigin(origin)) return true;      // local UI
  if (originMatchesHost(origin, host)) return true; // browser same-origin request
  if (allowedCorsOrigins.includes(origin)) return true; // explicit allowlist
  return false;
}
app.use((req, res, next) => {

  const origin = req.headers.origin;
  const host = req.headers.host || '';
  if (isAllowedCorsOrigin(origin, host)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,PATCH,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Requested-With');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
// ── Local-origin guard ──
// CORS only stops a cross-site page from *reading* our responses; a "simple"
// cross-site POST still *executes* its side effect. Since this is a local-only
// service, reject state-changing requests carrying a non-loopback Origin before
// any handler runs (defense against browser drive-by / CSRF). Shares the
// QCLI_CORS_ORIGINS allowlist with the CORS config above.
const { localOriginGuard } = require('./lib/access-auth');
app.use(localOriginGuard);
// ── Host-header allowlist (H4, DNS-rebinding defense) ──
// 允许的 Host 由 lib/host-guard 自动推导（回环 / 绑定地址 / 网卡地址 /
// QCLI_ALLOWED_HOSTS），非允许 Host 一律 421。使下方所有 Origin===Host 同源
// 判定不再被攻击域名伪造成功，杜绝本地模式 RCE / 企业模式会话劫持。
const { hostGuard } = require('./lib/host-guard');
app.use(hostGuard);
// 分级请求体限额（P1-3）：默认 1MB，仅对大 payload 的已鉴权业务端点放开到 50MB。
// 名单与理由见 lib/body-limits.js；回退旧行为设 HESI_BODY_LIMIT=50mb。
const { applyBodyParsers } = require('./lib/body-limits');
applyBodyParsers(app);

// Serve security.txt (RFC 9116 vulnerability disclosure) at the well-known path.
app.get(['/.well-known/security.txt', '/security.txt'], (req, res) => {
  res.sendFile(path.join(__dirname, 'security.txt'));
});

// Serve xterm.css (not bundled by esbuild — needed for terminal styling)
app.get('/xterm/css/xterm.css', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'));
});

// Serve the SPA shell with content-hashed bundle URLs (/bundle.js?v=<hash>).
// Injecting the hash here (rather than at build time) keeps the folder-copy /
// offline distribution model intact and picks up rebuilds without a restart.
// index.html itself stays no-cache so the current hashes are always delivered.
const PUBLIC_DIR = path.join(__dirname, 'public');
const { injectAssetHashes } = require('./lib/asset-hash');
// 注：lazy-chunks/lazy-bundle.js 的 basename 恰为 'lazy-bundle.js'，若列表写
// basename 会被 basename 匹配命中 → immutable 1 年缓存；但 injectAssetHashes 的
// 正则只匹配 src="/lazy-bundle.js"（匹配不到 /lazy-chunks/ 路径）→ URL 不带 ?v=hash
// → 浏览器永用旧 lazy-bundle（皮肤修复等全部失效）。故列表必须用完整相对路径，
// 使 setHeaders 的 basename 匹配落空 → lazy-chunks/* 走 .js no-cache 分支。
const HASHED_BUNDLES = ['bundle.js', 'lazy-chunks/lazy-bundle.js'];
app.get(['/', '/index.html'], (req, res, next) => {
  fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, html) => {
    if (err) return next(); // fall through to express.static (e.g. missing file)
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('html').send(injectAssetHashes(html, PUBLIC_DIR, HASHED_BUNDLES));
  });
});

// 独立页（引用 /bundle.js 的）同样注入内容 hash：否则裸 URL 命中 HASHED_BUNDLES
// 的 immutable 1 年缓存 → 浏览器永不更新 bundle（记忆守卫等修复被缓存挡住）。
app.get(['/budget.html'], (req, res, next) => {
  fs.readFile(path.join(PUBLIC_DIR, 'budget.html'), 'utf8', (err, html) => {
    if (err) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('html').send(injectAssetHashes(html, PUBLIC_DIR, HASHED_BUNDLES));
  });
});

// Serve static frontend
// CSS/JS/HTML: no cache; hashed bundles: 1-year immutable; images/fonts/wasm: 7-day immutable
app.use(express.static(PUBLIC_DIR, {
  maxAge: 0,
  etag: true,
  setHeaders: (res, filePath) => {
    const base = path.basename(filePath);
    if (HASHED_BUNDLES.includes(base)) {
      // Content-hashed via ?v= in index.html, so the bytes behind a given URL
      // never change → safe to cache for a year. A rebuild changes the hash,
      // which changes the URL, which busts the cache automatically.
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      // JS/CSS/HTML: no cache — always fresh from server
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.endsWith('.svg') || filePath.endsWith('.png') || filePath.endsWith('.jpg') ||
               filePath.endsWith('.woff2') || filePath.endsWith('.woff') || filePath.endsWith('.ttf') ||
               filePath.endsWith('.ico') || filePath.endsWith('.wasm')) {
      // Images/fonts/wasm: 7-day immutable cache
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    }
  },
}));

// Serve plugin UI assets (for dynamic plugin script loading in browser)
app.use('/plugin-assets', express.static(path.join(__dirname, 'plugins')));

// Serve GENERATED uploads (AI artifacts: converted docs, generated images/video).
// USER uploads live in ./uploads/.user/ — express.static defaults to dotfiles:'ignore',
// so the hidden .user directory is never exposed via this route. They are also
// reachable through the authenticated /api/uploads route (see routes/upload.js).
//
// H3 修复：该静态路由原本挂在 /api 鉴权前缀之外，任何人（含 LAN 匿名）可直接
// 下载 AI 生成物（文件名 UUID、靠不可枚举保密 = 隐蔽式安全）。现经 requireAuth
// 收口：非回环未登录 → 401；本机回环 → 自动机主放行（与 /api 同源姿态）。
app.use('/uploads', requireAuth, express.static(GENERATED_UPLOADS_DIR, { dotfiles: 'ignore' }));

// Ensure upload directories exist on startup.
for (const d of [GENERATED_UPLOADS_DIR, USER_UPLOADS_DIR]) {
  try { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
  catch (e) { console.warn('[uploads] mkdir failed:', d, e?.message); }
}

// ============================================================
// Playwright browser check — non-fatal warning if chromium missing
// ============================================================
try {
  const pw = require('playwright');
  const { existsSync } = require('fs');
  const chromiumPath = pw.chromium.executablePath();
  if (!existsSync(chromiumPath)) {
    console.warn('[playwright] Chromium browser not found — install with: npx playwright install chromium');
  }
} catch (e) {
  // playwright npm package not installed — skip check silently
}

// ============================================================
// Optional MCP child process (--with-mcp flag)
// Delegated to lib/mcp-process.js for testability
// ============================================================
const { MCPProcessManager } = require('./lib/mcp-process');

const withMcp = process.argv.includes("--with-mcp") || process.env.QCLI_WITH_MCP === "1";

// MCP manager is created lazily — wsManager is populated after createWSManager()
let mcpManager = null;

function ensureMCPManager() {
  if (mcpManager) return mcpManager;
  mcpManager = new MCPProcessManager({
    withMcp,
    wsManager,
    heartbeatInterval: parseInt(process.env.MCP_HEARTBEAT_INTERVAL, 10) || 30000,
    heartbeatTimeout: parseInt(process.env.MCP_HEARTBEAT_TIMEOUT, 10) || 120000,
    maxRestarts: parseInt(process.env.MCP_MAX_RESTARTS, 10) || 5,
  });
  return mcpManager;
}

if (withMcp) {
  // Defer spawn until wsManager is ready (after createWSManager)
  setImmediate(() => ensureMCPManager());
}

// ============================================================
// HTTP Server + WebSocket
// ============================================================
const wsManager = createWSManager({ port: PORT });
// 注入 wsManager 到共享 CLI 桥，使 AI 工具 session_collab 能读写用户 tab 的 PTY。
require('./lib/shared-cli-bridge').sharedCliBridge.setWsManager(wsManager);

// Mount all API routes (pass broadcast function so routes can push metrics/events to WS clients).
// mcpStatusOpts references ensureMCPManager/withMcp — both initialized above by request time.
setupRoutes(app, {
  broadcastFn: (data) => wsManager?.broadcast?.(data),
  // 工作区/表格实时同步 Hub（wsync: 频道中继），供 REST 写路由发布变更广播
  workspaceHub: wsManager?.workspaceHub,
  mcpStatusOpts: { ensureMCPManager, withMcp },
  // P2 工具生态：把真正在用的 ToolRegistry 交给 PluginLoader。
  // 此前这里没传 → PluginLoader 拿到 null → 插件声明的 AI 工具全部注册失败
  // （启动日志里那句 "no ToolRegistry available"），插件生态实际上是断的。
  toolRegistry: require('./routes/chat/tools').toolRegistry,
});

// DSH Web UI 同源反向代理：iframe 挂 /dsh-web/（协议跟随 Hesi，解决 https
// 混合内容拦截与远程访问 127.0.0.1 指向问题）。挂在静态/API 之后、404 之前。
// requireAuth：企业模式下未登录不可访问 DSH（与 /uploads 一致）；回环机主免登录。
const dshWebProxy = createDshWebProxy(() => dshRuntime.getActualPort());
app.use(requireAuth, dshWebProxy);

// Mount digital employee routes (depends on wsManager.digitalEmployeeTeam)
const { createRouter: createDERouter } = require('./routes/digital-employees');
app.use('/api', createDERouter({ digitalEmployeeTeam: wsManager.digitalEmployeeTeam }));

// Mount health route on /health (not under /api) to avoid competing with the apiLimiter budget
app.use('/health', createHealthRouter(wsManager));

// Mount system route (depends on activePTYs from ws-handler).
// 进程监控/杀进程属高危操作：除登录外，还需 workspaces:write（guest/viewer 不可杀进程）。
// 系统监控：GET overview / process-stats / process-detail 属观测面（metrics:read，
// viewer 可见、guest 不可见）；POST kill-process 是高危写操作，必须 workspaces:write。
app.use('/api', requireToken, requireAuth, requireRoleByMethod('workspaces:write', 'metrics:read'), createSystemRouter(wsManager.activePTYs));

// Mount shared CLI bridge routes (用户 CLI 会话「邀请 AI 协作」Phase 0)。
// 依赖 wsManager.activePTYs 做 tab 归属校验；登记本身只需登录用户。
const { createRouter: createSharedCliRouter } = require('./routes/shared-cli');
app.use('/api', requireToken, requireAuth, createSharedCliRouter({ activePTYs: wsManager.activePTYs }));

// Mount Hesigit（结构化日志 + 任务回放 / 黑匣子）。
// 与企业版惯例一致：登录 + token 双重校验。
const { createHesigitRouter } = require('./routes/hesigit');
app.use('/api/hesigit', requireToken, requireAuth, createHesigitRouter());
// 回放页面（复用 Hesi 六主题系统）。
const { renderPage: renderHesigitPage } = require('./lib/hesigit/page');
app.get('/hesigit', (req, res) => {
  try { res.type('html').send(renderHesigitPage()); }
  catch (e) { res.status(500).send('Hesigit page error'); }
});
// 启动 Hesigit 后台计时器（索引刷盘 + 每日自动归档；HESIGIT_AUTO_PRUNE=0 关闭自动归档）。
require('./lib/hesigit/store').initStore();

// ============================================================
// Async safety net —— 必须在所有静态路由挂载之后
//
// Express 4 不认 async handler 返回的 Promise：handler 里 await 抛错又没
// try/catch 时，请求会永久挂起（socket 要等 requestTimeout 10 分钟才释放）。
// 这里递归包装已注册的 handler，把拒绝转成 next(err)，再由错误中间件收口。
// 运行时动态挂载的插件路由由 plugin-loader 自己的 try/catch 兜底。
// ============================================================
const { wrapAsyncRoutes, createErrorHandler } = require('./lib/async-route');
try {
  const wrappedCount = wrapAsyncRoutes(app);
  if (process.env.HESI_DEBUG_ROUTES === '1') {
    console.log(`[async-route] wrapped ${wrappedCount} handlers`);
  }
} catch (e) {
  console.warn('[async-route] wrap failed (continuing unwrapped):', e && e.message);
}
// DSH 前端 API 回源：DSH 的 client 把 API 硬编码为 location.origin + '/api/...'，
// 请求打到 Hesi 的 /api/*。Hesi 自身 API 路由先匹配，匹配不到（如 host.describe /
// settings.describe / agentPreset.list / pluginInventory.list / events.mux 等）落
// 到这里 → 转发给 DSH 进程。DSH 未运行或路径非 /api/* 时保持 Hesi 原有 404。
app.use(dshWebProxy.apiFallback);
// DSH 插件通道回源：DSH 前端的 HMR 驱动硬编码 `EventSource('/plugins/events')`
// （绝对路径），不经 /dsh-web 前缀 → 打到 Hesi 根级 /plugins/*。Hesi 无此路由
// （Hesi 的插件管理在 /api/plugins 下），员工端表现为「DSH 设置调不了」的 404。
// 根级 /plugins/* 回源给 DSH，与 apiFallback 同构。
app.use(dshWebProxy.pluginsFallback);

// 404 JSON 兜底（审查建议 #7：统一错误响应格式）——所有路由之后、错误处理之前。
// 500/异常兜底由上方 createErrorHandler 覆盖（{error} 统一 + 结构化日志 + SSE 处理）。
const { notFoundHandler } = require('./lib/error-handler');
app.use(notFoundHandler);
app.use(createErrorHandler());

// ============================================================
// Start — dual loopback bind (no LAN exposure by default)
// ============================================================
const LOOPBACK_ADDRS = ['127.0.0.1', '::1'];

/** Resolve which addresses to bind, based on HOST env. */
function resolveBindAddrs() {
  const h = process.env.HOST;
  if (!h || h === 'loopback') return LOOPBACK_ADDRS;   // default: both stacks
  if (h === 'localhost') return ['localhost'];          // Node resolves (single stack)
  return [h];                                           // explicit address / 0.0.0.0
}

// 绑定地址的暴露分级见 lib/exposure.js（loopback / lan / public）。
// 私有网段此前被误判为"不暴露"，导致局域网部署既不告警又打印"仅本机回环可访问"。

function startServer() {
  const addrs = resolveBindAddrs();
  let started = false;

  // 明文 HTTP → HTTPS 引导端口（仅 https 模式有意义）：员工误输 http:// 时
  // 301 跳转 https 同源同路径，避免 ERR_EMPTY_RESPONSE。bind 失败仅警告。
  const redirectPort = parseInt(process.env.HESI_HTTP_REDIRECT_PORT, 10);
  if (redirectPort && isHttpsConfigured()) {
    const redirectSrv = createHttpRedirectServer(PORT);
    redirectSrv.on('error', (err) => {
      console.warn(`[redirect] http://0.0.0.0:${  redirectPort  } bind failed（引导端口跳过）: ${  err.message}`);
    });
    redirectSrv.listen(redirectPort, () => {
      console.log(`[redirect] http://任意地址:${  redirectPort  } → https://同源:${  PORT  }（301）`);
    });
  }

  for (const host of addrs) {
    const serverFactory = createServerFactory();
    const srv = serverFactory.create(app);
    // SSE 长任务（AI 调用工具 / 委派 Agent 可能阻塞数分钟）需要放宽超时，
    // 避免 socket 空闲超时被杀导致前端“连接中断”。前端/服务端靠 keepalive 保活。
    srv.timeout = 600_000;          // socket 空闲超时：10 分钟
    srv.requestTimeout = 600_000;   // 单次请求总时长上限：10 分钟
    srv.headersTimeout = 120_000;   // 仅影响请求头读取阶段
    // DSH web 的 WebSocket upgrade 走代理转发（/dsh-web 前缀），其余留给 wsManager。
    // 注意：upgrade 监听器按注册顺序执行，必须优先于 wsManager.attach() 的监听器。
    srv.on('upgrade', (req, socket, head) => {
      if (dshWebProxy.isDshUpgrade(req.url || '')) {
        dshWebProxy.forwardUpgrade(req, socket, head);
      }
    });
    try {
      wsManager.attach(srv);
    } catch (e) {
      console.warn(`[WS] attach failed for ${  host  }: ${  e.message}`);
    }
    srv.on('error', (err) => {
      console.warn(`[listen] ${  host  }:${  PORT  } bind failed: ${  err.message}`);
    });
    srv.listen(PORT, host, () => {
      console.log(`Hesi（合思） listening on ${  host  }:${  PORT}`);

      // P1-3：常驻调度器——自动执行 data/pending-plans/ 中的待处理 Plan
      if (process.env.HESI_SCHEDULER_ENABLED !== '0') {
        try {
          const { startScheduleService } = require('./lib/schedule-service');
          startScheduleService({ source: 'pending-plans', cwd: process.cwd() });
          console.log('[scheduler] 已启用（轮询 data/pending-plans/）');
        } catch (e) { /* 优雅降级 */ }
      }
      // 定时任务调度器——60s 轮询 data/automations/（HESI_AUTOMATION_ENABLED=0 可关，默认开）
      if (process.env.HESI_AUTOMATION_ENABLED !== '0') {
        try {
          const { startScheduleService } = require('./lib/schedule-service');
          startScheduleService({ source: 'automations', cwd: process.cwd() });
        } catch (e) { /* 优雅降级 */ }
      }
      const proto = isHttpsConfigured() ? 'https' : 'http';
      const wsProto = isHttpsConfigured() ? 'wss' : 'ws';
      console.log(`  -> ${  proto  }://${  host  }:${  PORT}`);
      console.log(`  -> WebSocket: ${  wsProto  }://${  host  }:${  PORT}`);
      // 登记暴露面（双栈绑定会调用多次，模块内取最宽的一档）。
      const bindLevel = recordBind(host);
      if (bindLevel !== 'loopback') {
        const scope = bindLevel === 'lan'
          ? '同一局域网内的任何人都可访问'
          : '所有网卡 / 公网可路由到的任何人都可访问';
        console.warn(`[SECURITY] 已绑定到非回环地址（${  host  }）：${  scope  }。`);
        console.warn('[SECURITY] 这会一并暴露终端 / 文件系统 / 连接器。仅在可信网络这样做，并设置 QCLI_ACCESS_TOKEN。');
      }
      // One-time startup tasks (run once even when dual-bound)
      if (!started) {
        started = true;
        // 透明登录（v0.9.3）指引：暴露绑定时提示通过登录页完成首次管理员设置 / 登录。
        if (bindLevel !== 'loopback') {
          const setupUrl = `http://${  host  }:${  PORT  }/login.html`;
          console.warn('[SECURITY] 服务已暴露到局域网 / 公网。请通过浏览器打开登录页完成首次管理员设置（或登录已有账号）：');
          console.warn(`           ${  setupUrl  }`);
          console.warn('           远程访问现在需要登录；本机回环仅在 local 模式下免登录（enterprise 模式下回环也需登录）。');
        }
        // 无账号时把设置令牌打印在启动输出的**最末尾**。
        // ensureBootstrap() 在路由挂载阶段就打印过一次，但那行会被后续几十行启动日志顶走，
        // 用户翻不到 —— 而令牌拿不到就等于建不了管理员（账号删光后系统直接锁死）。
        try {
          const _acc = require('./lib/auth/accounts');
          if (_acc.listUsers().length === 0) {
            const _tok = _acc.getSetupToken();
            if (_tok) {
              console.warn('');
              console.warn('  ┌────────────────────────────────────────────────────────');
              console.warn('  │ 当前没有任何账号，需要先创建管理员。');
              console.warn(`  │ 设置令牌：${_tok}`);
              console.warn(`  │ 令牌文件：${_acc.setupTokenFile()}`);
              console.warn(`  │ 打开本机浏览器 http://127.0.0.1:${PORT}/login.html 会自动填好令牌。`);
              console.warn('  └────────────────────────────────────────────────────────');
              console.warn('');
            }
          }
        } catch (e) {
          console.warn('[auth] 设置令牌提示打印失败：', e.message);
        }
        // Opt-in file logging (HESI_LOG_FILE). Off by default — stdout only,
        // so existing behavior is unchanged. Rotating, best-effort.
        const _lf = process.env.HESI_LOG_FILE;
        if (_lf) {
          try {
            const _lp = (_lf === '1' || _lf === 'true')
              ? path.join(__dirname, 'data', 'logs', 'server.log')
              : _lf;
            global.__hesiLogRestore = require('./lib/logger').teeConsole(_lp);
          } catch (e) { console.warn('[logger] init failed:', e && e.message); }
        }
        // Prune regenerable cache subdirs of the persistent CDP profile when it
        // looks stale (logins / settings / site data inside are never deleted).
        try { require('./lib/disk-cleanup').removeCdpProfile(); } catch (e) { /* ignore */ }
        // 企业版：CDP 浏览器自动拉起（员工网内远程连接默认 CDP 模式）。
        // 幂等：9222 已有实例则复用，未监听则拉起 headless Edge/Chrome。
        // 托盘「打开（CDP 模式）」已改为先探测 9222：已有实例时打开调试页而非
        // 重复拉起同 profile 窗口版，故自动拉起与托盘可安全共存（不会再有「点了没窗口」）。
        // 失败不阻断启动（AI 首次调用时 browser/manager 懒拉起会再尝试）。
        // 门控（方案 A，2026-08-16）：仅企业模式或非回环绑定才预热 headless——
        // local 模式 + 回环（本机个人使用）跳过，9222 留给托盘「打开（CDP 模式）」
        // 拉起窗口版浏览器；AI 首次需要浏览器时 browser/manager 懒拉起仍会复用/兜底。
        const cdpAutoLaunchWanted = (() => {
          try {
            const { classifyBind } = require('./lib/exposure');
            const { isEnterprise } = require('./lib/config');
            return isEnterprise || classifyBind(process.env.HOST) !== 'loopback';
          } catch (e) { return true; } // 判断失败时保守保持原行为（自动拉起）
        })();
        if (cdpAutoLaunchWanted) {
          try {
            const launcher = require('./lib/cdp-auto-launch');
            launcher.ensureBrowserLaunched().then((r) => {
              if (r.ok) console.log(`[cdp] 浏览器自动化就绪（${r.reused ? '复用已有实例' : '已自动拉起'}，${launcher.CDP_URL}）`);
              else console.warn(`[cdp] 浏览器自动化未就绪: ${r.reason}`);
            }).catch((e) => console.warn('[cdp] 预热失败（可忽略，AI 调用时会重试）:', e && e.message));
          } catch (e) { /* ignore */ }
        }
        if (!NODE_PTY_AVAILABLE) {
          console.warn('[PTY] node-pty native addon not built — terminal/agent disabled. Run npm rebuild node-pty and restart.');
        }
        console.log(`Platform: ${  process.platform  } | Node ${  process.version}`);
        console.log(`Uploads  : TTL ${(UPLOAD_TTL / 3600000).toFixed(0)} hours`);
          setImmediate(cleanupOldUploads);
          // Bot 消息接收循环（通讯接入 A · M2）：QQ WS / 微信长轮询，只启动已配置平台。
          try {
            require('./lib/bot-loop').startAll();
          } catch (e) { /* 优雅降级，不阻断服务 */ }
        const uploadsDir = require('path').join(__dirname, 'uploads');
        if (!require('fs').existsSync(uploadsDir)) {
          require('fs').mkdirSync(uploadsDir, { recursive: true });
        }
        setTimeout(() => {
          resolveRegistryPaths();
          migrateRegistryCategories();
          discoverCLIsAsync().then(result => {
            console.log(`CLIs     : ${  result.registry.clis.length  } registered (${  result.discovered.length  } new)`);
          }).catch(e => {
            console.log(`CLIs     : discovery error (${  e.message  })`);
          });
          // 工作区文件索引预热（HESI_WORKSPACE_INDEX=1 时）：启动即按当前持久化工作区
          // 异步建索引，避免首次对话 AI 拿不到文件上下文（best-effort，失败仅 warn）。
          try {
            const wsi = require('./lib/workspace-index');
            if (wsi.isEnabled()) wsi.rebuildAsync();
          } catch (e) { /* ignore */ }
        }, 500);
      }
    });
    servers.push(srv);
  }
}
startServer();

// ============================================================
// Graceful shutdown
// ============================================================
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nShutting down...');
  // 持久化农场会话：结束进程前把 cookies/localStorage 落盘（最多等 2s，不阻塞退出）。
  try {
    const bm = require('./routes/browser/manager').browserManager;
    await Promise.race([
      Promise.resolve(bm.savePersistentContexts && bm.savePersistentContexts()).catch(() => {}),
      new Promise((r) => { setTimeout(r, 2_000); }),
    ]);
  } catch { /* ignore */ }
  // 先回收 MCP 子进程，避免父进程退出后它成为孤儿（许多 node 进程残留的根因）。
  if (mcpManager) { try { mcpManager.shutdown(); } catch (e) { /* already gone */ } }
  // 停止 bot 消息接收循环（QQ WS / 微信长轮询）。
  try { require('./lib/bot-loop').stopAll(); } catch { /* ignore */ }
  try { wsManager.close(); } catch (e) { /* already closed */ }
  for (const srv of servers) { try { srv.close(); } catch (e) { /* already closed */ } }
  // Restore console + close rotating log stream (if file logging was enabled).
  try { if (typeof global.__hesiLogRestore === 'function') global.__hesiLogRestore(); } catch { /* ignore */ }
  // 只清可再生的缓存子目录（保留 profile 的登录态 / 设置 / 站点数据）。
  try { require('./lib/disk-cleanup').removeCdpProfile(); } catch { /* ignore */ }
  // 停掉本服务拉起的 CDP 浏览器（防孤儿进程）：先让浏览器优雅退出以 flush profile，超时再强杀。
  try {
    await Promise.race([
      require('./lib/cdp-auto-launch').stopBrowser(),
      new Promise((r) => { setTimeout(r, 4_000); }),
    ]);
  } catch { /* ignore */ }
  // 停掉 DSH（DeepSeek Harness）引擎，防孤儿进程与端口残留：
  //   · Phase 1 子进程（dsh web，默认 3080）——不 stop 则 Hesi 退出后它仍占用端口，
  //     且带着旧配置残留（下次启动的 dsh web 被挤到随机端口，UI 状态错乱）；
  //   · Phase 2 进程内引擎（dsh2）——dispose 释放 boot 的 fiber/agent。
  // 两者都带超时兜底，绝不阻塞退出。
  const dshStop = Promise.resolve()
    .then(() => require('./lib/dsh/runtime').stop())
    .catch(() => {});
  const dsh2Dispose = Promise.resolve()
    .then(() => import('./lib/dsh2/engine.mjs').then((m) => m.dispose()))
    .catch(() => {});
  try {
    await Promise.race([Promise.all([dshStop, dsh2Dispose]), new Promise((r) => { setTimeout(r, 6_000); })]);
  } catch { /* ignore */ }
  process.exit(0);
}

process.on('SIGINT', () => { shutdown(); });
process.on('SIGTERM', () => { shutdown(); });
