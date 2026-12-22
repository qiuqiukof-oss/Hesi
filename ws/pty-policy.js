/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// PTY Policy — bridge between MCP policy engine and WS/PTY layer
//
// Imports the existing checkCommand / checkFilePath from
// mcp/security/policy.js and wraps them with WS-specific error
// reporting. Also manages per-connection session modes
// (readonly / normal) so frontend can toggle protection.
//
// Usage:
//   const { createPTYPolicy } = require('./ws/pty-policy');
//   const ptyPolicy = createPTYPolicy();
//   ptyPolicy.checkCLI('npm install')  → { allowed: true }
//   ptyPolicy.setMode(ws, 'readonly')   → blocks all input
// ============================================================
// G1（接口对齐）：命令级策略统一经 policy-service 转发（原直连 mcp/security/policy）
const { checkCommand: mcpCheckCommand, checkFilePath: mcpCheckFilePath, evaluateAiExec } = require('../lib/policy-service');
const { resolveCliExecutable } = require('../cli-discovery');
const { isAgentAllowed } = require('../lib/agent-sandbox');

// ── Session modes ──
const MODE_READONLY = 'readonly';
const MODE_NORMAL = 'normal';

/**
 * Create a PTY-layer policy instance.
 *
 * Manages a per-WebSocket session mode map and wraps the MCP
 * policy engine with WS-compatible error reporting.
 *
 * @returns {PTYPolicy}
 */
function createPTYPolicy() {
  /** Map<WebSocket, 'readonly' | 'normal'> */
  const sessionModes = new WeakMap();

  return {

    /**
     * Check whether a CLI command is allowed by policy.
     * Delegates to mcp/security/policy.checkCommand().
     *
     * @param {string} command — full command string (e.g. "npm install")
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkCLI(command) {
      return mcpCheckCommand(command);
    },

    /**
     * Check whether a file path is allowed.
     * Delegates to mcp/security/policy.checkFilePath().
     *
     * @param {string} filePath
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkPath(filePath) {
      return mcpCheckFilePath(filePath);
    },

    /**
     * Check a CLI entry before spawning its PTY.
     * Verifies both the command name and path.
     *
     * @param {object} cliEntry — { id, name, path, args }
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkCLIEntry(cliEntry) {
      // 1. Check the command name/args against policy
      const fullCmd = [cliEntry.name, ...(cliEntry.args || [])].join(' ');
      const cmdCheck = mcpCheckCommand(fullCmd);
      if (!cmdCheck.allowed) return cmdCheck;

      // 2. Verify the executable is reachable. Resolve via resolveCliExecutable,
      //    which self-heals against stale cached paths (e.g. a registry copied
      //    from another machine) by falling back to PATH resolution of the name.
      //    CLI tools are system-wide executables (cmd.exe, node.exe, python.exe
      //    etc.) that naturally live outside the project root, so we only check
      //    reachability — not a project-root sandbox.
      const execPath = resolveCliExecutable(cliEntry);
      if (!execPath) {
        return { allowed: false, reason: `Executable not found: '${cliEntry.name}' (not resolvable in PATH)` };
      }

      return { allowed: true };
    },

    /**
     * Check whether an agent command is allowed.
     *
     * H2 修复：agent:launch 此前只拿 cmd 字符串跑默认 blocklist 档，且完全
     * 不管 args —— {cmd:'node', args:['-e','...']} 直接过闸 spawn RCE。
     * 现复用与 /tools/exec 同一套 evaluateAiExec 严格档（allowlist + 破坏性
     * deny，显式拦 node -e / python -c / sh -c / powershell -c 等代码执行
     * 间接调用），同时校验 args，使两条执行通道强度一致、堵死绕过。
     *
     * 白名单例外：HESI_EXEC_AGENTS_ALLOWLIST 内的 headless agent（默认
     * opencode/claude/codex/aider）不在 AI_EXEC_ALLOWLIST 中，若同样跑严格档
     * 会被整体拒绝、白名单闸形同虚设；它们已受「白名单闸 + deny 注入 + cwd
     * 收敛 + L2 checkAgentCommand(destructiveOnly)」约束。opts.agentKey 传入
     * agentId/name 时由本函数内部用 isAgentAllowed 自校验（不可被调用方误传豁免）。
     *
     * @param {string} cmd — agent executable path or name
     * @param {string[]} [args] — agent launch arguments
     * @param {{agentKey?: string}} [opts] — agentId/name，用于白名单自校验
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkAgent(cmd, args, opts) {
      const key = (opts && opts.agentKey) || '';
      const tier = opts && opts.tier;
      // open 档（仅 local 模式 maxTier='open' 时可达）：跳过白名单校验
      if (tier === 'open' || isAgentAllowed(key, tier)) return { allowed: true };
      const fullCmd = [cmd, ...(args || [])].join(' ');
      const r = evaluateAiExec(fullCmd, 0, tier);
      if (!r.allowed) {
        return { allowed: false, reason: r.reason };
      }
      return { allowed: true };
    },

    /**
     * Check an agent launch command against the destructive/service-control
     * blocklist (L2 — CLI Agent 全局修改防御). Delegates to the mcp policy engine's
     * `destructiveOnly` profile so the extended blocklist (systemctl / git push /
     * npm publish / account & persistence commands …) applies uniformly across
     * every agent channel. Returns { allowed, reason }.
     *
     * @param {string} command
     * @param {string} [tier]  档位：'open' 时仅保留破坏性兜底（仅 local 模式 open 档可达）
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkAgentCommand(command, tier) {
      return mcpCheckCommand(command, { profile: 'destructiveOnly', tier });
    },

    // ── Session mode management ──

    /**
     * Set the mode for a WebSocket connection.
     *
     * @param {object} ws   — WebSocket instance
     * @param {string} mode — 'readonly' | 'normal'
     */
    setMode(ws, mode) {
      if (mode !== MODE_READONLY && mode !== MODE_NORMAL) return;
      sessionModes.set(ws, mode);
    },

    /**
     * Get the current mode for a WebSocket connection.
     * Defaults to 'normal' when not set.
     *
     * @param {object} ws
     * @returns {'readonly' | 'normal'}
     */
    getMode(ws) {
      return sessionModes.get(ws) || MODE_NORMAL;
    },

    /**
     * Remove mode tracking for a disconnected WebSocket.
     *
     * @param {object} ws
     */
    cleanup(ws) {
      sessionModes.delete(ws);
    },

    /**
     * Check whether the session can accept input.
     * If readonly, returns { allowed: false, reason }.
     *
     * @param {object} ws
     * @returns {{ allowed: boolean, reason?: string }}
     */
    checkInputAllowed(ws) {
      const mode = sessionModes.get(ws);
      if (mode === MODE_READONLY) {
        return { allowed: false, reason: 'Session is in read-only mode. Use set_mode: normal to enable input.' };
      }
      return { allowed: true };
    },
  };
}

module.exports = { createPTYPolicy, MODE_READONLY, MODE_NORMAL };
