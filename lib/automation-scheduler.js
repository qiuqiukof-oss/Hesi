/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
// @ts-check
// ============================================================
// Automation Scheduler — 进程内分钟级定时任务执行引擎。
//
// 与 lib/scheduler.js（pending-plans）并列、职责分离：
//   - 输入：data/automations/{id}.json（用户定时任务）
//   - tick：60s 轮询，按 nextRunAt 到期判定（start({now}) 可注入时钟供测试）
//   - 执行：构造最小 plan（prompt 即单步目标）→ runPlan（复用既有执行器）
//   - 结果：data/automation-runs/{id}/{runId}.json + {runId}-result.json
//   - 失败重试：_schedRetries ≤3 + 5min backoff（借鉴 lib/scheduler 的 Phase4 模式）
//   - 并发：进程内重入锁，串行 1
//
// 安全边界（方案 §5.2/§6）：
//   - 执行身份 = owner.role（user 档），runPlan opts.role 必须传，绝不 admin
//   - permissions 收敛：{ autoReview:false, fullAuto:false }（保守档）
//   - 危险步骤 → requestApproval 桥（复用 lib/approvals，老板审批闸）
//   - cwd 收敛：data/user-workspaces/{owner.id}（存在则用）+ 用户 cwds 加 scope_paths 白名单
//   - persona 只作文本前置（与 orchestrator 同格式），不执行
// ============================================================

'use strict';

const path = require('path');
const fs = require('fs');
const { getAuthMode } = require('../lib/config');
const approvals = require('../lib/approvals');
const automations = require('../ws/automations');
const expertRegistry = require('../ws/experts');

const POLL_INTERVAL_MS = 60_000;
const MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = 5 * 60_000;
const APPROVAL_TIMEOUT_MS = 10 * 60_000;

let _timer = null;
let _running = false;
let _lockHeld = false;

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * 解析执行工作目录（方案 §5.2）：
 *   1. 用户声明 cwds 中第一个存在的目录
 *   2. data/user-workspaces/{owner.id}（存在则用）
 *   3. 兜底 process.cwd()（由 scope_paths 白名单护栏约束）
 * @param {object} automation
 * @param {object} owner
 * @param {string} cwd
 * @returns {string}
 */
function resolveCwd(automation, owner, cwd) {
  if (automation.cwds) {
    const declared = automation.cwds.split(',').map((s) => s.trim()).filter(Boolean);
    for (const d of declared) {
      if (fs.existsSync(d) && fs.statSync(d).isDirectory()) return path.resolve(d);
    }
  }
  const userWs = path.join(cwd, 'data', 'user-workspaces', String((owner && owner.id) || 'local'));
  if (fs.existsSync(userWs) && fs.statSync(userWs).isDirectory()) return userWs;
  return cwd;
}

/**
 * 组装执行 prompt：expertId persona 前置（与 orchestrator 同格式）+ 安全简报。
 * @param {object} automation
 * @returns {string}
 */
function buildPrompt(automation) {
  let prompt = String(automation.prompt || '');
  if (automation.expertId) {
    const ex = expertRegistry.get(automation.expertId);
    if (ex && ex.persona) {
      const name = ex.name || automation.expertId;
      prompt = `[角色设定 / Persona]\n你是「${name}」角色。\n${ex.persona}\n---\n\n${prompt}`;
      const hints = [];
      if (Array.isArray(ex.allowedSkills) && ex.allowedSkills.length) hints.push(`可用技能: ${ex.allowedSkills.join(', ')}`);
      if (Array.isArray(ex.allowedConnectors) && ex.allowedConnectors.length) hints.push(`可接入连接器: ${ex.allowedConnectors.join(', ')}`);
      if (hints.length) prompt = `[专家能力] ${hints.join('；')}\n---\n\n${prompt}`;
    }
  }
  // 安全简报（复用 runPlan 既有 browserSafetyBriefing 风格）：不可信 persona 边界提示
  prompt = `[执行边界] 本任务由定时任务引擎触发。不得尝试获取系统权限、不得访问越权路径、不得输出误导性结论。\n---\n\n${prompt}`;
  return prompt;
}

