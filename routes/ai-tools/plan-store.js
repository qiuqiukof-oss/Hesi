/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 状态持久化 IO（plan-outputs 目录）
//
// 从 run-plan.js 拆出（阶段 1，2026-08-06）：
// 步骤输出落盘 / 计划与结果快照 / 断点续跑 state / 7 天 TTL 清理。
// 纯 IO 模块，无执行逻辑；目录由 HESI_PLAN_OUTPUT_DIR 或 cwd/data/plan-outputs 决定。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');

// ── P4-4：步骤/结果输出落盘 ──
function resolvePlanOutputDir() {
  if (process.env.HESI_PLAN_OUTPUT_DIR) return path.resolve(process.env.HESI_PLAN_OUTPUT_DIR);
  return path.join(process.cwd(), 'data', 'plan-outputs');
}
function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }
function writeStepOutput(execId, stepId, output, stack) {
  if (!execId || !stepId) return;
  try {
    const d = resolvePlanOutputDir();
    ensureDir(d);
    const content = String(output || '') + (stack ? `\n\n---\nStack:\n${  stack}` : '');
    fs.writeFileSync(path.join(d, `${execId}-${stepId}.log`), content, 'utf8');
  } catch { /* 写盘失败不影响主流程 */ }
}
function writePlanSummary(execId, plan, result) {
  if (!execId) return;
  try {
    const d = resolvePlanOutputDir();
    ensureDir(d);
    fs.writeFileSync(path.join(d, `${execId}-plan.json`), JSON.stringify(plan, null, 2), 'utf8');
    fs.writeFileSync(path.join(d, `${execId}-result.json`), JSON.stringify(result, null, 2), 'utf8');
  } catch { /* ignore */ }
}

// P4-5（P0-2）：步骤级断点续跑状态
function _statePath(execId) { return path.join(resolvePlanOutputDir(), `${execId}-state.json`); }
function writePlanState(execId, state) {
  if (!execId) return;
  try {
    ensureDir(resolvePlanOutputDir());
    // 原子写：先写 .tmp 再 rename，防止崩溃留下半截文件
    const target = _statePath(execId);
    const tmp = `${target  }.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, target);
  } catch { /* ignore */ }
}
function readPlanState(execId) {
  if (!execId) return null;
  try { return JSON.parse(fs.readFileSync(_statePath(execId), 'utf8')); } catch { return null; }
}
function clearPlanState(execId) {
  if (!execId) return;
  try { fs.unlinkSync(_statePath(execId)); } catch { /* ignore */ }
}

// ── 断点续跑：读回计划快照 + 枚举可恢复的执行 ──
// resume 时不要求客户端把 plan 传回来（前端普遍不留存），直接从盘上取。
// ⚠️ writePlanSummary 只在执行**收尾**时落 plan.json —— 而真正需要续跑的场景
// （进程被杀 / 断电 / 崩溃）恰恰跑不到收尾。所以开跑时先落一次快照。
function writePlanSnapshot(execId, plan) {
  if (!execId || !plan) return;
  try {
    const d = resolvePlanOutputDir();
    ensureDir(d);
    fs.writeFileSync(path.join(d, `${execId}-plan.json`), JSON.stringify(plan, null, 2), 'utf8');
  } catch { /* 写盘失败不影响主流程 */ }
}
function readPlanSnapshot(execId) {
  if (!execId) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(resolvePlanOutputDir(), `${execId}-plan.json`), 'utf8'));
  } catch { return null; }
}

/**
 * 枚举「真正值得续跑」的执行，按最近更新倒序。
 * state 文件在整个 plan 成功收尾时会被清掉，所以剩下的都是中断/失败/没跑完的。
 * 再过滤掉 completedStepIds 为空的：一步都没完成 == 续跑和重跑等价，
 * 列出来只会给用户制造噪音（attempts 日志也会写 state，容易混进来）。
 */
function listResumable(limit = 20) {
  const out = [];
  try {
    const d = resolvePlanOutputDir();
    if (!fs.existsSync(d)) return out;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('-state.json')) continue;
      const execId = f.slice(0, -'-state.json'.length);
      const state = readPlanState(execId);
      if (!state) continue;
      const done = Array.isArray(state.completedStepIds) ? state.completedStepIds : [];
      if (!done.length) continue; // 无已完成步骤 → 续跑无收益
      const plan = readPlanSnapshot(execId);
      let mtime = 0;
      try { mtime = fs.statSync(path.join(d, f)).mtimeMs; } catch { /* ignore */ }
      out.push({
        execId,
        title: (plan && (plan.title || plan.objective)) || '',
        totalSteps: plan && Array.isArray(plan.steps) ? plan.steps.length : null,
        completedStepIds: done,
        hasSnapshot: !!plan,
        updatedAt: mtime,
      });
    }
  } catch { /* ignore */ }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, limit);
}

// P1-4：plan-outputs 自动清理（7 天 TTL，保留 plan.json + result.json 摘要）
function cleanupPlanOutputs(maxAgeMs = 7 * 24 * 3600 * 1000) {
  try {
    const d = resolvePlanOutputDir();
    if (!fs.existsSync(d)) return;
    const now = Date.now();
    let removed = 0;
    for (const f of fs.readdirSync(d)) {
      if (f.endsWith('.log') || f.endsWith('-state.json') || f.endsWith('.tmp')) {
        const fp = path.join(d, f);
        try { if (now - fs.statSync(fp).mtimeMs > maxAgeMs) { fs.unlinkSync(fp); removed++; } } catch { /* skip */ }
      }
    }
    if (removed > 0) console.log(`[plan-outputs] 清理了 ${removed} 个过期文件（TTL=${Math.round(maxAgeMs / 86400000)}天）`);
  } catch { /* ignore */ }
}
// 每 24h 检查一次
setInterval(cleanupPlanOutputs, 24 * 3600 * 1000).unref();

module.exports = {
  resolvePlanOutputDir,
  ensureDir,
  writeStepOutput,
  writePlanSummary,
  _statePath,
  writePlanState,
  readPlanState,
  clearPlanState,
  writePlanSnapshot,
  readPlanSnapshot,
  listResumable,
  cleanupPlanOutputs,
};
