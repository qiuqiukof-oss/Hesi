/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Builtin Tool: exec_terminal
//
// 执行终端命令并返回输出。
// 安全性检查由 routes/tools.js 的 isSafeCommand 负责。
// ============================================================

const { fetchPost } = require('../internal-api');
const { getWorkspace } = require('../../../lib/workspace');
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { resolveTier, matchDenyCommand, execScopeDecision } = require('../../../lib/policy-service');
/**
 * @param {import('../registry').ToolRegistry} registry
 * @param {object} deps
 * @param {import('../rate-limit').TokenBucket} deps.rateLimiter
 */
function register(registry, deps) {
  const { rateLimiter } = deps;

  registry.register({
    name: 'exec_terminal',
    description: '⚠️ 这是 AI 自己的终端（服务器沙箱），**不是用户的 Hesi CLI 终端**。适用于查看文件、运行脚本、检查环境等操作。如果用户要求操作「他正在使用的终端」，必须用 session_cli 而非本工具。不适用于交互式命令（如 vim、top）。注意：命令默认在工作区目录执行。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: '要执行的终端命令',
        },
        timeout: {
          type: 'number',
          description: '超时时间（毫秒），默认 30000，最大 60000',
        },
        cwd: {
          type: 'string',
          description: '工作目录（默认=当前登录用户的个人工作区；可显式指向团队共享工作区或绝对路径；禁用区域档/开放档下可指向任意目录以支持跨盘协作）',
        },
      },
      required: ['command'],
    },
    // tierCfg（lib/permission-tier.resolveTier 产物）由聊天请求层透传；不传 → 默认档（历史行为）。
    // userId（优化2）：AI 默认在「当前登录用户的个人工作区」干活（团队共享区仍可显式指定）。
    // 本机回环 admin（id='local'）/ 未登录 → 回退全局工作区（历史行为）。
    // baseDir：聊天请求层已按 userId 算好的作用域根（个人沙箱或全局），权威采信；
    // 未透传时回退现自算逻辑（向后兼容其它调用方）。
    execute: async (args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir) => {
      // 限流（G7 档位化）：exec_terminal 消耗 1 个 token（按 requestId 隔离，避免多会话相互饿死）；
      // 按当前请求档位选择令牌桶（default/deny/open 容量不同）。
      // 注意 TokenBucketMap.tryConsume(key, cost, tier) 的参数顺序：key 在前、cost 在后。
      const tier = tierCfg || resolveTier(null);
      const _tierId = tier.tier || 'default';
      if (!rateLimiter.tryConsume(requestId, 1, _tierId)) {
        return 'Error: 操作过于频繁，请稍后再试';
      }

      const tierId = tier.tier;
      // 作用域根：优先用聊天层权威算好的 baseDir；否则回退自算（与 resolveToolBaseDir 一致）。
      // 优化2：AI 默认工作目录 = 当前用户个人工作区（user-workspaces/<uid>/）；
      // HESI_TERMINAL_CWD=global 或 admin(local)/无身份 → 回退全局工作区（团队协作）。
      let workspace = baseDir && baseDir.length ? baseDir : getWorkspace();
      if (!workspace || !workspace.length) {
        try {
          if (String(process.env.HESI_TERMINAL_CWD || '').trim() !== 'global' && userId && userId !== 'local') {
            const { getUserWorkspace } = require('../../../lib/workspace');
            workspace = getUserWorkspace(userId);
          } else {
            workspace = getWorkspace();
          }
        } catch (wErr) {
          workspace = getWorkspace(); // 个人工作区解析失败 → 回退全局
        }
      }

      // 命令黑名单（evaluateAiExec）：默认档/禁用区域档走；开放档全放开（用户机器全权）。
      if (tierId !== 'open') {
        const { isSafeCommand } = require('../../tools');
        const safety = isSafeCommand(args.command);
        if (!safety.allowed) {
          return `[Blocked] ${safety.reason}`;
        }
      }
      // 禁区命令（禁用区域档）：命中用户禁区命令则强制拦截（与 Plan 执行器一致）
      const denyHit = matchDenyCommand(args.command, (tier.approval && tier.approval.denyCommands) || []);
      if (denyHit) {
        return `[Blocked] 命中用户禁区命令（禁用区域档）: ${denyHit}`;
      }

      // 作用域（cwd）：默认档限制在 workspace；禁用区域档只拦禁区；开放档不限。
      const decision = execScopeDecision(tier, { command: args.command, cwd: args.cwd, workspace });
      if (!decision.allowed) {
        return `[Blocked] ${decision.reason}`;
      }

      try {
        const execResult = await fetchPost('/tools/exec', {
          command: args.command,
          timeout: args.timeout || 30000,
          // 非默认档已由本工具完成档位校验，/tools/exec 收到 hint 后跳过 workspace 限制与重复黑名单检查
          cwd: decision.resolvedCwd,
          tier: tierId !== 'default' ? tierId : undefined,
          // 把作用域根带给 /tools/exec，使其内部请求分支采信、与本地收口一致（修复非 admin 403）
          baseDir: workspace,
        });
        let output = '';
        if (execResult.stdout) output += `STDOUT:\n${execResult.stdout}\n`;
        if (execResult.stderr) output += `STDERR:\n${execResult.stderr}\n`;
        output += `\nExit code: ${execResult.exitCode} | Duration: ${execResult.duration}ms`;
        if (execResult.truncated) output += '\n[Output truncated]';
        return output;
      } catch (err) {
        return `Execution error: ${err.message}`;
      }
    },
  });
}

module.exports = { register };
