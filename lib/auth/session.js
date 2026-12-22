/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Session Management (A1)
//
// Stateless, HMAC-signed session tokens (no express-session dependency).
// A token is `<base64url(payload)>.<base64url(hmac)>`. Express middleware
// extracts the token (Bearer header / cookie / query) and resolves req.user.
//
// Mode behavior:
//   - local (default): personal mode → full admin access, no login required.
//   - enterprise:      multi-user accounts enforced; valid session required.
//   - QCLI_ACCESS_TOKEN (legacy single token) still grants admin in either mode.
// ============================================================
const crypto = require('crypto');
const { SESSION_SECRET } = require('../config');
const rbac = require('./rbac');
const { getExposure, isLoopbackRequest } = require('../exposure');
const channelPolicy = require('../channel-policy');
const { isInternalRequest } = require('../internal-token');
const accounts = require('./accounts');
const { isHttpsConfigured } = require('../server-factory');

// 进程内自调用的身份档位 —— 故意不是 admin。
// 内置 AI 工具实际触达的端点集合是封闭的（/clis /agents /workflows /project/analyze
// /tools/{read-file,list-dir,exec,write-file} /browser/*），全部落在 user 档之内。
// 给 admin 属于超发：一旦以后有人加了打到 config:write / users:write 的工具，
// 它会静默拿到系统配置与账号管理权；锁在 user 档能让那种情况直接 403 暴露出来。
const INTERNAL_ACTOR = Object.freeze({ id: 'internal', username: 'internal', role: 'user' });

function sign(body) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
}

// ── 会话时长策略（P2-2）──
// 旧实现：固定 7 天绝对有效期。两头都不划算——
//   · 活跃用户每 7 天被强制踢一次（纯摩擦，没有安全收益）；
//   · 令牌一旦泄露，7 天内无条件可用，且续不续期都一样，没有硬顶。
// 现在改成「滑动窗口 + 绝对硬顶」：
//   · SESSION_TTL_MS          —— 不活动超过这个时长即失效（默认 7 天）
//   · SESSION_RENEW_AFTER_MS  —— 寿命过半时顺带续签（默认 3.5 天；避免每个请求重签 cookie）
//   · SESSION_MAX_LIFETIME_MS —— 自**首次登录**起的绝对上限，到点必须重新输密码（默认 30 天）
// 三个值均可用环境变量覆盖，便于企业部署按自身合规要求收紧。
const SESSION_TTL_MS = Number(process.env.HESI_SESSION_TTL_MS) || 7 * 24 * 3600 * 1000;
const SESSION_MAX_LIFETIME_MS = Number(process.env.HESI_SESSION_MAX_LIFETIME_MS) || 30 * 24 * 3600 * 1000;
const SESSION_RENEW_AFTER_MS = Math.floor(SESSION_TTL_MS / 2);
const SESSION_COOKIE = 'hesi_session';

/** 统一的会话 cookie 属性，避免 auth 路由与滑动续期两处写法漂移。 */
function sessionCookieOptions(maxAgeMs = SESSION_TTL_MS) {
  // 内置 HTTPS 模式下置 secure：会话 cookie 只经 TLS 传输，防 http 明文泄露。
  return { httpOnly: true, sameSite: 'lax', path: '/', secure: isHttpsConfigured(), maxAge: maxAgeMs };
}

/**
 * 签发会话令牌。
 * @param {{id:string,username:string,role:string}} user
 * @param {number} [ttlMs]           本次滑动窗口时长
 * @param {{iat0?:number}} [opts]    续签时透传首次登录时刻（用于绝对寿命上限）
 */
