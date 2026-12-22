/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Auth — Bearer Token authentication for MCP Server
//
// When QCLI_MCP_TOKEN is set, all requests must include
// Authorization: Bearer <token> in the JSON-RPC request metadata.
// When not set, auth is skipped (development mode).
// Stdio transport always skips auth (local trust).
// ============================================================
const config = require("../config");

/**
 * Check if a request is authorized.
 * @param {object} request - The JSON-RPC request object
 * @returns {{ authorized: boolean, reason?: string }}
 */
function checkAuth(request) {
  // Skip auth if no token configured (dev mode)
  if (!config.mcpToken) {
    return { authorized: true };
  }

  // Extract token from request metadata or params
  // 防御：request 可能为 undefined（部分 SDK 路径不透传 request 对象）。
  // 原实现直接读 request.meta 会抛 TypeError，被 protectTool 的 catch 吞成
  // 「Error: Cannot read properties of undefined」——鉴权失败伪装成执行失败，
  // 排障时极易误判。这里显式 fail-closed 并给出可读原因。
  const req = request || {};
  const token =
    (req.meta && req.meta.authorization) ||
    (req.params && req.params._meta && req.params._meta.authorization) ||
    "";

  // Strip "Bearer " prefix if present
  const bearer = token.replace(/^Bearer\s+/i, "");

  if (!bearer || bearer !== config.mcpToken) {
    return { authorized: false, reason: "Invalid or missing authorization token" };
  }

  return { authorized: true };
}

module.exports = { checkAuth };
