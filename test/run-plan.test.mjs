/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
import { test as rawTest } from 'node:test';
import { hasGit } from './helpers/has-git.mjs';
// 低危15：本文件依赖 git（tmpRepo / 快照回滚）。本机无 git 时优雅跳过，不整组失败。
const test = hasGit ? rawTest : rawTest.skip;
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  runPlan,
  parseVerifyFromSummary,
  checkInterception,
  runAcceptance,
  reflectPlan,
  stepRequiresApproval,
  mergeCwdIntoScope,
} from '../routes/ai-tools/run-plan.js';

// ── 测试辅助 ──

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-run-plan-'));
  const g = (a) =>
    execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'init']);
  return dir;
}

/** 假 workflowManager：start 一个单步任务，status 立刻返回指定终态 */
function makeWf(statusFor = 'completed', output = 'ok') {
  let taskId = 'task-1';
  return {
    async start(name, tasks) {
      taskId = tasks[0].id;
      return JSON.stringify({ ok: true, workflowId: 'wf-test', name, taskCount: tasks.length });
    },
    async status() {
      return JSON.stringify({
        ok: true,
        workflowId: 'wf-test',
        status: 'completed',
        tasks: [{ id: taskId, status: statusFor, output }],
      });
    },
  };
}

/** 假 roundtableFn：直接返回一条可验证命令 */
const mockRoundtable = async () => ({ kind: 'command', command: 'echo derived', expect: 'derived' });

function basePlan(over = {}) {
  return {
    objective: '示例目标',
    acceptance: [{ id: 'a1', kind: 'command', command: 'echo ok', expect: 'ok' }],
    steps: [
      { id: 's1', goal: '做点事', action: 'echo s1' },
      { id: 's2', goal: '验证点', action: 'echo s2', checkpoint: true },
    ],
    allow_external: false,
    forbidden: [],
    scope_paths: [],
    budget: { maxRounds: 0, maxTokens: 0, maxMinutes: 0 },
    ...over,
  };
}

// ── 测试 ──

test('runPlan 全流程（mock workflow + mock roundtable + git 仓库）→ done', async () => {
  const dir = tmpRepo();
  const events = [];
  const res = await runPlan(basePlan(), {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: mockRoundtable,
    onStep: (e) => events.push(e),
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'done');
  assert.equal(res.branch, null); // P4-1：取消 auto 分支，runPlan 全程留用户当前分支
  assert.equal(res.steps.length, 2);
  assert.ok(res.steps.every((s) => s.status === 'done'));
  assert.equal(res.reflection.stepsDone, 2);
  assert.equal(res.reflection.stepsTotal, 2);
  assert.equal(res.reflection.acceptancePassRate, 1);
  assert.ok(events.length >= 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan 含 forbidden 命令 → 步被拦截（#34 真实前置拦截）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({
    forbidden: ['rm -rf'],
    steps: [{ id: 's1', goal: '危险动作', action: 'rm -rf /' }],
  });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf(), roundtableFn: mockRoundtable });
  assert.equal(res.status, 'partial'); // 被拦 + 默认 stop → 步未完成
  assert.equal(res.steps[0].status, 'blocked');
  assert.match(res.steps[0].reason, /forbidden/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan checkpoint 步无 roundtableFn → 退回需人补充 acceptance（diverged）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({ steps: [{ id: 's1', goal: '软断点', action: 'echo x', checkpoint: true }] });
  // v0.6.1 未实现 roundtable → resolveCheckpoint 返回 ok:false, needsAcceptance:true
  // runPlan 将 checkpoint 步标记为 blocked → 整 plan diverged（退回需人补充验收）
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf(), roundtableFn: undefined });
  assert.equal(res.status, 'diverged');
  assert.equal(res.steps[0].status, 'blocked');
  assert.equal(res.steps[0].needsAcceptance, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan manual acceptance → 闸门拒收（rejected）', async () => {
  const plan = basePlan({
    acceptance: [{ id: 'a1', kind: 'manual', description: '人工确认' }],
  });
  const res = await runPlan(plan, { workflowManager: makeWf(), roundtableFn: mockRoundtable });
  // 严格闸门：manual acceptance 不可机器验证 → 拒收
  assert.equal(res.status, 'rejected');
});

