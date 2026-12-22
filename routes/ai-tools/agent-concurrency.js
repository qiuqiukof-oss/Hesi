/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Agent Concurrency — 全局 + per-user 并发配额（wave2 C1）
//
// 问题背景：
//   agent_delegate（同步阻塞路径，builtin/agent.js）与
//   AgentPoolManager（异步池，agent-pool.js）原本各自维护一套并发计数器，
//   文档都写"最多 3 个"，实际却允许 6 个同时运行，与文档矛盾，且 delegate
//   路径在超时分支会重复递减计数导致计数变负、限流永久失效。
//
// 方案：两条路径共用本模块的单一配额，acquire/release 成对、幂等，
// 保证真正「最多同时运行 N 个 Agent」（含同步 + 异步之和）。
//
// wave2 C1 扩展：在全局硬顶之外，加 per-user 配额 —— 单用户最多占
// QCLI_MAX_AGENTS_PER_USER 个，避免一人占满拖垮他人（默认 4/24，全部 > 现状）。
// userId 由调用方从 WS/HTTP 身份透传；取不到时降级为 'system' 共享桶
//（同样受 per-user 上限约束，不会无限占满全局）。
// ============================================================

const config = require('../../lib/config');

const MAX_AGENTS_PER_USER = config.QCLI_MAX_AGENTS_PER_USER; // 每用户并发上限（默认 4）
const MAX_GLOBAL_AGENTS = config.QCLI_MAX_AGENTS_GLOBAL;     // 全局硬顶（默认 24）

let _globalActive = 0;
/** @type {Map<string, number>} userId -> 当前活跃数 */
const _perUser = new Map();

/** 归一化用户键：未传 userId 时落入 'system' 共享桶（仍受 per-user 上限约束）。 */
function _userKey(userId) {
  return userId || 'system';
}

/**
 * 尝试获取一个并发名额（按 userId 记 per-user，再校验全局硬顶）。
 * @param {string} [userId] - 请求方用户标识；省略时计入 'system' 桶
 * @returns {boolean} true=获取成功，false=已达 per-user 或全局上限
 */
function tryAcquireAgent(userId) {
  const u = _userKey(userId);
  const used = _perUser.get(u) || 0;
  if (used >= MAX_AGENTS_PER_USER) return false;
  if (_globalActive >= MAX_GLOBAL_AGENTS) return false;
  _perUser.set(u, used + 1);
  _globalActive++;
  return true;
}

/**
 * 释放一个并发名额（幂等，重复调用安全）。
 * @param {string} [userId] - 必须与 tryAcquireAgent 时传入的 userId 一致
 */
function releaseAgent(userId) {
  const u = _userKey(userId);
  const used = _perUser.get(u) || 0;
  if (used > 0) _perUser.set(u, used - 1);
  if (_globalActive > 0) _globalActive--;
}

/** 当前活跃 Agent 总数（含同步委派 + 异步池）。 */
function getActiveAgentCount() {
  return _globalActive;
}

/** 指定用户当前活跃 Agent 数（含 'system' 桶）。 */
function getActiveAgentCountForUser(userId) {
  return _perUser.get(_userKey(userId)) || 0;
}

// 导出名与 builtin/agent.js / agent-pool.js / 测试保持一致
module.exports = {
  MAX_GLOBAL_AGENTS,
  MAX_AGENTS_PER_USER,
  tryAcquireAgent,
  releaseAgent,
  getActiveAgentCount,
  getActiveAgentCountForUser,
};