function createSession(user, ttlMs = SESSION_TTL_MS, opts = {}) {
  const iat = Date.now();
  // iat0：首次登录时刻。续签时原样带上——否则「无限续期」会架空绝对上限。
  const iat0 = Number(opts.iat0) || iat;
  const payload = {
    sub: user.id, username: user.username, role: user.role,
    // L3 修复（local-agent 设备令牌）：scope 声明令牌用途。
    // 'device' = 仅供 /ws/local-agent 握手，不可用作通用 API 会话（见 requireAuth）。
    scope: opts.scope || null,
    iat, iat0,
    // 滑动窗口不得越过绝对硬顶
    exp: Math.min(iat + ttlMs, iat0 + SESSION_MAX_LIFETIME_MS),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

/**
 * 滑动续期判定：命中则返回新令牌，否则返回 ''（不续）。
 * 不续期的两种情况：① 令牌还很新（不必每请求重签）；② 已达绝对寿命上限。
 * @param {object} payload 已验签的旧 payload
 * @param {{id:string,username:string,role:string}} user 账号库里的实时身份
 */
function maybeRenewSession(payload, user) {
  const now = Date.now();
  // 兼容 P2-2 之前签发的旧令牌（无 iat0 字段）：以 iat 兜底
  const iat0 = Number(payload && payload.iat0) || Number(payload && payload.iat) || now;
  if (now - iat0 >= SESSION_MAX_LIFETIME_MS) return '';            // 到硬顶 → 只能重新登录
  if (now - (Number(payload && payload.iat) || 0) < SESSION_RENEW_AFTER_MS) return '';
  return createSession(user, SESSION_TTL_MS, { iat0 });
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  let expected;
  try { expected = sign(body); } catch { return null; }
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  } catch { return null; }
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')); }
  catch { return null; }
  if (payload.exp && Date.now() > payload.exp) return null;
  return payload;
}

function extractToken(req) {
  const auth = req.headers && req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
  if (req.cookies && req.cookies.hesi_session) return req.cookies.hesi_session;
  if (req.query && typeof req.query.session === 'string') return req.query.session;
  return '';
}

// Resolve req.user. Never throws — delegates to next() with an appropriate identity.
// 透明登录（v0.9.3）核心：
//   - 回环（本机）：自动 admin，零摩擦（机主 = 老板，CORS/Origin 已挡 drive-by）。
//   - 非回环（LAN/公网）：必须持有效会话令牌，否则 401 needsLogin → 前端跳登录页。
function requireAuth(req, res, next) {
  // 0) 本进程自调用（内置 AI 工具 / bot 转发 / 浏览器脚本 → 打回自己的 /api）。
  //    身份只由「进程内随机令牌」(x-hesi-internal) 证明：令牌仅存在于本进程内存、
  //    不落盘、不进日志、每次启动都不同。lib/internal-token.js 已做定长比较，能证明
  //    「请求来自本进程」，**无需再叠加 isLoopbackRequest(req)**——那是「机主 / 透明登录」
  //    的判据（查请求来源 IP），语义不同且与内部自调用无关；一旦反代注入 x-forwarded-*
  //    头、或内部回调改用非回环地址，叠加该判据反而会让内部工具再次 401。
  //    令牌本身是强凭据（64 hex 随机，远端无法伪造/猜出），不依赖来源 IP 也不会开提权后门。
  //    少了这条，AUTH_MODE=enterprise（回环也强制登录）下自调用的 fetch 不带 cookie，
  //    所有内置工具恒 401 "Authentication required" —— exec_terminal / read_file /
  //    list_directory / list_clis / list_workflows / list_agents / analyze_workspace 全线阵亡。
  if (isInternalRequest(req)) {
    req.user = { ...INTERNAL_ACTOR };
    req.isAuthed = true;
    req.isInternal = true;
    return next();
  }

  const token = extractToken(req);
  // 本机机主（请求来自回环 + 非企业模式）：无论是否带会话 cookie，都拥有 admin 等价权限。
  // 见 requireRole 中的说明 —— 他清掉 cookie 就是 admin，拦他没有任何安全收益。
  //
  // 判据用 isLoopbackRequest(req)（请求来源 IP）而不是 getExposure().level（服务绑定地址）：
  // HOST=0.0.0.0 时后者恒为 public，机主本人坐在服务器前也会被当成外人。
  // 与 lib/access-auth.js 的 requireToken/wsAllowed、ws-handler 的握手判据保持一致。
  const loopbackOwner = isLoopbackRequest(req) && getExposure().authMode !== 'enterprise';

  // 1) Valid session token from our own auth system
  if (token) {
    const p = verifyToken(token);
    if (p) {
      // L3 修复（local-agent 设备令牌全权）：scope='device' 的令牌仅用于 /ws/local-agent
      // 握手，绝不可作为通用会话令牌访问 /api/*（否则等价于完整账号，外泄即全权）。
      // /ws/local-agent 握手走 ws-handler 的 verifyToken 直验，不受此处拦截影响。
      if (p.scope === 'device') {
        return res.status(401).json({ error: 'Authentication required', needsLogin: true });
      }
      // 反查账号库：账号被停用/删除/角色降级后会话即时失效
      const live = accounts.getUserById(p.sub);
      if (!live || !live.active) {
        return res.status(401).json({ error: 'Authentication required', needsLogin: true });
      }
      // 无状态令牌的吊销位：改密时间晚于签发时间 → 旧令牌作废（防盗号后旧 token 长期可用）
      if (live.pwdChangedAt && p.iat < live.pwdChangedAt) {
        return res.status(401).json({ error: 'Session revoked', needsLogin: true });
      }
      const role = channelPolicy.effectiveRoleFor(req, live.role || p.role);
      req.user = { id: p.sub, username: live.username || p.username, role, hidePageEntries: !!live.hidePageEntries };
      req.isAuthed = true;
      req.isLoopbackOwner = loopbackOwner;
      // P2-2：活跃会话滑动续期。只对 cookie 会话下发新 cookie —— Bearer 客户端
      // （脚本 / bot）自己管理令牌，给它们塞 Set-Cookie 既无用也可能被误存。
      if (req.cookies && req.cookies[SESSION_COOKIE] === token && res && typeof res.cookie === 'function') {
        const renewed = maybeRenewSession(p, req.user);
        if (renewed) {
          try { res.cookie(SESSION_COOKIE, renewed, sessionCookieOptions()); } catch { /* 响应已发出 → 忽略 */ }
        }
      }
      return next();
    }
  }

  // 2) Legacy single access token (personal deploy, opt-in)
  const legacy = process.env.QCLI_ACCESS_TOKEN;
  if (legacy && token === legacy) {
    req.user = { id: 'local', username: 'local', role: channelPolicy.effectiveRoleFor(req, 'admin') };
    req.isAuthed = true;
    return next();
  }

  // 3) 回环来源 + 本地模式（机主）：自动 admin，零摩擦。企业模式即便回环也要求登录。
  // 注意：authMode 取自 getExposure() 的运行时值（直接读 process.env），而非 lib/config
  // 中加载时一次性固化的副本，保证 AUTH_MODE 在进程生命周期内动态生效、与暴露面判断一致。
  if (loopbackOwner) {
    // 回环机主天然 loopback，effectiveRoleFor 原样返回 admin（Phase 2.5 只降非回环来源）
    req.user = { id: 'local', username: 'local', role: channelPolicy.effectiveRoleFor(req, 'admin') };
    req.isAuthed = false;
    req.isLoopbackOwner = true;
    return next();
  }

  // 4) Exposed (LAN / public) and no valid session → force transparent login.
  return res.status(401).json({ error: 'Authentication required', needsLogin: true });
}

// Role/capability gate. Honors RBAC in every mode (local included):
// admin 直通；其余按 rbac.can 判定；未登录 → 401；无权限 → 403。
function requireRole(permission) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (req.user.role === 'admin') return next();
    // 本机机主豁免：回环免登录本就是 admin，若他曾用某个低权限账号登录过，浏览器里
    // 残留的 cookie 会把机主自己锁成 viewer/user（"在自己电脑上加不了成员"）。
    // 放行不降低安全性 —— 他删掉 cookie 立刻就是 admin，这里只是省掉那一步。
    if (req.isLoopbackOwner) return next();
    if (rbac.can(req.user.role, permission)) return next();
    // GAP-7（信息收敛）：企业模式下 403 仅返回所需权限，不回显调用者 role/username
    // （避免向未授权请求泄露账号角色/用户名）。
    return res.status(403).json({
      error: 'Insufficient permissions',
      required: permission,
    });
  };
}

