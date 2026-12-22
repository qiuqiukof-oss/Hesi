/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Auth Baseline — global, opt-in token enforcement for ALL /api routes.
//
// Why this exists (见 AUDIT / 评估报告 M1):
//   Individual routers are wrapped with `requireToken` by hand, but several
//   endpoints (tts / gallery / skills / experts / capabilities / …) were
//   mounted WITHOUT it, so when QCLI_ACCESS_TOKEN is set a *remote* client
//   could still reach them without a token. Rather than remember to wrap
//   every new endpoint, this middleware enforces the policy at the edge:
//
//   - QCLI_ACCESS_TOKEN UNSET  → no-op (fully open, dev/local mode).
//     Identical to today's behavior — zero regression for local use.
//   - QCLI_ACCESS_TOKEN SET    → loopback clients stay exempt (the local
//     browser UI is served from the same machine), but every *remote* request
//     must present the token EXCEPT paths explicitly listed in `allowPublic`.
//     This is fail-closed: future endpoints under /api are protected by
//     default instead of relying on each author to wrap them.
//
// It intentionally mirrors the loopback-exempt logic of `requireToken` so the
// local UI keeps working unchanged, and complements (does not replace) the
// per-route `requireToken` wrappers (they remain as defense-in-depth).
// ============================================================
const { isAuthEnabled, extractToken, TOKEN } = require('./access-auth');
// 回环判据必须复用 isLoopbackRequest（自带 x-forwarded-* 反代保护），
// 不能只用 isLoopbackAddr(req.ip)——经本机反代转发时 req.ip 是 127.0.0.1，
// 会被误判为本机 → token 校验被完全绕过（GAP-8）。
const { isLoopbackRequest } = require('./exposure');

/**
 * Build the global auth-baseline middleware.
 * @param {{ allowPublic?: string[] }} [opts]
 *   allowPublic — full /api paths reachable by remote clients WITHOUT a token
 *   even when QCLI_ACCESS_TOKEN is set. Keep this list tiny and intentional
 *   (local-only / read-only metadata endpoints). Defaults to empty → fail-closed.
 * @returns {import('express').RequestHandler}
 */
function createAuthBaseline(opts = {}) {
  const allowPublic = new Set(opts.allowPublic || []);
  // 可选 webhook 例外：平台服务器回调无法携带 HESI 会话 / 实例令牌，
  // 鉴权由各适配器内签名校验负责（fail-closed）。不设 QCLI_ACCESS_TOKEN 时本模块
  // 为 no-op，故 webhook 例外仅在 token 模式下生效，与企业模式全局 requireAuth 放行一致。
  const isWebhook = typeof opts.isWebhook === 'function' ? opts.isWebhook : null;
  return function authBaseline(req, res, next) {
    if (!isAuthEnabled) return next(); // fail-open: local mode unchanged

    // 回环（本机浏览器 UI）豁免：用 socket 层真实来源 IP，且带反代保护。
    if (isLoopbackRequest(req)) return next();

    // 机器人平台 webhook 回调例外（签名校验负责鉴权）。
    if (isWebhook && isWebhook(req)) return next();

    // Strip query string for path matching.
    const path = (req.originalUrl || req.url || '').split('?')[0];
    for (const p of allowPublic) {
      if (path === p || path.startsWith(`${p  }/`)) return next();
    }

    const t = extractToken(req);
    if (t && t === TOKEN) return next();

    return res.status(401).json({
      error: 'Unauthorized: missing or invalid access token.',
      hint: 'Set QCLI_ACCESS_TOKEN on the server, then pass it via ' +
        'Authorization: Bearer <token> (HTTP) or ?token=<token> (WebSocket).',
    });
  };
}

module.exports = { createAuthBaseline };
