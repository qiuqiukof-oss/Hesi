/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * 错误响应统一中间件（审查建议 #7）。
 *
 * 现状：业务路由错误格式混用（{ok:false} / {success:false} / {error}，抽样
 * 62/26/24 处）。本模块提供统一兜底：
 *   - 404：{ ok:false, error:'not found', code:'NOT_FOUND' }
 *   - 500：{ ok:false, error: msg, code:'INTERNAL' }（错误信息不泄露堆栈）
 *   - 结构化日志：console.warn('[err]', { route, method, code, message })
 *
 * 约定：新代码一律 {ok:false, error, code?}；存量路由分批迁移（本次先挂兜底）。
 */

/** 404 兜底（挂在所有路由之后） */
function notFoundHandler(req, res) {
  res.status(404).json({ ok: false, error: 'not found', code: 'NOT_FOUND' });
}

/** 500 兜底（Express 错误中间件，四参签名必须保留） */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err && err.statusCode ? err.statusCode : 500;
  const message = err && err.message ? err.message : 'internal error';
  // 结构化日志：路由/方法/状态/消息，便于 AI 端排错
  console.warn(`[err] ${req.method} ${req.originalUrl || req.url} → ${status} | ${message}`);
  if (status >= 500) {
    // 5xx 不泄露堆栈细节；仅记录堆栈到日志
    if (err && err.stack) console.warn(`[err:stack] ${err.stack.split('\n').slice(0, 4).join('\n')}`);
    // ── Hesigit 黑匣子：记录全局错误（失败不影响响应）──
    try {
      require('./hesigit/logger').captureError(err, {
        source: `${req.method} ${req.originalUrl || req.url}`,
      });
    } catch (_e) { /* flight recorder must never break error handler */ }
    res.status(status).json({ ok: false, error: 'internal error', code: 'INTERNAL' });
    return;
  }
  res.status(status).json({ ok: false, error: message, code: String(status) });
}

module.exports = { notFoundHandler, errorHandler };
