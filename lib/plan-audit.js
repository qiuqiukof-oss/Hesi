/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 审批审计（Phase 2「好用」）
//
// 统一审计总线（lib/audit.js）已经在写 JSONL，本模块不另起炉灶，只做两件事：
//   ① 用固定 schema 记录「审批闸做了什么决定」（type: plan_approval）；
//   ② 把这些记录渲染成**人能直接读**的纯文本 —— 审计日志最大的失败模式
//      不是没记，是记了一堆 JSON 没人看。
//
// 纪律：
//   · 全程 try/catch 静默 —— 审计失败绝不能影响 plan 执行。
//   · NODE_ENV=test 时短路，不污染测试环境与真实审计文件。
// ============================================================
'use strict';

const audit = require('./audit');

const isTest = () => process.env.NODE_ENV === 'test';

/**
 * 记录一次审批闸决策。
 * @param {object} e
 * @param {string} [e.execId]
 * @param {string} [e.stepId]
 * @param {string} [e.goal]
 * @param {string} [e.action]
 * @param {string} [e.cwd]
 * @param {string} [e.riskLevel] read|write|network|sensitive
 * @param {string[]} [e.riskReasons]
 * @param {string} e.decision requested|approved|rejected|auto-approved|cached
 * @param {boolean} [e.mandatory] 是否强制审批（不可被完全访问跳过）
 * @param {string[]} [e.preview] 执行前预览行
 */
function logApproval(e) {
  if (isTest()) return null;
  try {
    return audit.log({
      type: 'plan_approval',
      action: e.decision,
      execId: e.execId || null,
      stepId: e.stepId || null,
      goal: e.goal || null,
      cmd: e.action || null,
      cwd: e.cwd || null,
      risk: e.riskLevel || null,
      riskReasons: Array.isArray(e.riskReasons) ? e.riskReasons.slice(0, 6) : [],
      mandatory: !!e.mandatory,
      preview: Array.isArray(e.preview) ? e.preview.slice(0, 6) : [],
    });
  } catch { return null; }
}

/**
 * 查询审批审计记录（最新在前）。
 * @param {{execId?:string, since?:string, limit?:number}} [q]
 * @returns {Array<object>}
 */
function queryApprovals(q = {}) {
  try {
    let rows = audit.query({ type: 'plan_approval', since: q.since, limit: 0 }) || [];
    if (q.execId) rows = rows.filter((r) => r.execId === q.execId);
    const limit = q.limit && q.limit > 0 ? q.limit : 100;
    return rows.slice(0, limit);
  } catch { return []; }
}

const RISK_ICON = { read: '·', write: '~', network: '↗', sensitive: '!' };
const DECISION_TEXT = {
  requested: '待审批', approved: '已通过', rejected: '已驳回',
  'auto-approved': '自动放行', cached: '沿用上次审批',
};

/**
 * 渲染成人类可读的纯文本（供本地 `hesi audit` / 前端「审计」面板直接展示）。
 * @param {Array<object>} rows
 * @returns {string}
 */
function renderApprovalsText(rows) {
  if (!Array.isArray(rows) || !rows.length) return '（暂无审批记录）';
  const out = [];
  for (const r of rows) {
    const when = (r.t || '').replace('T', ' ').slice(0, 19);
    const icon = RISK_ICON[r.risk] || '·';
    const decision = DECISION_TEXT[r.action] || r.action || '?';
    out.push(`[${when}] ${icon} ${decision}${r.mandatory ? '（强制）' : ''}  ${r.goal || r.stepId || ''}`);
    if (r.cmd) out.push(`    $ ${r.cmd}`);
    if (Array.isArray(r.riskReasons) && r.riskReasons.length) {
      out.push(`    风险：${r.risk || '?'} — ${r.riskReasons.join('；')}`);
    }
    for (const p of (r.preview || [])) out.push(`    预览：${p}`);
    if (r.execId) out.push(`    exec ${r.execId}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}

module.exports = { logApproval, queryApprovals, renderApprovalsText, RISK_ICON, DECISION_TEXT };
