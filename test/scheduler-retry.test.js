/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase4：调度器重试护栏回归测试
//  - 成功路径：plan 原子 rename 到 done/（防重跑），result 写入 plan-outputs/
//  - 失败路径：重试计数写回 plan._schedRetries，达上限(3)移 failed/
//  - 非法 plan：直接移 failed/，不执行
// 通过 startScheduler 的 runPlanImpl 测试缝注入行为（真实执行器需要 LLM，不可用）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startScheduler } = require('../lib/scheduler');

const MAX_RETRIES = 3;

function makeTmpCwd() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-sched-'));
  return dir;
}

function writePlan(cwd, name, body) {
  const dir = path.join(cwd, 'data', 'pending-plans');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body, null, 2), 'utf8');
  return p;
}

function waitFor(cond, timeoutMs = 5000, stepMs = 20) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const t = setInterval(() => {
      try {
        if (cond()) { clearInterval(t); resolve(); return; }
      } catch { /* keep polling */ }
      if (Date.now() - start > timeoutMs) { clearInterval(t); reject(new Error('waitFor timeout')); }
    }, stepMs);
  });
}

test('Phase4: 成功 plan 移入 done/ 并写 result（防重跑）', async () => {
  const cwd = makeTmpCwd();
  writePlan(cwd, 'good.json', { steps: [{ type: 'cmd', command: 'echo hi' }] });
  let calls = 0;
  const sched = startScheduler({
    cwd,
    intervalMs: 15,
    runPlanImpl: async () => { calls++; return { status: 'completed' }; },
  });

  try {
    await waitFor(() => fs.existsSync(path.join(cwd, 'data', 'pending-plans', 'done', 'good.json')));
    // pending 目录不再有 good.json
    const pending = fs.readdirSync(path.join(cwd, 'data', 'pending-plans')).filter((f) => f.endsWith('.json'));
    assert.deepEqual(pending, [], '成功 plan 应离开 pending 队列');
    // result 已写入 plan-outputs/
    const outs = fs.readdirSync(path.join(cwd, 'data', 'plan-outputs')).filter((f) => f.endsWith('-result.json'));
    assert.ok(outs.length >= 1, '应写入 result 文件');
    assert.equal(calls, 1, '成功 plan 只执行一次');
  } finally {
    sched.stop();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('Phase4: 失败重试 3 次后移入 failed/，且不无限重试', async () => {
  const cwd = makeTmpCwd();
  writePlan(cwd, 'bad.json', { steps: [{ type: 'cmd', command: 'boom' }] });
  let calls = 0;
  const sched = startScheduler({
    cwd,
    intervalMs: 15,
    runPlanImpl: async () => { calls++; throw new Error('exec failed'); },
  });

  try {
    await waitFor(() => fs.existsSync(path.join(cwd, 'data', 'pending-plans', 'failed', 'bad.json')));
    const failedPlan = JSON.parse(fs.readFileSync(path.join(cwd, 'data', 'pending-plans', 'failed', 'bad.json'), 'utf8'));
    assert.equal(failedPlan._schedRetries, MAX_RETRIES - 1, '失败文件应累计到 MAX_RETRIES-1 次重试');
    assert.equal(calls, MAX_RETRIES, `执行器应恰好被调用 ${MAX_RETRIES} 次`);
    // pending 目录不再有 bad.json
    const pending = fs.readdirSync(path.join(cwd, 'data', 'pending-plans')).filter((f) => f.endsWith('.json'));
    assert.deepEqual(pending, [], '达上限 plan 应离开 pending 队列');
  } finally {
    sched.stop();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('Phase4: 非法 plan 直接移 failed/ 且不执行', async () => {
  const cwd = makeTmpCwd();
  writePlan(cwd, 'corrupt.json', '{ not json at all');
  let calls = 0;
  const sched = startScheduler({
    cwd,
    intervalMs: 15,
    runPlanImpl: async () => { calls++; return { status: 'ok' }; },
  });

  try {
    await waitFor(() => fs.existsSync(path.join(cwd, 'data', 'pending-plans', 'failed', 'corrupt.json')));
    assert.equal(calls, 0, '非法 plan 不应触发执行器');
  } finally {
    sched.stop();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
