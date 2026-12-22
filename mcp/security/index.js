/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Security Middleware Composer
//
// Composes auth, policy, and audit into middleware wrappers
// for tool calls and resource reads.
// ============================================================
const { checkAuth } = require("./auth");
const { checkCommand } = require("./policy");
const { logToolCall, logResourceRead } = require("./audit");
const { resolveToolCaps } = require("./capabilities");

/**
 * Wrap a tool handler with security checks.
 * @param {string} toolName
 * @param {Function} handler - async (args) => result
 * @returns {Function} wrapped handler
 */
function protectTool(toolName, handler) {
  return async (args, request) => {
    // 1. Auth check
    const auth = checkAuth(request);
    if (!auth.authorized) {
      logToolCall(toolName, args, { isError: true });
      return {
        content: [{ type: "text", text: `Unauthorized: ${auth.reason}` }],
        isError: true,
      };
    }

    // 2. Policy check —— 按「能力标签」而非硬编码工具名判定（G8）
    //    旧实现只认 execute_cli / session_write 两个名字，任何新增的执行类工具
    //    （session_create 起 shell、workbuddy_execute 跑 CLI、未来的 *_exec）
    //    都会静默绕过策略层。现在改为 resolveToolCaps 统一判定：
    //      shell → 完整命令策略；app → 仅破坏性 blocklist；未登记工具按参数键推断（fail-closed）。
    const { gate } = resolveToolCaps(toolName, args);
    if (gate && gate.text) {
      const policyCheck = gate.profile === "app"
        ? checkCommand(gate.text, { profile: "destructiveOnly" })
        : checkCommand(gate.text);
      if (!policyCheck.allowed) {
        logToolCall(toolName, args, { isError: true });
        return {
          content: [{ type: "text", text: `Policy denied: ${policyCheck.reason}` }],
          isError: true,
        };
      }
    }

    // 3. Execute
    try {
      const result = await handler(args, request);
      logToolCall(toolName, args, result);
      return result;
    } catch (err) {
      logToolCall(toolName, args, { isError: true });
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  };
}

/**
 * Wrap a resource read handler with audit.
 * @param {Function} handler - async (uri) => result
 * @returns {Function} wrapped handler
 */
function protectResource(handler) {
  return async (uri, request) => {
    // Auth check
    const auth = checkAuth(request);
    if (!auth.authorized) {
      logResourceRead(uri);
      return {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ error: auth.reason }) }],
        isError: true,
      };
    }

    try {
      const result = await handler(uri, request);
      logResourceRead(uri, result);
      return result;
    } catch (err) {
      logResourceRead(uri);
      return {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ error: err.message }) }],
        isError: true,
      };
    }
  };
}

module.exports = { protectTool, protectResource };
