/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
// @ts-check
// ============================================================
// Policy Service — 统一策略判定接口（G1 · 接口对齐）
//
// 背景（方案 §Phase 4 #3）：此前存在双策略引擎，消费方分散直连——
//   - mcp/security/policy.js   命令级策略（blocklist / allowlist / aiExec / destructiveOnly）
//   - lib/permission-tier.js   档位级策略（三档 default/deny/open + 工作区/禁区执行面判定）
//
// 本模块只做「接口对齐」，不改任何判定语义（纯转发）：
//   1. 统一判定契约 decide(ctx) → { allowed, reason, meta }，
//      用 ctx.kind 区分判定维度（command / aiExec / filePath / execScope）；
//   2. 透传两引擎全部既有导出，消费方迁移仅改 import 一行，行为零变化；
//   3. 两引擎保留；未来合并只在模块内部收敛，消费方零改动。
//
// 安全边界：判定强度由底层引擎保证；本模块不引入新的放行/拦截逻辑。
// ============================================================

'use strict';

const cmdPolicy = require('../mcp/security/policy');
const tier = require('./permission-tier');

/**
 * 统一判定契约。
 * @param {object} ctx
 * @param {'command'|'aiExec'|'filePath'|'execScope'} ctx.kind 判定维度
 * @returns {{allowed:boolean, reason?:string, meta?:object}}
 */
function decide(ctx) {
  if (!ctx || typeof ctx !== 'object' || !ctx.kind) {
    throw new TypeError('policy-service.decide(ctx): ctx.kind is required');
  }
  switch (ctx.kind) {
    case 'command': {
      // 命令级判定：默认 blocklist；options.profile 支持 destructiveOnly
      // tier 参数：open 档时仅保留破坏性兜底（仅 local 模式 maxTier='open' 时可达）
      const opts = ctx.options || {};
      if (ctx.tier) opts.tier = ctx.tier;
      const r = cmdPolicy.checkCommand(ctx.command, opts);
      return {
        allowed: r.allowed,
        reason: r.reason,
        meta: { engine: 'mcp/security/policy', profile: opts.profile },
      };
    }
    case 'aiExec': {
      // AI 执行严格档：allowlist + 破坏性 deny（显式拦 node -e / python -c / sh -c 等）
      // tier 参数：open 档时跳过严格校验（仅 local 模式 maxTier='open' 时可达）。
      // 注意：当前实际 aiExec 调用走 pty-policy.checkAgent → evaluateAiExec(fullCmd, 0, tier)，
      // 已正确透传 tier；此处 decide() 入口供未来新代码使用，调用方需在 ctx 中传入 tier。
      const r = cmdPolicy.evaluateAiExec(ctx.command, 0, ctx.tier);
      return { allowed: r.allowed, reason: r.reason, meta: { engine: 'mcp/security/policy', profile: 'aiExec' } };
    }
    case 'filePath': {
      const r = cmdPolicy.checkFilePath(ctx.filePath);
      return { allowed: r.allowed, reason: r.reason, meta: { engine: 'mcp/security/policy' } };
    }
    case 'execScope': {
      // 档位级执行面判定：工作区/禁区/开放（含命令绝对路径 token 校验）
      const r = tier.execScopeDecision(ctx.cfg, ctx.opts);
      return {
        allowed: r.allowed,
        reason: r.reason,
        meta: { engine: 'lib/permission-tier', resolvedCwd: r.resolvedCwd },
      };
    }
    default:
      throw new Error(`policy-service.decide(ctx): unknown kind '${ctx.kind}'`);
  }
}

module.exports = {
  // ── 统一判定契约 ──
  decide,

  // ── 命令级引擎（mcp/security/policy）透传 ──
  checkCommand: cmdPolicy.checkCommand,
  checkFilePath: cmdPolicy.checkFilePath,
  loadPolicy: cmdPolicy.loadPolicy,
  reloadPolicy: cmdPolicy.reloadPolicy,
  matchesEntry: cmdPolicy.matchesEntry,
  evaluateAiExec: cmdPolicy.evaluateAiExec,
  splitShellSegments: cmdPolicy.splitShellSegments,
  aiExecBaseOf: cmdPolicy.aiExecBaseOf,

  // ── 档位级引擎（lib/permission-tier）透传 ──
  TIER_IDS: tier.TIER_IDS,
  LEGACY_MODE_MAP: tier.LEGACY_MODE_MAP,
  HARD_CORE: tier.HARD_CORE,
  normalizeTier: tier.normalizeTier,
  resolveTier: tier.resolveTier,
  resolveDenyList: tier.resolveDenyList,
  scopePolicy: tier.scopePolicy,
  execScopeDecision: tier.execScopeDecision,
  approvalPolicy: tier.approvalPolicy,
  ssrfPolicy: tier.ssrfPolicy,
  rateLimitPolicy: tier.rateLimitPolicy,
  contextPolicy: tier.contextPolicy,
  describeTier: tier.describeTier,
  matchDenyPath: tier.matchDenyPath,
  matchDenyCommand: tier.matchDenyCommand,
  globToRegExp: tier.globToRegExp,
  isAnchoredPattern: tier.isAnchoredPattern,
  normPath: tier.normPath,
  buildPresets: tier.buildPresets,
};