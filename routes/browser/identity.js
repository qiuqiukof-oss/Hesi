/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 浏览器路由身份解析（P1-1 跨用户隔离）
//
// 从 Express req 提取调用者身份 key，用于农场 context 归属匹配
// （_owner === key）。口径与 routes-farm.js 的 /farm/mine 一致：
//   req.user.id || req.user.username || 'local'
// 返回 'local' 时表示单机/管理通道（MCP 内部回调、回环机主），
// 这类调用共享 ctx-0 附近的默认上下文，不做 per-user 隔离（本地模式无多用户）。
// ============================================================
'use strict';

function uidOf(req) {
  if (req && req.user) return req.user.id || req.user.username || 'local';
  return 'local';
}

module.exports = { uidOf };