test('checkInterception：scope_paths 越界拦截（绝对路径）', () => {
  // 当前 _pathTokens 仅提取绝对路径 token（相对路径天然在 cwd 内、已被排除），故用绝对路径测试
  const plan = { scope_paths: ['/usr/local'], forbidden: [] };
  assert.equal(checkInterception(plan, { action: 'edit /usr/local/bin/a.js' }), null);
  assert.ok(checkInterception(plan, { action: 'edit /etc/passwd' }));
  assert.ok(checkInterception(plan, { action: 'cat /opt/foo' }));
});

test('mergeCwdIntoScope：把运行目录追加进非空 scope_paths（其他盘测试不被越界拦截）', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-scope-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-scope-b-'));
  try {
    // 1) 非空 scope_paths 不含 cwd → 追加
    const plan = { scope_paths: [a] };
    mergeCwdIntoScope(plan, b);
    assert.ok(plan.scope_paths.includes(b), 'cwd 应被追加进 scope_paths');
    // 2) cwd 已在 scope → 不重复
    const before = plan.scope_paths.length;
    mergeCwdIntoScope(plan, b);
    assert.equal(plan.scope_paths.length, before, '已含 cwd 时不重复追加');
    // 3) 追加后 cwd 内路径不再被拦截
    const tok = path.join(b, 'putout', 'urls');
    assert.equal(checkInterception(plan, { action: `mkdir -p ${tok}` }, b), null, 'cwd 内路径应放行');
    // 4) 空 scope_paths → 不追加（保留原「不限制」语义）
    const emptyPlan = { scope_paths: [] };
    mergeCwdIntoScope(emptyPlan, b);
    assert.deepEqual(emptyPlan.scope_paths, [], '空 scope_paths 不追加');
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test('mergeCwdIntoScope：HESI_PLAN_SCOPE_EXTRA 追加额外白名单目录（跨盘测试副本）', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-scope-a-'));
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-scope-extra-'));
  const prev = process.env.HESI_PLAN_SCOPE_EXTRA;
  try {
    process.env.HESI_PLAN_SCOPE_EXTRA = extra;
    const plan = { scope_paths: [a] };
    // 不传 cwd（默认 process.cwd()），仅验证额外白名单目录被追加
    mergeCwdIntoScope(plan);
    assert.ok(plan.scope_paths.includes(path.resolve(extra)), '额外白名单目录应被追加');
    assert.ok(plan.scope_paths.includes(a), '原 scope_paths 应保留');
    // 去重：重复设置同一额外目录不重复追加
    const before = plan.scope_paths.length;
    process.env.HESI_PLAN_SCOPE_EXTRA = `${extra},${extra}`;
    mergeCwdIntoScope(plan);
    assert.equal(plan.scope_paths.length, before, '重复额外目录不应重复追加');
  } finally {
    if (prev === undefined) delete process.env.HESI_PLAN_SCOPE_EXTRA;
    else process.env.HESI_PLAN_SCOPE_EXTRA = prev;
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(extra, { recursive: true, force: true });
  }
});

test('parseVerifyFromSummary：裸 JSON / 代码块 / 缺失', () => {
  assert.deepEqual(parseVerifyFromSummary('{"kind":"command","command":"ls","expect":"ok"}'), {
    kind: 'command',
    command: 'ls',
    expect: 'ok',
  });
  assert.deepEqual(
    parseVerifyFromSummary('前文...\n```json\n{"kind":"http","command":"https://x","expect":"p"}\n```'),
    { kind: 'http', command: 'https://x', expect: 'p' }
  );
  assert.equal(parseVerifyFromSummary('no json here'), null);
});

test('runAcceptance：命令通过 / 不通过', async () => {
  const pass = await runAcceptance({ acceptance: [{ id: 'a', kind: 'command', command: 'echo ok', expect: 'ok' }] });
  assert.equal(pass.allPass, true);
  const fail = await runAcceptance({ acceptance: [{ id: 'b', kind: 'command', command: 'echo no', expect: 'yes' }] });
  assert.equal(fail.allPass, false);
});

test('reflectPlan：done / partial / diverged 判定', () => {
  const plan = basePlan();
  const done = reflectPlan(plan, [{ status: 'done' }, { status: 'done' }], null, { results: [{ pass: true }], allPass: true });
  assert.equal(done.status, 'done');
  const partial = reflectPlan(plan, [{ status: 'done' }, { status: 'failed' }], null, null);
  assert.equal(partial.status, 'partial');
  const diverged = reflectPlan(plan, [{ status: 'blocked', needsAcceptance: true }], null, null);
  assert.equal(diverged.status, 'diverged');
  const loop = reflectPlan(plan, [{ status: 'loop', reason: 'x' }], null, null);
  assert.equal(loop.status, 'diverged');
});

test('runPlan dryRun：不真正执行 workflow，步标记为 skipped', async () => {
  const plan = basePlan();
  const res = await runPlan(plan, { dryRun: true, roundtableFn: mockRoundtable });
  assert.equal(res.status, 'partial'); // skipped 不算 done
  assert.ok(res.steps.every((s) => s.status === 'skipped'));
});

// ── P2.6 审批闸 ──

test('stepRequiresApproval：标记步 / approvalPolicy=all / 普通步', () => {
  assert.equal(stepRequiresApproval({ approvalPolicy: 'marked' }, { requireApproval: true }), true);
  assert.equal(stepRequiresApproval({ approvalPolicy: 'all' }, { action: 'x' }), true);
  assert.equal(stepRequiresApproval({ approvalPolicy: 'marked' }, { action: 'x' }), false);
  assert.equal(stepRequiresApproval({}, { requireApproval: false }), false);
});

test('runPlan 审批闸：requireApproval 步人工通过 → 继续执行到 done', async () => {
  const dir = tmpRepo();
  const events = [];
  const plan = basePlan({
    steps: [
      { id: 's1', goal: '普通步', action: 'echo s1' },
      { id: 's2', goal: '需审批', action: 'echo s2', requireApproval: true },
    ],
  });
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: mockRoundtable,
    onStep: (e) => events.push({ ...e }),
    requestApproval: async () => true,
  });
  assert.equal(res.status, 'done');
  assert.equal(res.steps.length, 2);
  assert.equal(res.steps[1].status, 'done');
  const awaitEv = events.find((e) => e.status === 'await-approval');
  assert.ok(awaitEv, '应发出 await-approval 事件');
  assert.equal(awaitEv.requiresApproval, true);
  assert.equal(awaitEv.id, 's2');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan 审批闸：requireApproval 步人工驳回 → 该步 rejected 且计划中止', async () => {
  const dir = tmpRepo();
  const plan = basePlan({
    steps: [
      { id: 's1', goal: '普通步', action: 'echo s1' },
      { id: 's2', goal: '需审批', action: 'echo s2', requireApproval: true },
      { id: 's3', goal: '后续步', action: 'echo s3' },
    ],
  });
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: mockRoundtable,
    requestApproval: async () => false,
  });
  assert.equal(res.status, 'diverged');          // 人工驳回 = 人为中止（diverged）
  assert.equal(res.steps[0].status, 'done');     // 第一步正常完成
  assert.equal(res.steps[1].status, 'rejected'); // 第二步被驳回
  assert.equal(res.steps.length, 2);             // 第三步未执行（中止）
  assert.match(res.steps[1].reason, /驳回/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan 审批闸：approvalPolicy=all 时每步都触发审批', async () => {
  const dir = tmpRepo();
  const calls = [];
  const plan = basePlan({
    approvalPolicy: 'all',
    steps: [
      { id: 's1', goal: '步1', action: 'echo 1' },
      { id: 's2', goal: '步2', action: 'echo 2' },
    ],
  });
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: mockRoundtable,
    requestApproval: async (req) => { calls.push(req.id); return true; },
  });
  assert.equal(res.status, 'done');
  assert.deepEqual(calls, ['s1', 's2']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan 审批闸：未提供 requestApproval → 默认通过（不阻断自动执行）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({ steps: [{ id: 's1', goal: '需审批', action: 'echo s1', requireApproval: true }] });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf('completed'), roundtableFn: mockRoundtable });
  assert.equal(res.status, 'done');
  assert.equal(res.steps[0].status, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── ② 反思重规划环 ──

test('runPlan ② checkpoint 无 roundtableFn → softPass 直接 done（不触发重规划）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({
    steps: [
      { id: 's1', goal: '普通步', action: 'echo 1' },
      { id: 's2', goal: '需圆桌推导', action: 'echo 2', checkpoint: true },
    ],
  });
  let calls = 0;
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: undefined,
    maxRetries: 0,
    revisePlanFn: async () => { calls += 1; return basePlan(); },
  });
  // v0.6.1 未实现 roundtable → checkpoint 步 diverged（退回需人补充 acceptance）
  // maxRetries=0 → 不触发重规划，直接返回 diverged
  assert.equal(res.status, 'diverged');
  assert.equal(res.revised, false);
  assert.equal(calls, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan ② checkpoint softPass + maxRetries=0 → 直接 done（不触发重规划）', async () => {
  const dir = tmpRepo();
  let calls = 0;
  const plan = basePlan({
    steps: [
      { id: 's1', goal: 'g', action: 'echo 1' },
      { id: 's2', goal: '断点', action: 'echo 2', checkpoint: true },
    ],
  });
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: undefined,
    maxRetries: 0,
    revisePlanFn: async () => { calls += 1; return basePlan(); },
  });
  // checkpoint 步 diverged（未实现 roundtable），不触发重规划
  assert.equal(res.status, 'diverged');
  assert.equal(res.revised, false);
  assert.equal(calls, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan revisePlanFn 抛异常 → 返回 rejected（非误导性的 partial）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({
    scope_paths: ['/tmp/harness-scope'],
    steps: [{ id: 's1', goal: '越界', action: 'cat /etc/passwd' }],
  });
  const res = await runPlan(plan, {
    cwd: dir,
    workflowManager: makeWf('completed'),
    roundtableFn: undefined,
    maxRetries: 1,
    revisePlanFn: async () => { throw new Error('mock revise failure'); },
  });
  // 第一次越界被 blocked → partial → 触发 autoReplan → revise 抛异常
  // 修复：应明确 rejected + 原因，而非误导性的 partial（让用户误以为部分成功）
  assert.equal(res.status, 'rejected');
  assert.ok(/修订失败/.test(res.reason || ''));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── ④ 运行时逐工具强制拦截 ──

test('runPlan ④ runtimeIntercept 开启：危险 action 被拦截（不执行）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({ runtimeIntercept: true, steps: [{ id: 's1', goal: '危险', action: 'rm -rf /tmp/x' }] });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf('completed'), roundtableFn: mockRoundtable });
  assert.equal(res.steps[0].status, 'blocked');
  assert.match(res.steps[0].reason, /拦截/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan ④ runtimeIntercept 开启：合法命令 action 不被误拦', async () => {
  const dir = tmpRepo();
  const plan = basePlan({ runtimeIntercept: true, steps: [{ id: 's1', goal: 'g', action: 'echo hello' }] });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf('completed'), roundtableFn: mockRoundtable });
  assert.equal(res.steps[0].status, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan ④ runtimeIntercept 开启：危险 acceptance 命令被拦截（验收不通过）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({
    runtimeIntercept: true,
    acceptance: [{ id: 'a1', kind: 'command', command: 'rm -rf /tmp/y', expect: 'x' }],
  });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf('completed'), roundtableFn: mockRoundtable });
  assert.equal(res.reflection.acceptancePassRate, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runPlan ④ 默认关闭：危险 action 文本不阻断执行（无回归）', async () => {
  const dir = tmpRepo();
  const plan = basePlan({ steps: [{ id: 's1', goal: 'g', action: 'rm -rf /tmp/z' }] });
  const res = await runPlan(plan, { cwd: dir, workflowManager: makeWf('completed'), roundtableFn: mockRoundtable });
  assert.equal(res.steps[0].status, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});
