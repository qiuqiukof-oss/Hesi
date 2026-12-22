/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
// @ts-check
// ============================================================
// Schedule Service — 统一调度服务接口（G2 · 接口对齐）
//
// 背景（方案 §Phase 4 #4）：此前存在双调度器，消费方分散直连——
//   - lib/scheduler.js            计划调度（data/pending-plans/，5s 轮询，FIFO）
//   - lib/automation-scheduler.js 定时任务调度（data/automations/，60s 轮询，审批桥）
//
// 本模块只做「接口对齐」，不改任何调度语义（纯转发）：
//   1. 统一入口 startScheduleService({ source, ... })，source 区分调度源；
//   2. 统一即时执行 runNow(id, opts)（委托 automation-scheduler.runAutomationNow）；
//   3. 透传两调度器全部既有导出，消费方迁移仅改 import 一行，行为零变化；
//   4. 两引擎保留；未来合并只在模块内部收敛，消费方零改动。
//
// 安全边界：执行身份（owner.user 档）、重试/退避、审批桥等语义全部由底层引擎保证。
// ============================================================

'use strict';

const { startScheduler } = require('./scheduler');
const {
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
} = require('./automation-scheduler');

const SCHEDULE_SOURCES = ['pending-plans', 'automations'];

/**
 * 统一调度服务入口。
 * @param {object} [opts]
 * @param {'pending-plans'|'automations'} [opts.source] 调度源（缺省 pending-plans）
 * @param {string} [opts.cwd] 工作目录
 * @param {number} [opts.intervalMs] 轮询间隔覆盖（测试用）
 * @param {Function} [opts.now] 时钟注入（automations 测试用）
 * @param {Function} [opts.runPlanImpl] 执行器注入（测试缝）
 * @returns {{stop: () => void}}
 */
function startScheduleService(opts = {}) {
  const source = opts.source || 'pending-plans';
  if (source === 'pending-plans') {
    return startScheduler({ cwd: opts.cwd, intervalMs: opts.intervalMs, runPlanImpl: opts.runPlanImpl });
  }
  if (source === 'automations') {
    return startAutomationScheduler({
      cwd: opts.cwd,
      intervalMs: opts.intervalMs,
      now: opts.now,
      runPlanImpl: opts.runPlanImpl,
    });
  }
  throw new Error(`[schedule-service] unknown source: ${source} (expected: ${SCHEDULE_SOURCES.join(' | ')})`);
}

/**
 * 统一即时执行一次（委托 automation-scheduler.runAutomationNow）。
 * @param {string} id
 * @param {{cwd?:string, now?:Function, runPlanImpl?:Function}} [opts]
 * @returns {Promise<object|null>} runRecord；任务不存在返回 null
 */
async function runNow(id, opts = {}) {
  return runAutomationNow(id, opts);
}

module.exports = {
  // ── 统一接口 ──
  startScheduleService,
  runNow,
  SCHEDULE_SOURCES,

  // ── 计划调度（lib/scheduler）透传 ──
  startScheduler,

  // ── 定时任务调度（lib/automation-scheduler）透传 ──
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