// 方法级权限闸。
//
// 为什么需要它：一个 router 里通常读写混装（GET /api/experts 列表 + POST /api/experts
// 新建）。若在挂载点一刀切 requireRole('config:write')，写是堵住了，但只读 GET 也被
// 连坐 403 —— viewer 会看不到专家/工作区/CLI/模型列表，等于把「只读角色」做成了废号。
// 这里按 HTTP 方法分流：安全方法走 readPermission，改动方法走 writePermission。
//
// 注意：这依赖「GET 无副作用」这一 REST 约定。若某个 GET 实际会执行命令/改状态，
// 必须在该路由内部再加一道闸，不能只靠这里。
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function requireRoleByMethod(writePermission, readPermission) {
  const readGate = requireRole(readPermission || String(writePermission).replace(/:write$/, ':read'));
  const writeGate = requireRole(writePermission);
  return (req, res, next) => {
    const method = String((req && req.method) || 'GET').toUpperCase();
    return SAFE_METHODS.has(method) ? readGate(req, res, next) : writeGate(req, res, next);
  };
}

// ── 日志脱敏（M-sec + Phase8 扩展）──
// 错误日志里经常直接打印 req.originalUrl，而 URL 可能带 ?token=xxx / ?api_key=yyy
// 这类凭据。把它们打到控制台/日志文件等于明文泄露。统一在此脱敏后再落日志。
// Phase8：扩展覆盖「命令全文/输出/路径」——CLI 工具调用日志会打印完整命令串，
// 其中可能内嵌 --password xxx / token=yyy / Authorization: Bearer zzz 等凭据；
// 规则均保留「键名/命令名」只遮「值」，排障信息不丢失。
const SENSITIVE_PARAM_RE = /([?&](?:token|secret|session|password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|setup[_-]?token)=)[^&\s#]+/gi;
// Authorization: Bearer/Token/Basic <value>；或裸 `Bearer <value>` 形式
const SENSITIVE_BEARER_RE = /\b(authorization\s*[:=]\s*(?:bearer|token|basic)\s+)[^\s,;"']+/gi;
const SENSITIVE_BARE_BEARER_RE = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
// CLI 标志内联值：--password xxx / --api-key=yyy / -token zzz
// 注意不能用 \b 锚在 '-' 前（'-' 非单词字符，边界不成立），改用 ^ 或空白锚定。
const SENSITIVE_FLAG_RE = /(^|\s)(--?(?:password|passwd|token|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth)(?:[=\s]+))[^\s"'&]+/gi;
// key=value 赋值：token=xxx / PASSWORD="yyy"（保留键名与引号）
const SENSITIVE_KV_RE = /\b((?:token|secret|session|password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization)\s*=\s*(["']?))[^\s;&|"'"]+/gi;
// URL userinfo：https://user:pass@host → https://***@host
const SENSITIVE_USERINFO_RE = /(https?:\/\/)[^/@\s]+@/gi;

/**
 * 把字符串里的敏感值（URL 查询参数、Authorization、CLI 标志内联值、
 * key=value 赋值、URL userinfo）替换成 ***。
 * 非字符串或空串原样返回，绝不对入参做破坏性改动。
 * @param {string} value
 * @returns {string}
 */
function redactSensitive(value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  let out = value.replace(SENSITIVE_PARAM_RE, '$1***');
  out = out.replace(SENSITIVE_BEARER_RE, '$1***');
  out = out.replace(SENSITIVE_BARE_BEARER_RE, '$1***');
  out = out.replace(SENSITIVE_FLAG_RE, '$1$2***');
  out = out.replace(SENSITIVE_KV_RE, '$1***');
  out = out.replace(SENSITIVE_USERINFO_RE, '$1***@');
  return out;
}

module.exports = {
  createSession, verifyToken, extractToken,
  requireAuth, requireRole, requireRoleByMethod,
  // P2-2：会话时长策略（供 routes/auth.js 复用，避免 cookie maxAge 两处漂移）
  maybeRenewSession, sessionCookieOptions,
  SESSION_COOKIE, SESSION_TTL_MS, SESSION_MAX_LIFETIME_MS,
  // M-sec：供错误日志脱敏 ?token= 等凭据
  redactSensitive,
};
