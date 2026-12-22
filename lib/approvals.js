/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 老板审批闸（锁② 最上级审批）—— 公共记录改动统一收口
//
// 设计要点（与讨论结论一致）：
//   - 两把锁模型中的「锁② = 老板/owner 审批」：凡改变「公共记录/全员可用
//     能力/全员 AI 行为」的写操作，企业模式下非管理员发起时，不立即执行，
//     而是写入 data/approvals.json 进入 pending，由老板（admin）在「待审批」
//     面板批准/驳回。老板本人（或本地/个人模式）发起则直接执行。
//   - 本地/个人模式没有「公共记录」可保护，requireAuth 直接给 admin，故
//     体验不变（一键执行），审批逻辑天然只在企业模式生效。
//   - 复用 Plan 执行器的思路：这里是「持久化 + 可审计」版（restart 不丢），
//     不是内存 Map，因为审批跨请求、需要留痕。
//
// 受控动作目前覆盖：
//   connector:onboard / connector:import / connector:import-raw /
//   connector:remove / profile:set
// 后续要新增受控动作，只需在 applyApproval 的 switch 里加一个分支。
// ============================================================
'use strict';

const path = require('path');
const { DATA_DIR, AUTH_MODE } = require('./config');
const hub = require('../mcp/hub');
const profile = require('./assistant-profile');
const storage = require('../lib/memory/storage');
const bus = require('./event-bus');

const FILE = path.join(DATA_DIR, 'approvals.json');

/** WS 广播钩子（由 server 启动时注入），用于实时刷新「待审批」面板。 */
let _broadcast = null;

// 2026-08-14（复刻 另一版本线完善）：注册执行器表——批准后由 applyApproval 调用完成
// 「真实操作续跑」（进销存过账/作废/删除的真挂起闭环）。与既有 switch 分支共存：
// 内置动作走 switch，动态动作走 executor（default 分支查找）。
const EXECUTORS = new Map();

function registerExecutors(map) {
  for (const [key, fn] of Object.entries(map || {})) {
    if (typeof fn === 'function') EXECUTORS.set(key, fn);
  }
  return EXECUTORS.size;
}
function setBroadcast(fn) { _broadcast = typeof fn === 'function' ? fn : null; }

function _load() {
  const db = storage.readJSON(FILE, { approvals: [] });
  if (!db || !Array.isArray(db.approvals)) db.approvals = [];
  return db;
}

function _save(db) {
  try {
    // P1-1: 原子写（temp + rename + .bak 兜底），避免并发读改写撕裂文件
    storage.writeJSON(FILE, db);
  } catch (e) {
    console.error('[approvals] save failed:', e && e.message);
  }
}

function _notify() {
  if (_broadcast) {
    try { _broadcast({ type: 'approval-update', ts: Date.now() }); } catch { /* ignore */ }
  }
}

/**
 * 集中的「真实执行」：被直接执行路径与「审批通过」路径复用，避免逻辑分叉。
 * 任一动作失败以异常上抛，由调用方转成 HTTP 错误。
 * @param {string} action
 * @param {object} params
 */
function applyApproval(action, params) {
  switch (action) {
    case 'connector:onboard':
      return { imported: hub.onboardFree({ enabled: !!(params && params.enabled) }) };
    case 'connector:import':
      return {
        connector: hub.importFromCache(params.sourceId, {
          env: (params && params.env) || {},
          enabled: !!(params && params.enabled),
        }),
      };
    case 'connector:import-raw': {
      const { id, name, serverName, entry, mcpConfig, env, enabled } = params || {};
      return {
        connector: hub.importRaw({
          id, name, serverName,
          entry: entry || mcpConfig,
          env: env || {},
          enabled: !!enabled,
        }),
      };
    }
    case 'connector:remove':
      hub.remove(params.id);
      return { ok: true };
    case 'profile:set':
      return { profile: profile.set((params && params.body) || {}) };
    case 'automation:step:approve':
      // 定时任务执行中的危险步骤审批：批准仅标记状态，真实步骤继续由
      // automation-scheduler 轮询决议后执行（runPlan 的 requestApproval 桥）。
      return { ok: true };
    default: {
      // 2026-08-14：注册执行器（进销存 inventory:post/void/delete 过账续跑等）。
      // 无匹配执行器时维持原 unknown action 报错（fail-closed）。
      const exec = EXECUTORS.get(action);
      if (exec) return exec(params || {});
      throw new Error(`unknown approval action: ${  action}`);
    }
  }
}

/**
 * 受控写的主入口。
 * @param {{req:object,type:string,summary:string,action:string,params:object}} opts
 * @returns {{executed:true,result:object}|{executed:false,pending:true,approvalId:string}}
 */
