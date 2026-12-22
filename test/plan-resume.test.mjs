/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// 断点续跑（Phase 2「好用」）单测
//   ① plan-store 新增能力：快照落盘/读回、可恢复清单
//   ② run-plan 续跑语义：按 id 前缀跳过（而非按条数）、计划指纹不符则从头跑、
//      成功收尾清断点
//   ③ plan-resume 路由：清单 / 详情 / 丢弃 / 触发续跑（复用 executeHandler）
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../routes/ai-tools/plan-store');
const { mountResumeRoutes } = require('../routes/ai-tools/plan-resume');
const { runPlan } = require('../routes/ai-tools/run-plan');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-plan-resume-'));
before(() => { process.env.HESI_PLAN_OUTPUT_DIR = TMP; });
after(() => {
  delete process.env.HESI_PLAN_OUTPUT_DIR;
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

function makePlan(ids, extra = {}) {
  return {
    title: 'demo',
    objective: '示例目标',
    // 可验证性闸门（gatePlan）要求 plan 带 acceptance，否则整个 plan 直接 rejected
    acceptance: [{ id: 'a1', kind: 'command', command: 'echo ok', expect: 'ok' }],
    steps: ids.map((id) => ({ id, goal: `目标 ${id}`, action: `echo ${id}` })),
    allow_external: false,
    forbidden: [],
    scope_paths: [],
    budget: { maxRounds: 0, maxTokens: 0, maxMinutes: 0 },
    ...extra,
  };
}

// ── ① plan-store ──────────────────────────────────────────────

test('writePlanSnapshot / readPlanSnapshot 往返；缺失返回 null', () => {
  const plan = makePlan(['s1', 's2']);
  store.writePlanSnapshot(UUID_A, plan);
  const back = store.readPlanSnapshot(UUID_A);
  assert.equal(back.steps.length, 2);
  assert.equal(back.steps[1].id, 's2');
  assert.equal(store.readPlanSnapshot('no-such-exec'), null);
  assert.equal(store.readPlanSnapshot(null), null);
});

test('listResumable 只列有断点状态的执行，且带上进度元信息', () => {
  store.writePlanSnapshot(UUID_B, makePlan(['a', 'b', 'c']));
  store.writePlanState(UUID_B, { execId: UUID_B, completedStepIds: ['a'] });
  const items = store.listResumable(50);
  const found = items.find((it) => it.execId === UUID_B);
  assert.ok(found, 'UUID_B 应出现在可恢复清单里');
  assert.equal(found.totalSteps, 3);
  assert.deepEqual(found.completedStepIds, ['a']);
  assert.equal(found.hasSnapshot, true);
  // UUID_A 只有快照没有 state → 不该出现（它不是"跑到一半"）
  assert.ok(!items.some((it) => it.execId === UUID_A));
});

test('clearPlanState 后即从可恢复清单消失', () => {
  store.clearPlanState(UUID_B);
  assert.ok(!store.listResumable(50).some((it) => it.execId === UUID_B));
});

// ── ② run-plan 续跑语义 ────────────────────────────────────────

// 用 dryRun 跑：不真的执行命令，但走完整的步骤循环 / state 落盘 / 收尾逻辑。
async function runDry(plan, execId, extra = {}) {
  const seen = [];
  const res = await runPlan(plan, {
    execId,
    dryRun: true,
    cwd: TMP,
    onStep: (ev) => { if (ev && ev.id) seen.push(ev.id); },
    ...extra,
  });
  return { res, seen };
}

test('续跑按步骤 id 匹配「连续已完成前缀」，而非按已完成条数', async () => {
  const execId = '33333333-3333-4333-8333-333333333333';
  const plan = makePlan(['s1', 's2', 's3']);
  // 构造一个「条数对不上真实位置」的断点：完成了 s1，但另有一条陈旧 id。
  // 旧实现 resumeFrom = length = 2 会错误跳过 s2；新实现应只跳 s1。
  store.writePlanSnapshot(execId, plan);
  store.writePlanState(execId, { execId, completedStepIds: ['s1', 'ghost-step'] });

  const { seen } = await runDry(plan, execId);
  assert.ok(!seen.includes('s1'), 's1 已完成，应被跳过');
  assert.ok(seen.includes('s2'), 's2 未完成，必须执行（旧的按条数实现会漏掉它）');
  assert.ok(seen.includes('s3'));
});

test('计划指纹变化时忽略断点，从头执行', async () => {
  const execId = '44444444-4444-4444-8444-444444444444';
  const oldPlan = makePlan(['s1', 's2']);
  store.writePlanState(execId, {
    execId,
    planSig: 'stale-signature-from-a-different-plan',
    completedStepIds: ['s1'],
  });
  const { seen } = await runDry(oldPlan, execId);
  assert.ok(seen.includes('s1'), '指纹不符 → 不信任断点，s1 应重新执行');
});

test('runPlan 开跑即落快照（崩溃在收尾之前也能续）', async () => {
  const execId = '55555555-5555-4555-8555-555555555555';
  const plan = makePlan(['x1']);
  await runDry(plan, execId);
  const snap = store.readPlanSnapshot(execId);
  assert.ok(snap && Array.isArray(snap.steps), '快照应存在');
  assert.equal(snap.steps[0].id, 'x1');
});

test('dryRun 不记已完成步骤（预演不该给真实执行留下"已完成"痕迹）', async () => {
  const execId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await runDry(makePlan(['d1', 'd2']), execId);
  // attempts 日志仍可能落 state（那是重试诊断用的），但绝不能有 completedStepIds，
  // 否则一次预演就会让后续真实执行全量跳步。
  const st = store.readPlanState(execId);
  assert.ok(!st || !(st.completedStepIds || []).length, 'dryRun 不得写入 completedStepIds');
  assert.ok(!store.listResumable(100).some((it) => it.execId === execId),
    '预演不该出现在可恢复清单里');
});

test('成功收尾后清除断点状态（不残留、不污染可恢复清单）', async () => {
  const execId = '66666666-6666-4666-8666-666666666666';
  const plan = makePlan(['y1', 'y2']);
  const seen = [];
  const res = await runPlan(plan, {
    execId,
    cwd: TMP,
    onStep: (ev) => { if (ev && ev.id) seen.push(`${ev.id}:${ev.status}`); },
  });
  assert.equal(res.status, 'done', `期望 done，实际 ${res.status}（${seen.join(', ')}）`);
  assert.equal(store.readPlanState(execId), null, '成功后 state 应被清掉');
  assert.ok(!store.listResumable(100).some((it) => it.execId === execId));
});

// ── ③ plan-resume 路由 ────────────────────────────────────────

// 极简 router 桩：只记录注册的路由，然后手动调用，避免为单测拉起 express。
function fakeRouter() {
  const routes = new Map();
  const reg = (m) => (p, h) => routes.set(`${m} ${p}`, h);
  return {
    get: reg('GET'), post: reg('POST'), delete: reg('DELETE'), put: reg('PUT'),
    _call(key, req) {
      const h = routes.get(key);
      assert.ok(h, `路由未注册：${key}`);
      let out = null;
      const res = {
        statusCode: 200,
        status(c) { this.statusCode = c; return this; },
        json(b) { out = b; return this; },
      };
      const done = h(req, res);
      return Promise.resolve(done).then(() => ({ status: res.statusCode, body: out }));
    },
    _keys: () => [...routes.keys()],
  };
}

let router;
let executeCalls;
beforeEach(() => {
  router = fakeRouter();
  executeCalls = [];
  mountResumeRoutes(router, {
    executeHandler: (req, res) => { executeCalls.push(req.body); return res.json({ ok: true, replayed: true }); },
  });
});

test('挂载四条续跑路由', () => {
  const keys = router._keys();
  assert.ok(keys.includes('GET /resumable'));
  assert.ok(keys.includes('GET /:execId/resume-info'));
  assert.ok(keys.includes('DELETE /:execId/resume'));
  assert.ok(keys.includes('POST /:execId/resume'));
});

test('resume-info 返回下一步与剩余步数', async () => {
  const execId = '77777777-7777-4777-8777-777777777777';
  store.writePlanSnapshot(execId, makePlan(['p1', 'p2', 'p3']));
  store.writePlanState(execId, { execId, completedStepIds: ['p1', 'p2'] });
  const r = await router._call('GET /:execId/resume-info', { params: { execId } });
  assert.equal(r.status, 200);
  assert.equal(r.body.nextIndex, 2);
  assert.equal(r.body.nextStep.id, 'p3');
  assert.equal(r.body.remaining, 1);
  assert.equal(r.body.hasSnapshot, true);
});

test('非法 execId 与不存在的执行分别返回 400 / 404', async () => {
  const bad = await router._call('GET /:execId/resume-info', { params: { execId: '../etc/passwd' } });
  assert.equal(bad.status, 400);
  const missing = await router._call('GET /:execId/resume-info', {
    params: { execId: '88888888-8888-4888-8888-888888888888' },
  });
  assert.equal(missing.status, 404);
});

test('POST resume 从盘上取回 plan 并复用 executeHandler（同一条执行路径）', async () => {
  const execId = '99999999-9999-4999-8999-999999999999';
  store.writePlanSnapshot(execId, makePlan(['q1', 'q2']));
  store.writePlanState(execId, { execId, completedStepIds: ['q1'] });
  const r = await router._call('POST /:execId/resume', { params: { execId }, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.replayed, true, '应转交给 executeHandler，而不是另起一套装配');
  assert.equal(executeCalls.length, 1);
  assert.equal(executeCalls[0].execId, execId, 'execId 必须回传，否则执行核心读不到断点');
  assert.equal(executeCalls[0].plan.steps.length, 2);
});

test('DELETE resume 丢弃断点；再次删除返回 404', async () => {
  const execId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  store.writePlanState(execId, { execId, completedStepIds: ['z1'] });
  const ok = await router._call('DELETE /:execId/resume', { params: { execId } });
  assert.equal(ok.status, 200);
  assert.equal(store.readPlanState(execId), null);
  const again = await router._call('DELETE /:execId/resume', { params: { execId } });
  assert.equal(again.status, 404);
});
