/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Async Route Safety — Express 4 的 async handler 兜底
//
// 背景：Express 4 不识别 async handler 返回的 Promise。handler 里
// `await` 抛错且没有 try/catch 时，rejection 既不会进错误中间件，也不会
// 触发响应 —— 请求就此永久挂起，socket 直到 requestTimeout(10min) 才释放。
// 全仓约 15 处 async handler 属于这种情况。
//
// 这里不逐处改 handler，而是在「所有路由注册完毕后」递归遍历 Express 的
// layer 栈，把每个 handler 包成「同步抛错 → next(err)、Promise 拒绝 →
// next(err)」的形式，再配一个 4 参错误中间件统一收口。
//
// 注意：
//  - 必须保持包装函数的形参个数（Express 用 fn.length 区分错误中间件）。
//  - 子 router 递归进入，不替换 router 本身（它带 stack/params 等属性）。
//  - 运行时动态挂载的插件路由不在此覆盖范围内，由
//    routes/plugin-loader/registrars.js 自己的 try/catch 兜底。
// ============================================================
'use strict';

const { redactSensitive } = require('./auth/session');

const WRAPPED = Symbol.for('hesi.asyncWrapped');

/** 判断一个 handle 是否是 Express Router（带 layer 栈） */
function isRouterHandle(fn) {
  return typeof fn === 'function' && Array.isArray(fn.stack);
}

/** 把原函数的自有属性搬到包装函数上，避免丢失中间件挂的标记 */
function carryProps(from, to) {
  for (const key of Object.getOwnPropertyNames(from)) {
    if (key === 'length' || key === 'name' || key === 'prototype') continue;
    try {
      to[key] = from[key];
    } catch { /* 只读属性忽略 */ }
  }
  return to;
}

/**
 * 包装单个 handler：同步异常与 Promise 拒绝都转交 next(err)。
 * @param {Function} fn
 * @returns {Function}
 */
function wrapHandle(fn) {
  if (fn[WRAPPED]) return fn;

  let wrapped;
  if (fn.length >= 4) {
    // 错误处理中间件 (err, req, res, next)
    wrapped = function (err, req, res, next) {
      try {
        const r = fn.call(this, err, req, res, next);
        if (r && typeof r.then === 'function') r.then(undefined, next);
        return r;
      } catch (e) {
        return next(e);
      }
    };
  } else {
    wrapped = function (req, res, next) {
      try {
        const r = fn.call(this, req, res, next);
        if (r && typeof r.then === 'function') r.then(undefined, next);
        return r;
      } catch (e) {
        return next(e);
      }
    };
  }

  carryProps(fn, wrapped);
  wrapped[WRAPPED] = true;
  return wrapped;
}

/**
 * 递归包装 Express app / router 上已注册的所有 handler。
 * 幂等：重复调用不会二次包装。
 * @param {any} target app 或 router
 * @param {Set<any>} [seen] 防环
 * @returns {number} 实际包装的 handler 数
 */
function wrapAsyncRoutes(target, seen = new Set()) {
  const stack = target && (target.stack || (target._router && target._router.stack));
  if (!Array.isArray(stack) || seen.has(stack)) return 0;
  seen.add(stack);

  let count = 0;
  for (const layer of stack) {
    if (!layer) continue;

    // 具体路由（app.get/post/...）：真正的 handler 挂在 layer.route.stack 上，
    // layer.handle 只是 route.dispatch（同步返回 undefined），包它没用。
    if (layer.route && Array.isArray(layer.route.stack)) {
      for (const routeLayer of layer.route.stack) {
        if (!routeLayer || typeof routeLayer.handle !== 'function') continue;
        if (routeLayer.handle[WRAPPED]) continue;
        routeLayer.handle = wrapHandle(routeLayer.handle);
        count++;
      }
      continue;
    }

    if (typeof layer.handle !== 'function') continue;

    // 子 router：递归进入，不替换 router 函数本身
    if (isRouterHandle(layer.handle)) {
      count += wrapAsyncRoutes(layer.handle, seen);
      continue;
    }

    if (layer.handle[WRAPPED]) continue;
    layer.handle = wrapHandle(layer.handle);
    count++;
  }
  return count;
}

/**
 * 全局错误中间件（必须最后挂载）。
 * 把任何未处理的异常收敛成一次明确的 JSON 500，而不是让请求悬着。
 * @param {object} [opts]
 * @param {boolean} [opts.exposeStack] 是否在响应里带上 stack（默认仅非 production）
 * @returns {Function}
 */
function createErrorHandler(opts = {}) {
  const exposeStack = opts.exposeStack ?? process.env.NODE_ENV !== 'production';

  // eslint-disable-next-line no-unused-vars -- Express 靠 4 个形参识别错误中间件
  return function hesiErrorHandler(err, req, res, next) {
    const status = Number(err && (err.status || err.statusCode)) || 500;
    const message = (err && err.message) || 'Internal Server Error';

    console.error(`[error] ${req.method} ${redactSensitive(req.originalUrl)} → ${status}: ${message}`);
    if (err && err.stack && status >= 500) console.error(err.stack);

    // 响应已经开始（例如 SSE 流中途出错）：只能断开，不能再写 JSON 头
    if (res.headersSent) {
      try { res.end(); } catch { /* already destroyed */ }
      return;
    }

    const body = { error: message };
    if (exposeStack && err && err.stack && status >= 500) body.stack = String(err.stack).split('\n').slice(0, 8);
    res.status(status).json(body);
  };
}

module.exports = { wrapAsyncRoutes, createErrorHandler, wrapHandle };
