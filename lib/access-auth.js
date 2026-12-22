/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Access Auth — optional, configurable access token for HTTP + WebSocket
//
// Design goals:
// - Default (QCLI_ACCESS_TOKEN unset): fully open (dev/local mode). This mirrors
//   the existing MCP auth behavior (auth only enforced when a token is configured),
//   so existing localhost usage is never broken.
// - When QCLI_ACCESS_TOKEN is set:
//     * Loopback clients (127.0.0.1 / ::1 / localhost) are exempt by default
//       (the browser UI is served from the same machine). Set
//       QCLI_TOKEN_REQUIRE_LOOPBACK=1 to also require the token for loopback.
//     * Remote clients MUST present the token via
//         Authorization: Bearer <token>   (HTTP)
//         ?token=<token>                  (WebSocket / query)
//
// Mount `requireToken` on sensitive routers (browser/*, plugins, uploads).
// Call `wsAllowed(req)` inside the WebSocket connection handler.
// ============================================================
const { verifyToken } = require('./auth/session');
const { getAuthMode } = require('./config');
// H4：DNS rebinding 防护——WS 握手同样先验 Host 是否允许
const { hostAllowed } = require('./host-guard');
// Phase 4 G3：回环判定统一收敛 lib/utils/network-utils.js（本模块 re-export 保导出面）
const { isLoopbackAddr, isLoopbackOrigin, isLoopbackRequest } = require('./utils/network-utils');

const TOKEN = process.env.QCLI_ACCESS_TOKEN || '';
const REQUIRE_LOOPBACK = process.env.QCLI_TOKEN_REQUIRE_LOOPBACK === '1';

/** Whether access-token enforcement is active. */
const isAuthEnabled = !!TOKEN;

/**
 * Extract a bearer token from an Express request (header or query).
 * @param {import('express').Request} req
 * @returns {string}
 */
function extractToken(req) {
  const auth = req.headers && req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '');
  }
  if (req.query && typeof req.query.token === 'string') return req.query.token;
  return '';
}

/**
 * Express middleware. No-op when auth is disabled. Otherwise enforces the
 * token policy described above.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function requireToken(req, res, next) {
  if (!isAuthEnabled) return next();

  // 只信 socket 层的真实远端地址做回环豁免；Origin/Referer 是客户端自报头、
  // 可任意伪造，用作豁免会构成远程鉴权绕过（curl -H "Origin: http://localhost" 即穿）。
  // 使用 isLoopbackRequest 还自带反向代理保护：出现 x-forwarded-* 头时一律按非回环处理。
  if (!REQUIRE_LOOPBACK && isLoopbackRequest(req)) {
    return next();
  }

  const t = extractToken(req);
  if (t && t === TOKEN) return next();

  return res.status(401).json({
    error: 'Unauthorized: missing or invalid access token.',
    hint: 'Set QCLI_ACCESS_TOKEN on the server, then pass it via ' +
      'Authorization: Bearer <token> (HTTP) or ?token=<token> (WebSocket).',
  });
}

/**
 * WebSocket connection guard. Returns true if the connection is allowed.
 *
 * 除 token 校验外，还独立执行握手 Origin 校验：
 * 浏览器对 WebSocket 握手不执行 CORS 预检/响应拦截，恶意网页
 * （http://evil.example）可向 ws://127.0.0.1:4264 发起升级请求；且握手是
 * GET 方法，localOriginGuard（只拦 POST/PUT/DELETE/PATCH）拦不住它。
 * 因此这里对带非回环、非白名单 Origin 的握手一律拒绝——无论是否启用 token。
 * 无 Origin 头（curl / 原生应用 / 同源导航）放行，与 localOriginGuard 一致。
 * @param {object} req — the upgrade request (has .socket / .connection / .url)
 * @returns {boolean}
 */
