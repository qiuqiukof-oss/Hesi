/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// HTTP Error — 内部错误统一收敛（Phase8，P2 卫生）
//
// 原状：路由里散落 `res.status(500).json({ error: e.message })`，
// 把内部异常详情（路径/配置/库细节）直出给客户端——排障价值为零，
// 信息泄露面却真实存在。本模块统一：详情脱敏后落日志，响应只回泛化文案。
// ============================================================
'use strict';

const { redactSensitive } = require('./auth/session');

/**
 * 把一次内部异常收敛为泛化 500 响应（详情脱敏落日志）。
 * - 尊重 err.status/statusCode（非 5xx 的 HTTP 错误码保留，如 400/404）
 * - 响应体只含泛化文案，不直出 e.message / stack
 * - SSE 已开始响应时只能断开（与 async-route 全局兜底一致）
 * @param {object} req
 * @param {object} res
 * @param {Error} [err]
 */
function respondInternalError(req, res, err) {
  const status = Number(err && (err.status || err.statusCode)) || 500;
  const detail = (err && err.message) || 'Internal Server Error';
  const url = redactSensitive((req && req.originalUrl) || (req && req.url) || '');
  console.error(`[error] ${req && req.method} ${url} → ${status}: ${redactSensitive(detail)}`);
  if (err && err.stack && status >= 500) console.error(err.stack);

  if (res.headersSent) {
    try { res.end(); } catch { /* already destroyed */ }
    return;
  }
  res.status(status).json({ error: 'Internal server error' });
}

module.exports = { respondInternalError };
