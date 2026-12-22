/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 断点续跑入口（Phase 2「好用」）
//
// 背景：执行核心早就会把断点状态落盘（plan-store 的 `<execId>-state.json`），
// runOneAttempt 也会按 execId 跳过已完成步骤 —— 但**没有任何入口**能触发它：
// 前端从不回传上次的 execId，长任务中断后只能从头再跑一遍。
//
// 本模块补上那个入口，且刻意不重复 /execute 的一大套装配逻辑（审批闸、
// WS emit、权限、断连取消……），而是直接复用同一个 handler：
//   读盘拿回 plan 快照 → 把 { plan, execId } 塞进 req.body → 交给 executeHandler
// 这样续跑和首次执行走的是**同一条代码路径**，不会出现两套行为漂移。
//
// 单独成文件的原因：plan-routes.js 已 480+ 行，逼近单文件反臃肿红线。
// ============================================================
'use strict';

const { readPlanState, readPlanSnapshot, clearPlanState, listResumable } = require('./plan-store');

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * 把续跑相关路由挂到已有的 plan router 上。
 * @param {object} router Express router（已挂在 /api/plan 下）
 * @param {{ executeHandler: Function }} deps
 */
function mountResumeRoutes(router, deps) {
  const executeHandler = deps && deps.executeHandler;

  // 可恢复清单：只列「有断点状态」的执行。成功收尾的会被 clearPlanState 清掉，
  // 所以这里天然就是"中断/失败/没跑完"的那批。
  router.get('/resumable', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    res.json({ ok: true, items: listResumable(limit) });
  });

  // 断点详情：完成到第几步、还剩哪些、计划快照在不在
  router.get('/:execId/resume-info', (req, res) => {
    const { execId } = req.params;
    if (!UUID_RE.test(execId)) return res.status(400).json({ ok: false, error: 'execId 格式非法' });
    const state = readPlanState(execId);
    if (!state) return res.status(404).json({ ok: false, error: '无可恢复的执行状态' });
    const plan = readPlanSnapshot(execId);
    const done = Array.isArray(state.completedStepIds) ? state.completedStepIds : [];
    const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];
    const doneSet = new Set(done);
    // 与执行核心保持同一套语义：连续已完成前缀，遇到第一个未完成即为续跑起点
    let nextIndex = 0;
    while (nextIndex < steps.length && doneSet.has(steps[nextIndex].id)) nextIndex++;
    res.json({
      ok: true,
      execId,
      title: (plan && (plan.title || plan.objective)) || '',
      hasSnapshot: !!plan,
      totalSteps: steps.length,
      completedStepIds: done,
      nextIndex,
      nextStep: steps[nextIndex] ? { id: steps[nextIndex].id, goal: steps[nextIndex].goal } : null,
      remaining: Math.max(steps.length - nextIndex, 0),
    });
  });

  // 丢弃断点（用户决定「不续了，从头来」）
  router.delete('/:execId/resume', (req, res) => {
    const { execId } = req.params;
    if (!UUID_RE.test(execId)) return res.status(400).json({ ok: false, error: 'execId 格式非法' });
    if (!readPlanState(execId)) return res.status(404).json({ ok: false, error: '无可恢复的执行状态' });
    clearPlanState(execId);
    res.json({ ok: true });
  });

  // 真正的续跑：复用 /execute handler，保证行为完全一致
  router.post('/:execId/resume', async (req, res) => {
    const { execId } = req.params;
    if (!UUID_RE.test(execId)) return res.status(400).json({ ok: false, error: 'execId 格式非法' });
    if (typeof executeHandler !== 'function') {
      return res.status(500).json({ ok: false, error: '续跑未接线（缺少 executeHandler）' });
    }
    const state = readPlanState(execId);
    if (!state) return res.status(404).json({ ok: false, error: '无可恢复的执行状态' });
    const snapshot = readPlanSnapshot(execId);
    // body.plan 优先（调用方明确给了修订版计划）；否则用盘上的快照。
    const plan = (req.body && typeof req.body.plan === 'object' && req.body.plan) || snapshot;
    if (!plan) {
      return res.status(404).json({
        ok: false,
        error: '找不到该执行的计划快照，无法续跑；请在请求体里带上 plan',
      });
    }
    req.body = { ...(req.body || {}), plan, execId };
    return executeHandler(req, res);
  });
}

module.exports = { mountResumeRoutes };