function wsAllowed(req) {
  const origin = (req.headers && req.headers.origin) ? String(req.headers.origin) : '';
  const host = (req.headers && req.headers.host) || '';
  // H4：DNS rebinding 防护——无论 Origin 是否同源，Host 头必须是允许的主机
  // （回环 / 绑定地址 / 网卡地址 / QCLI_ALLOWED_HOSTS）。攻击域名 Host 一律拒绝，
  // 使下面的 originMatchesHost 同源判定不再被伪造成功。
  if (host && !hostAllowed(host)) return false;
  if (origin) {
    const host = (req.headers && req.headers.host) || '';
    // 放行同源 WS 握手：回环来源、与 Host 同源（LAN 浏览器同源升级请求）、显式白名单。
    // 否则跨站网页（http://evil.example）向本服务发起的 WS 升级请求一律拒绝——
    // 浏览器对 WS 握手不做 CORS 预检，必须在此独立校验 Origin。
    if (!isLoopbackOrigin(origin) && !originMatchesHost(origin, host) && !getAllowedOrigins().includes(origin)) {
      return false;
    }
  }
  // 辅助：从 URL ?token= 或 cookie hesi_session 提取会话令牌
  // P0-1 修复：decodeURIComponent 对非法编码（%zz）抛 URIError，WS 握手入口必须消化。
  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch { return ''; }
  }
  function extractSessionToken() {
    const url = req.url || '';
    const m = url.match(/[?&]token=([^&]+)/);
    const t = m ? safeDecode(m[1]) : '';
    if (t) return t;
    const cookieHdr = (req.headers && req.headers.cookie) || '';
    const cm = String(cookieHdr).match(/(?:^|;\s*)hesi_session=([^;]+)/);
    return cm ? safeDecode(cm[1]) : '';
  }
  if (!isAuthEnabled) {
    // 透明登录：未设 QCLI_ACCESS_TOKEN 时，local 模式本机来源放行；
    // 这里用 isLoopbackRequest(req) 而非 getExposure().level，因为后者判的是服务绑定地址，
    // `HOST=0.0.0.0` 会被判 public，导致机主本人坐在服务器前也被拒绝。
    // enterprise 模式或暴露绑定下的远程来源要求 WS 携带有效会话令牌，与 HTTP requireAuth 一致。
    // 注意：用运行时 getAuthMode() 而非加载期常量 AUTH_MODE——后者在进程启动即固化，
    // 运行期切换 AUTH_MODE（测试 / 运维热改）时会产生口径漂移，导致回环免登录策略错判。
    if (isLoopbackRequest(req) && getAuthMode() !== 'enterprise') return true;
    const t = extractSessionToken();
    return !!(t && verifyToken(t));
  }
  // QCLI_ACCESS_TOKEN 模式：本机来源可豁免；远端需要实例令牌或有效 hesi_session cookie。
  if (!REQUIRE_LOOPBACK && isLoopbackRequest(req)) return true;
  const urlToken = (req.url || '').match(/[?&]token=([^&]+)/);
  const qt = urlToken ? safeDecode(urlToken[1]) : '';
  if (qt === TOKEN) return true;
  const st = extractSessionToken();
  return !!(st && verifyToken(st));
}

// ── Local-origin guard (anti drive-by / CSRF for a local-only service) ──
//
// Threat model (personal local tool): the server binds 127.0.0.1, so it is not
// reachable from the LAN. The realistic attack is a *browser drive-by*: the user
// visits a malicious page (http://evil.example) which issues a state-changing
// request (POST/PUT/DELETE/PATCH) to http://127.0.0.1:4264/... . CORS blocks the
// attacker from *reading the response*, but for "simple" requests the browser
// still *sends* the request, so the side effect (spawn a shell, write a file,
// run an agent) executes anyway — effectively blind RCE.
//
// This guard rejects such requests *before* any side effect runs: a mutating
// method carrying a non-loopback, non-allowlisted Origin is a cross-site attempt
// and is refused with 403. Requests with no Origin (curl / native app / same-
// origin navigation) and loopback-origin requests (the local UI) pass through.
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/**
 * Parse the origin allowlist from QCLI_CORS_ORIGINS (shared with server CORS).
 * @returns {string[]}
 */
function getAllowedOrigins() {
  return (process.env.QCLI_CORS_ORIGINS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * True if an Origin header matches the request's Host header (same-origin).
 * Browser sends Origin on every non-GET/HEAD request, including same-origin
 * POST/PUT/DELETE/PATCH. We must not block those in LAN deployments.
 * @param {string} origin
 * @param {string} host
 * @returns {boolean}
 */
function originMatchesHost(origin, host) {
  if (!origin || !host) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

/**
 * Decide whether a request should be blocked by the local-origin guard.
 * Pure/testable core (no res object needed).
 * @param {string} method
 * @param {string} [origin]
 * @param {string[]} [allowed] explicit allowlist (defaults to env)
 * @param {string} [host] request Host header (for same-origin detection)
 * @returns {boolean} true → block the request
 */
function shouldBlockCrossOrigin(method, origin, allowed = getAllowedOrigins(), host = '') {
  if (!MUTATING_METHODS.has(String(method || '').toUpperCase())) return false;
  if (!origin) return false;                 // non-browser or same-origin nav
  if (isLoopbackOrigin(origin)) return false; // the local UI
  if (originMatchesHost(origin, host)) return false; // browser same-origin POST
  if (allowed.includes(origin)) return false; // explicitly trusted
  return true;                               // cross-site mutating request → block
}

/**
 * Express middleware form of the local-origin guard. Mount early (before route
 * handlers with side effects). Reads/GET/HEAD/OPTIONS always pass.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function localOriginGuard(req, res, next) {
  const origin = req.headers?.origin || '';
  const host = req.headers?.host || '';
  if (shouldBlockCrossOrigin(req.method, origin, getAllowedOrigins(), host)) {
    return res.status(403).json({
      error: 'Forbidden: cross-origin request to a local-only service was blocked.',
      hint: 'This service only accepts state-changing requests from its own local UI. ' +
        'To allow an additional origin, set QCLI_CORS_ORIGINS on the server.',
    });
  }
  return next();
}

module.exports = {
  requireToken,
  wsAllowed,
  isAuthEnabled,
  isLoopbackAddr,
  isLoopbackOrigin,
  originMatchesHost,
  localOriginGuard,
  shouldBlockCrossOrigin,
  // 供 auth-baseline.js 复用（全局 token 边缘校验需要直接取令牌并比对）
  extractToken,
  TOKEN,
};
