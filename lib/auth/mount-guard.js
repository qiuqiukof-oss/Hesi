/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// mountGuard —— 修复 Express 前缀挂载的「权限闸串扰」
//
// 问题：`app.use('/api', gate, routerA)` 里的 gate 会对**每一个** /api/* 请求执行，
// 哪怕 routerA 根本不处理该路径 —— Express 把 gate 和 routerA 拆成两个挂在同一
// 前缀上的 layer，gate 先跑、跑完才轮到 routerA 判断自己能不能接。
//
// routes/index.js 有 20+ 个路由器挂在裸 '/api' 前缀上，于是 A 路由器的权限闸会
// 拦下发往 B 路由器的请求 —— 先注册的闸赢，后面的闸永远没机会执行。
//
// 实测后果（修复前）：
//   user   → 任何 POST /api/*（含 /api/tools/exec）撞上 createCLIRouter 的
//            config:write 闸 → 403 Insufficient permissions
//   viewer → 任何 /api/*（连 GET）撞上 createAgentInstallRouter 的
//            requireRole('workspaces:write') → 403，只读角色形同废号
//   admin / 本机机主在 requireRole 内部直通（admin:all / isLoopbackOwner），
//   所以这个缺陷长期被掩盖，只有 AI 助手内部自调用（刻意锁 user 档）踩了出来。
//
// 修法：挂载前先用 router 自身的 stack 预匹配当前 method+path，命中才跑闸门链；
// 未命中直接 next()，把请求交给后面的挂载点。闸门与路由器就此一一对应。
//
// 安全性：这**只收窄**闸门的作用范围到它本该守护的那个路由器，不放宽任何一个
// 路由器自己的权限要求 —— 每个 router 命中时，它自己的闸门链一定会完整执行。
// ============================================================

const SAFE_FALLBACK = true; // 无法判定时保守跑闸门（宁可多拦，不可漏拦）

const MAX_DEPTH = 6; // 嵌套路由器下钻上限，防御环形/畸形结构

/**
 * 判断 router 是否会处理当前请求。
 * 注意：在 `app.use('/api', mw)` 的 mw 内，req.url 已被 Express 剥去 '/api' 前缀，
 * 与 router 内部注册的路径同一坐标系，可直接用于 layer.match()。
 *
 * 嵌套路由器必须递归下钻：routes/browser.js、plugin-market.js、system.js 都用
 * 无路径的 `router.use(subRouter)` 组装，其 layer 没有 route/方法表。若在这里
 * 保守返回 true，这些路由器的 requireRole('workspaces:write') 又会退化成
 * 「拦截所有 /api/*」—— 串扰原样复发。
 */
function routerHandles(router, req, depth = 0) {
  const stack = router && router.stack;
  if (!Array.isArray(stack)) return SAFE_FALLBACK;
  if (depth > MAX_DEPTH) return SAFE_FALLBACK;

  const rawUrl = req.url || req.originalUrl || '/';
  const pathname = rawUrl.split('?')[0] || '/';
  const method = String(req.method || 'GET').toLowerCase();

  for (const layer of stack) {
    let matched = false;
    try {
      matched = layer.match(pathname);
    } catch {
      // 匹配器异常（正则/路径畸形）→ 保守认为可能命中，跑闸门。
      return SAFE_FALLBACK;
    }
    if (!matched) continue;

    if (!layer.route) {
      const sub = layer.handle;
      // 嵌套路由器：剥掉本层已消费的前缀，递归判断子路由器能否处理。
      if (sub && Array.isArray(sub.stack)) {
        const consumed = typeof layer.path === 'string' ? layer.path : '';
        let rest = consumed && pathname.startsWith(consumed) ? pathname.slice(consumed.length) : pathname;
        if (!rest.startsWith('/')) rest = `/${rest}`;
        if (routerHandles(sub, { url: rest, method: req.method }, depth + 1)) return true;
        continue; // 子路由器接不了 → 继续看同级下一个 layer
      }
      // 普通中间件（express.json() 等）：拿不到方法表，保守跑闸门。
      return SAFE_FALLBACK;
    }

    const methods = layer.route.methods || {};
    if (methods._all) return true;
    if (methods[method]) return true;
    // Express 内部用 GET handler 响应 HEAD；OPTIONS 由 Router 自动应答 Allow。
    if (method === 'head' && methods.get) return true;
    if (method === 'options') return true;
  }
  return false;
}

/**
 * mountGuard(...middlewares, router) → 单个中间件，可直接交给 app.use(prefix, ...)。
 * 仅当 router 会处理该请求时，才依次执行 middlewares，然后进入 router。
 */
function mountGuard(...args) {
  if (args.length < 1) throw new TypeError('mountGuard() requires at least a router');
  const router = args[args.length - 1];
  const chain = args.slice(0, -1).filter(Boolean);
  if (typeof router !== 'function') throw new TypeError('mountGuard(): last argument must be a router');

  return function guardedMount(req, res, next) {
    if (!routerHandles(router, req)) return next();

    let i = 0;
    const step = (err) => {
      if (err) return next(err);
      if (i < chain.length) {
        const mw = chain[i++];
        try {
          return mw(req, res, step);
        } catch (e) {
          return next(e);
        }
      }
      return router(req, res, next);
    };
    return step();
  };
}

module.exports = { mountGuard, routerHandles };