function withOwnerApproval({ req, type, summary, action, params }) {
  bus.emit('approval:requested', { action, params, user: req.user || null });
  const role = req.user && req.user.role;
  const isEnterprise = AUTH_MODE === 'enterprise';
  const isAdmin = role === 'admin';
  const isLeader = role === 'leader';

  // 本地/个人模式，或老板(admin)/部门领导(leader) 本人 → 直接执行（无感，不进队列）
  if (!isEnterprise || isAdmin || isLeader) {
    return { executed: true, result: applyApproval(action, params) };
  }

  // 企业模式下非管理层（成员/访客/只读）→ 进审批队列，由 admin/leader 审批
  const rec = _create({
    type, summary,
    actor: { id: req.user.id, username: req.user.username, role },
    action, params,
  });
  return { executed: false, pending: true, approvalId: rec.id };
}

function _create({ type, summary, actor, action, params }) {
  const db = _load();
  const rec = {
    id: `apr_${  Date.now().toString(36)  }${Math.random().toString(36).slice(2, 7)}`,
    type, summary, actor, action, params,
    status: 'pending',
    createdAt: Date.now(),
    resolvedAt: null,
    resolvedBy: null,
    decision: null,
  };
  db.approvals.push(rec);
  _save(db);
  _notify();
  return rec;
}

/** 列出审批记录（默认按时间倒序；可传 status 过滤 pending/approved/rejected）。 */
function list(status) {
  let arr = _load().approvals;
  // 兼容两种签名：list('pending') 或 list({ status: 'pending' })（另一版本线进销存调用为对象）
  let want;
  if (typeof status === 'string') want = status;
  else if (status && typeof status === 'object') want = status.status;
  if (want) arr = arr.filter((a) => a.status === want);
  return arr.sort((a, b) => b.createdAt - a.createdAt);
}

function get(id) {
  return _load().approvals.find((a) => a.id === id) || null;
}

/**
 * 老板决议（批准/驳回）。批准时**不在此处执行**，仅标记状态——
 * 真实执行由审批 REST 端点的 approve 处理器在 resolve 后调用 applyApproval，
 * 以便把执行结果一并返回给老板。
 * @returns {object|null} 命中则返回记录，否则 null（已不在 pending）
 */
function resolve(id, approved, by) {
  const db = _load();
  const rec = db.approvals.find((a) => a.id === id);
  if (!rec || rec.status !== 'pending') return null;
  rec.status = approved ? 'approved' : 'rejected';
  rec.decision = approved ? 'approve' : 'reject';
  rec.resolvedAt = Date.now();
  rec.resolvedBy = by || (rec.actor && rec.actor.username) || 'admin';
  _save(db);
  _notify();
  return rec;
}

/**
 * 创建一个待审批记录（供非 HTTP 流程使用，如 automation-scheduler 的步骤审批桥）。
 * @param {{type:string, summary:string, actor:{id:string,username:string,role:string}, action:string, params?:object}} opts
 * @returns {object} 创建的审批记录
 */
function requestPending({ type, summary, actor, action, params }) {
  return _create({
    type: type || 'custom',
    summary: summary || '',
    actor: actor || { id: 'local', username: 'local', role: 'admin' },
    action,
    params: params || {},
  });
}

// ──────────────────────────────────────────────
// 2026-08-14（复刻 另一版本线进销存完善）：approve / reject / cancel 决议方法。
// 批准时：resolve 标记 approved 后执行真实操作续跑——注册执行器按 rec.type 匹配
// （另一版本线语义：type 为完整键如 'inventory:post'；action 为短名如 'post'），
// 无执行器则回落 applyApproval switch（连接器等既有动作）。
// 与既有「老板面板端点 resolve 后自行调 applyApproval」的链路互不冲突
// （面板端点不调用本方法，两路都只执行一次）。
// ──────────────────────────────────────────────
async function approve(id, { by, reason } = {}) {
  const rec = resolve(id, true, by);
  if (!rec) return { ok: false, error: '审批记录不存在或已处理' };
  try {
    const exec = EXECUTORS.get(rec.type) || EXECUTORS.get(rec.action);
    const result = exec ? await exec(rec.params || {}) : applyApproval(rec.action, rec.params || {});
    return { ok: true, approval: { ...rec, status: 'approved', reason: reason || null, result } };
  } catch (e) {
    return { ok: false, error: `执行失败: ${e && e.message ? e.message : e}` };
  }
}

function reject(id, { by, reason } = {}) {
  const rec = resolve(id, false, by);
  if (!rec) return { ok: false, error: '审批记录不存在或已处理' };
  return { ok: true, approval: { ...rec, status: 'rejected', reason: reason || null } };
}

function cancel(id, { by } = {}) {
  const db = _load();
  const rec = db.approvals.find((a) => a.id === id);
  if (!rec || rec.status !== 'pending') return { ok: false, error: '审批记录不存在或已处理' };
  rec.status = 'cancelled';
  rec.decidedAt = Date.now();
  rec.decidedBy = by || 'unknown';
  _save(db);
  _notify();
  return { ok: true, approval: rec };
}

module.exports = {
  setBroadcast,
  applyApproval,
  withOwnerApproval,
  requestPending,
  registerExecutors,
  approve,
  reject,
  cancel,
  list,
  get,
  resolve,
};