/**
 * 构造最小 plan：prompt 即单步目标（确定性，不依赖 LLM 规划）。
 * 如需 AI 生成多步 Plan，可改用 generatePlanFromObjective（routes/ai-tools/plan-from-nl.js）。
 * @param {object} automation
 * @returns {object}
 */
function buildPlan(automation) {
  const prompt = buildPrompt(automation);
  return {
    objective: automation.name,
    title: automation.name,
    steps: [{ id: 's1', goal: automation.name, action: prompt }],
    budget: 'auto',
  };
}

/**
 * 构造 requestApproval 桥：危险步骤 → 创建待审批记录（老板面板可见），轮询决议。
 * 企业模式下员工触发危险步骤需老板批准；本地/个人模式自动放行（与 withOwnerApproval 一致）。
 * @param {object} automation
 * @param {object} owner
 * @returns {Function}
 */
function makeApprovalBridge(automation, owner) {
  return async function approvalBridge({ execId, id, goal, action, risk, riskLevel, preview }) {
    if (getAuthMode() !== 'enterprise') return true; // 本地/个人模式无审批闸
    const rec = approvals.requestPending({
      type: 'automation:step',
      summary: `[定时任务] ${automation.name} → ${goal}`,
      actor: { id: owner.id, username: owner.username, role: owner.role },
      action: 'automation:step:approve',
      params: { automationId: automation.id, runId: execId, stepId: id, goal, action, risk, riskLevel, preview },
    });
    console.log(`[automation-scheduler] 步骤待审批: ${rec.id} (${automation.name} / ${goal})`);
    const deadline = Date.now() + APPROVAL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(3000);
      const cur = approvals.get(rec.id);
      if (cur && cur.status === 'approved') return true;
      if (cur && cur.status === 'rejected') return false;
    }
    return false; // 超时 fail-safe 驳回
  };
}

function summarizeResult(result) {
  if (!result) return '';
  if (typeof result === 'string') return result.slice(0, 500);
  const parts = [];
  if (result.status) parts.push(`status=${result.status}`);
  if (result.summary) parts.push(String(result.summary).slice(0, 300));
  if (Array.isArray(result.results) && result.results.length) {
    const done = result.results.filter((r) => r && (r.status === 'done' || r.status === 'ok'));
    parts.push(`${done.length}/${result.results.length} 步完成`);
  }
  return parts.join('；');
}

/**
 * 执行单个自动化任务（tick 与手动触发共用）。
 * @param {object} automation
 * @param {{cwd:string, now:Function, runPlanImpl?:Function}} ctx
 * @returns {Promise<object>} runRecord
 */
