/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// plan-store 单测：断点续跑 state 往返 / 步骤输出落盘 / TTL 清理
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../routes/ai-tools/plan-store');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-plan-store-'));
before(() => { process.env.HESI_PLAN_OUTPUT_DIR = TMP; });
after(() => {
  delete process.env.HESI_PLAN_OUTPUT_DIR;
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('resolvePlanOutputDir 优先 HESI_PLAN_OUTPUT_DIR', () => {
  assert.equal(store.resolvePlanOutputDir(), TMP);
});

test('writePlanState / readPlanState 往返（原子写）', () => {
  store.writePlanState('exec-1', { step: 2, results: [{ id: 's1', status: 'completed' }] });
  const st = store.readPlanState('exec-1');
  assert.equal(st.step, 2);
  assert.equal(st.results[0].status, 'completed');
  // 原子写不应残留 .tmp
  assert.ok(!fs.existsSync(path.join(TMP, 'exec-1-state.json.tmp')));
  // 不存在的 execId → null
  assert.equal(store.readPlanState('nope'), null);
});

test('clearPlanState 删除 state 文件', () => {
  store.writePlanState('exec-2', { step: 0 });
  assert.ok(store.readPlanState('exec-2'));
  store.clearPlanState('exec-2');
  assert.equal(store.readPlanState('exec-2'), null);
});

test('writeStepOutput / writePlanSummary 落盘', () => {
  store.writeStepOutput('exec-3', 's1', 'hello output', 'Error: boom\n  at x');
  const log = fs.readFileSync(path.join(TMP, 'exec-3-s1.log'), 'utf8');
  assert.ok(log.includes('hello output') && log.includes('Error: boom'));
  store.writePlanSummary('exec-3', { steps: [] }, { ok: true });
  assert.ok(JSON.parse(fs.readFileSync(path.join(TMP, 'exec-3-plan.json'), 'utf8')));
  assert.ok(JSON.parse(fs.readFileSync(path.join(TMP, 'exec-3-result.json'), 'utf8')).ok === true);
});

test('cleanupPlanOutputs 只清过期日志/state/tmp，保留 plan/result 摘要', () => {
  const old = path.join(TMP, 'old-state.json');
  const fresh = path.join(TMP, 'fresh-state.json');
  const summary = path.join(TMP, 'exec-x-plan.json');
  fs.writeFileSync(old, '{}');
  fs.writeFileSync(fresh, '{}');
  fs.writeFileSync(summary, '{}');
  // 把 old 的 mtime 拨回 8 天前
  const oldTime = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  fs.utimesSync(old, oldTime, oldTime);
  store.cleanupPlanOutputs();
  assert.ok(!fs.existsSync(old), '8 天前的 state 应被清理');
  assert.ok(fs.existsSync(fresh), '新 state 应保留');
  assert.ok(fs.existsSync(summary), 'plan.json 摘要应保留（TTL 豁免）');
});
