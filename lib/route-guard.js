/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * 路由遮蔽防御性检查（审查建议 #1）。
 *
 * 背景：`/products/stock` 曾注册在 `/products/:id` 之后被参数路由吞掉，静默 404
 * （Express 按注册顺序匹配，「stock」被当作 :id 的值）。此类故障无声无息。
 *
 * 用法：router 定义完后调用 `shadowCheck(router)`——
 *   - 默认：发现遮蔽打印 console.warn 告警（不阻断）
 *   - `HESI_STRICT_ROUTES=1` 或 strict=true：抛错（CI 卡死，防回归）
 */

/**
 * 提取 Express Router 已注册的路由路径（按注册顺序）。
 * @param {object} router - Express Router（有 .stack）
 * @returns {string[]}
 */
function extractPaths(router) {
  if (!router || !Array.isArray(router.stack)) return [];
  const out = [];
  for (const layer of router.stack) {
    if (layer && layer.route && typeof layer.route.path === 'string') {
      out.push(layer.route.path);
    } else if (layer && layer.name === 'router' && layer.handle && layer.handle.stack) {
      // 嵌套 router（app.use('/x', subRouter)）：拼前缀后递归
      const prefix = typeof layer.regexp === 'object' && layer.regexp && layer.regexp.source
        ? String(layer.regexp.source).replace(/^\\\//, '/').replace(/\\\//g, '/').replace(/[.*+?^${}()|[\]\\]/g, '') // 简化：不深挖正则
        : '';
      // 嵌套 router 的精确前缀难以从 regexp 还原，跳过递归（顶层检查已覆盖多数场景）
      void prefix;
    }
  }
  return out;
}

/**
 * 检查路由遮蔽：含 `:param` 的路由若注册在「同段位字面路由」之前，字面路由会被吞。
 * @param {object} router - Express Router
 * @param {{ strict?: boolean }} [opts]
 * @returns {string[]} 遮蔽告警列表（无则空数组）
 */
function shadowCheck(router, { strict = false } = {}) {
  const paths = extractPaths(router);
  const warnings = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    if (!p.includes(':')) continue; // 只检查含参数路由
    const pSegs = p.split('/').filter(Boolean);
    for (let j = i + 1; j < paths.length; j++) {
      const later = paths[j];
      if (later.includes(':')) continue;
      const lSegs = later.split('/').filter(Boolean);
      if (pSegs.length !== lSegs.length) continue; // 段数不同不遮蔽（/products/:id 不遮蔽 /products/stock/x）
      let shadowed = true;
      for (let k = 0; k < pSegs.length; k++) {
        const a = pSegs[k];
        const b = lSegs[k];
        if (a.startsWith(':')) {
          // 参数位：字面或另一参数都算遮蔽（同一段位不能同时匹配两种形态）
          continue;
        }
        if (a !== b) { shadowed = false; break; }
      }
      if (shadowed) {
        warnings.push(`路由遮蔽：${p}（注册于第 ${i} 位）会吞掉字面路由 ${later}（第 ${j} 位）——字面路由必须注册在参数路由之前`);
      }
    }
  }
  if (warnings.length) {
    const msg = `[route-guard] 检测到 ${warnings.length} 处路由遮蔽：\n${warnings.join('\n')}`;
    if (strict || process.env.HESI_STRICT_ROUTES === '1') {
      throw new Error(msg);
    }
    console.warn(msg);
  }
  return warnings;
}

module.exports = { shadowCheck, extractPaths };