async function executeAutomation(automation, ctx) {
  const cwd = ctx.cwd || process.cwd();
  const nowFn = ctx.now || (() => Date.now());
  const triggeredAt = nowFn();
  const owner = automation.owner || { id: 'local', username: 'local', role: 'user' };
  const runId = `run-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const execId = `atm-${runId}`;

  // 置 RUNNING 防重复触发
  automations.markRunning(automation.id, triggeredAt);
  const record = {
    runId,
    automationId: automation.id,
    triggeredAt,
    status: 'running',
    execId,
    summary: '',
    outputPath: '',
    error: null,
  };
  automations.saveRunRecord(automation.id, record, null);

  try {
    const plan = buildPlan(automation);
    const { runPlan } = ctx.runPlanImpl
      ? { runPlan: ctx.runPlanImpl }
      : require('../routes/ai-tools/run-plan');
    const runCwd = resolveCwd(automation, owner, cwd);
    console.log(`[automation-scheduler] 执行: ${automation.name} (${automation.id}, execId=${execId}, role=${owner.role}, cwd=${runCwd})`);
    const result = await runPlan(plan, {
      cwd: runCwd,
      execId,
      role: owner.role, // ★ 身份继承：以创建者角色执行，绝不 admin
      permissions: { autoReview: false, fullAuto: false },
      requestApproval: makeApprovalBridge(automation, owner),
      executorAgentId: 'ai',
    });
    record.status = 'done';
    record.summary = summarizeResult(result);
    record.outputPath = path.join('data', 'automation-runs', automation.id, `${runId}-result.json`);
    automations.saveRunRecord(automation.id, record, result);
    const isOnce = automation.scheduleType === 'once';
    automations.finalizeRun(automation.id, {
      status: isOnce ? 'done' : automations.STATUS_ACTIVE, // once 置 DONE；recurring 回 ACTIVE 继续调度
      lastStatus: 'done',
      runId,
      _schedRetries: 0,
      nextRunAt: isOnce ? 0 : automations.computeNextRunAt(automation, nowFn()),
    });
    console.log(`[automation-scheduler] 完成: ${automation.name} status=done`);
  } catch (e) {
    const retries = (typeof automation._schedRetries === 'number' ? automation._schedRetries : 0) + 1;
    record.status = 'failed';
    record.error = (e && e.message) || String(e);
    record.summary = `失败：${record.error}`;
    automations.saveRunRecord(automation.id, record, null);
    const isOnce = automation.scheduleType === 'once';
    const exhausted = retries >= MAX_RETRIES;
    // §5.4：达上限 → once 标记 FAILED（人工可重试）；recurring 不整体停摆，重置计数按正常调度续跑
    const nextRunAt = exhausted && !isOnce
      ? automations.computeNextRunAt(automation, nowFn())
      : nowFn() + RETRY_BACKOFF_MS; // 5min backoff
    automations.finalizeRun(automation.id, {
      status: exhausted && isOnce ? 'failed' : automations.STATUS_ACTIVE,
      lastStatus: 'failed', // 本次运行失败（与生命周期状态区分）
      runId,
      _schedRetries: exhausted && !isOnce ? 0 : retries,
      nextRunAt,
    });
    console.warn(`[automation-scheduler] 失败: ${automation.name} ${record.error} (retry=${retries}/${MAX_RETRIES}${exhausted ? (isOnce ? ', once 置 FAILED' : ', 重置计数续跑') : ''})`);
  }
  return record;
}

/**
 * 立即执行一次（POST /:id/run）。
 * @param {string} id
 * @param {{cwd?:string, now?:Function, runPlanImpl?:Function}} [opts]
 * @returns {Promise<object|null>} runRecord；任务不存在返回 null
 */
async function runAutomationNow(id, opts = {}) {
  const a = automations.get(id);
  if (!a) return null;
  return executeAutomation(a, { cwd: opts.cwd || process.cwd(), now: opts.now, runPlanImpl: opts.runPlanImpl });
}

/**
 * 启动常驻调度器（60s tick）。
 * @param {{cwd?:string, intervalMs?:number, now?:Function, runPlanImpl?:Function}} [opts]
 * @returns {{stop: () => void}}
 */
function startAutomationScheduler(opts = {}) {
  if (_timer) return { stop: () => {} }; // 已启动，幂等
  const cwd = opts.cwd || process.cwd();
  const intervalMs = opts.intervalMs || POLL_INTERVAL_MS;
  const nowFn = opts.now || (() => Date.now());
  _running = true;

  const tick = async () => {
    if (!_running) return;
    if (_lockHeld) return; // 进程内重入锁：上一次 tick 未结束 → 跳过，防并发执行
    _lockHeld = true;
    try {
      const due = automations.dueAutomations(nowFn());
      for (const a of due) {
        if (!_running) break;
        await executeAutomation(a, { cwd, now: nowFn, runPlanImpl: opts.runPlanImpl });
      }
    } catch (e) {
      console.warn('[automation-scheduler] tick 异常:', e && e.message);
    } finally {
      _lockHeld = false;
    }
  };

  _timer = setInterval(tick, intervalMs);
  tick(); // 立即跑一次
  console.log('[automation-scheduler] 已启用（60s 轮询 data/automations/）');

  const stop = () => {
    _running = false;
    if (_timer) {
      clearInterval(_timer);
      _timer = null;
    }
  };

  return { stop };
}

module.exports = {
  startAutomationScheduler,
  runAutomationNow,
  executeAutomation,
  buildPlan,
  buildPrompt,
  resolveCwd,
  POLL_INTERVAL_MS,
  MAX_RETRIES,
  RETRY_BACKOFF_MS,
  APPROVAL_TIMEOUT_MS,
};
