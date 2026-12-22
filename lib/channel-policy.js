/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Phase 2.5: 来源感知信任分层（channel-policy）
//
// 目标（用户诉求）：
//   服务器本机（回环来源）可用高级账户操作；
//   局域网/公网访问默认降级到 user 级，仅允许个别目录读写（由既有
//   workspace 沙箱 + HESI_SHARED_ROOTS 白名单保证），工具均可用
//   （由既有 AI_EXEC_ALLOWLIST / HESI_AI_EXEC_ALLOW 保证）。
//
// 开关：HESI_CHANNEL_POLICY=lan-downgrade 启用（默认关 → 零行为变化，
//   企业模式远程 admin 不受影响）。
//
// 消费方：
//   - ws-handler 握手（ws._role 降级 + ws._channelSource 记录）
//   - ws/message-dispatch 的 wsCan()（实时账号重查封顶）
//   - lib/auth/session 的 requireAuth（HTTP 侧 req.user.role 降级）
//
// 语义：非回环来源的 admin 一律视为 user；回环来源 / 未启用 / 非 admin
//   一律原样返回（只降不升）。
// ============================================================
const { isLoopbackRequest } = require('./exposure');

/** 策略启用判定：仅当显式设置为 lan-downgrade。 */
function channelPolicyEnabled() {
  return String(process.env.HESI_CHANNEL_POLICY || '').trim() === 'lan-downgrade';
}

/** 来源分类：'loopback'（本机）| 'lan'（局域网/公网，含代理头伪造 → 一律非本机）。 */
function sourceOf(req) {
  return isLoopbackRequest(req) ? 'loopback' : 'lan';
}

/**
 * 按来源计算有效角色（无 req 场景，如 wsCan 的实时账号重查）。
 * @param {'loopback'|'lan'|undefined} source
 * @param {string} role
 * @returns {string}
 */
function effectiveRoleForSource(source, role) {
  if (!channelPolicyEnabled()) return role;
  if (source === 'loopback') return role;
  return role === 'admin' ? 'user' : role;
}

/**
 * 按请求来源计算有效角色（req 场景：握手 / HTTP requireAuth）。
 * @param {import('http').IncomingMessage} req
 * @param {string} role
 * @returns {string}
 */
function effectiveRoleFor(req, role) {
  return effectiveRoleForSource(sourceOf(req), role);
}

module.exports = { channelPolicyEnabled, sourceOf, effectiveRoleForSource, effectiveRoleFor };