/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// plan-policy 单测：安全核心——审批闸 / 敏感写入护栏 / 拦截 / 命令形态判定 / 幂等
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../routes/ai-tools/plan-policy');
const { resolveTier } = require('../lib/permission-tier');

// P0-1 隔离：本文件断言「开放档(open)」策略行为；生产在 enterprise 下会把客户端自请求
// 的 open 封顶到 default（安全策略，不可改）。用 HESI_PERM_TIER_MAX=open 显式放行以
// 验证 open 档定义；运行后还原，避免污染同进程后续测试。
const _origTierMax = process.env.HESI_PERM_TIER_MAX;
before(() => { process.env.HESI_PERM_TIER_MAX = 'open'; });
after(() => {
  if (_origTierMax === undefined) delete process.env.HESI_PERM_TIER_MAX;
  else process.env.HESI_PERM_TIER_MAX = _origTierMax;
});

// ── 审批闸 ──
test('stepRequiresApproval: 显式标记 / approvalPolicy=all / 默认', () => {
  assert.equal(policy.stepRequiresApproval({}, { requireApproval: true }), true);
  assert.equal(policy.stepRequiresApproval({ approvalPolicy: 'all' }, {}), true);
  assert.equal(policy.stepRequiresApproval({}, {}), false);
});

// ── 敏感宿主写入护栏 ──
test('detectSensitiveHostWrite: 命中 .env / .key / 包清单', () => {
  const cwd = 'C:/proj';
  assert.ok(policy.detectSensitiveHostWrite({}, { action: 'echo x > .env' }, cwd));
  assert.ok(policy.detectSensitiveHostWrite({}, { action: 'cat key > secrets.pem' }, cwd));
  assert.ok(policy.detectSensitiveHostWrite({}, { action: 'npm init -y' }, cwd), 'npm init 必写 package.json 应命中');
  assert.ok(policy.detectSensitiveHostWrite({}, { action: 'echo ok' }, cwd) === null, '普通写入不应误报');
  assert.ok(policy.detectSensitiveHostWrite({}, { action: 'cd /tmp && touch a.txt' }, cwd) === null, '系统目录写入不误报');
});

// ── 拦截 ──
test('checkInterception: forbidden 命中 / scope 越界 / 放行', () => {
  const plan = { scope_paths: ['C:/proj'], forbidden: ['rm -rf'] };
  const hit = policy.checkInterception(plan, { action: 'rm -rf /tmp/x' }, 'C:/proj');
  assert.ok(hit && hit.reason.includes('forbidden'));
  // 重定向目标（> file）与系统路径不参与 scope 校验（设计使然）；非重定向的越界路径才拦
  const oob = policy.checkInterception({ scope_paths: ['C:/proj'], forbidden: [] }, { action: 'node C:/other/script.js' }, 'C:/proj');
  assert.ok(oob && oob.reason.includes('路径越界'), `应拦越界，实际: ${JSON.stringify(oob)}`);
  const ok = policy.checkInterception({ scope_paths: ['C:/proj'], forbidden: [] }, { action: 'echo hi' }, 'C:/proj');
  assert.equal(ok, null);
  // 重定向目标豁免：写 scope 外文件不因 > 目标误拦（拦截的是执行路径，不是输出目标）
  assert.equal(policy.checkInterception({ scope_paths: ['C:/proj'], forbidden: [] }, { action: 'echo x > C:/other/f.txt' }, 'C:/proj'), null);
});

test('mergeCwdIntoScope: 幂等去重追加 cwd', () => {
  const plan = { scope_paths: ['C:/proj'] };
  policy.mergeCwdIntoScope(plan, 'C:/proj');
  assert.equal(plan.scope_paths.length, 1, '已存在的 cwd 不应重复追加');
  assert.ok(Array.isArray(plan.scope_paths) && plan.scope_paths[0].includes('C:/proj'));
});

// ── 命令形态判定 ──
test('isPossibleCommand: 元字符 / 脚本路径 / 已知命令 / 自然语言', () => {
  assert.equal(policy.isPossibleCommand('node server.js &'), true, 'shell 元字符');
  assert.equal(policy.isPossibleCommand('/tmp/jwt-demo-verify/test.sh --run'), true, '脚本路径');
  assert.equal(policy.isPossibleCommand('npm install lodash'), true, 'KNOWN_BASE 命令');
  assert.equal(policy.isPossibleCommand('帮我整理一下这几个文件'), false, '自然语言');
  assert.equal(policy.isPossibleCommand(''), false);
});

test('shouldExecDirectly: 命令型走 Track A，自然语言走 Track B', () => {
  assert.equal(policy.shouldExecDirectly({ task: 'echo hi' }, { type: 'command' }), true);
  assert.equal(policy.shouldExecDirectly({ task: '解释一下这段代码' }, { type: 'command' }), false, '误标 command 也不盲信');
  assert.equal(policy.shouldExecDirectly({ task: 'git status' }, { type: 'natural' }), true, '内容像命令照样直执');
});

// ── 幂等 / 后台 ──
test('isNonIdempotentAction: 命中不可重入，放行可重入', () => {
  assert.equal(policy.isNonIdempotentAction('git commit -m x'), true);
  assert.equal(policy.isNonIdempotentAction('echo a >> log.txt'), true);
  assert.equal(policy.isNonIdempotentAction('npm install'), false, '安装是可重入的');
  assert.equal(policy.isNonIdempotentAction('ls -la'), false);
});

test('isBackgroundStart: 识别后台启动', () => {
  assert.equal(policy.isBackgroundStart('node server.js &> log &'), true);
  assert.equal(policy.isBackgroundStart('start chrome'), true, '行首 start');
  assert.equal(policy.isBackgroundStart('echo hi'), false);
  // 文档化现状：cmd /c start 的 start 不在行首/分隔符后，当前正则不判定为后台（保持原行为）
});

// ── 运行时策略评估 ──
test('evaluateStepSecurity: policy 拒绝被拦截', () => {
  const deny = (cmd) => !String(cmd).includes('rm');
  assert.ok(policy.evaluateStepSecurity({ action: 'rm -rf /tmp' }, deny), '应返回拦截 reason');
  assert.equal(policy.evaluateStepSecurity({ action: 'echo ok' }, deny), null, '应放行');
  assert.equal(policy.evaluateStepSecurity({}, deny), null, '空步骤放行');
});

// ── 三档权限审批决策（computeApprovalDecision 单一事实源）──
test('computeApprovalDecision: 默认档敏感写入强制审批、常规不拦', () => {
  const tier = resolveTier(null); // 默认档
  const cwd = 'C:/proj';
  const sens = policy.computeApprovalDecision({}, { action: 'echo x > .env' }, cwd, tier);
  assert.equal(sens.requiresApproval, false, '默认档常规步骤不弹审批');
  assert.equal(sens.mandatory, true, '默认档敏感写入强制审批（不可 fullAccess 跳过）');
  assert.ok(sens.sensitiveWrite, '应携带命中原因');
  const normal = policy.computeApprovalDecision({}, { action: 'echo hi' }, cwd, tier);
  assert.equal(normal.requiresApproval, false);
  assert.equal(normal.mandatory, false);
});

test('computeApprovalDecision: 开放档放行敏感写入、全跳过常规', () => {
  const tier = resolveTier({ mode: 'open' });
  const cwd = 'C:/proj';
  const sens = policy.computeApprovalDecision({}, { action: 'echo x > .env' }, cwd, tier);
  assert.equal(sens.mandatory, false, '开放档 enforceSensitiveWrite=false → 敏感写入放行');
  assert.equal(sens.requiresApproval, false, '开放档 skipNormal=true → 常规跳过');
  // 显式 requireApproval 在开放档也应被跳过（skipNormal 优先）
  const expl = policy.computeApprovalDecision({}, { action: 'echo hi', requireApproval: true }, cwd, tier);
  assert.equal(expl.requiresApproval, false, '开放档显式 requireApproval 仍被跳过');
});

test('computeApprovalDecision: 禁用区域档命禁区命令强制、常规跳过、敏感写入仍强制', () => {
  const tier = resolveTier({ mode: 'deny', denyList: { commands: ['rm -rf *'] } });
  const cwd = 'C:/proj';
  // 禁区命令命中 → 强制 + 常规都需审批
  const hit = policy.computeApprovalDecision({}, { action: 'rm -rf C:/tmp/x' }, cwd, tier);
  assert.equal(hit.requiresApproval, true, '禁区命令命中 → 常规也要求审批');
  assert.equal(hit.mandatory, true, '禁区命令命中 → 强制（不可 fullAccess 跳过）');
  assert.equal(hit.denyHit, 'rm -rf *');
  // 常规命令 → 不走审批
  const normal = policy.computeApprovalDecision({}, { action: 'echo hi' }, cwd, tier);
  assert.equal(normal.requiresApproval, false);
  assert.equal(normal.mandatory, false);
  // 敏感写入在禁用区域档仍强制（enforceSensitiveWrite=true）
  const sens = policy.computeApprovalDecision({}, { action: 'echo x > .env' }, cwd, tier);
  assert.equal(sens.mandatory, true, '禁用区域档敏感写入仍强制');
});

test('computeApprovalDecision: fullAccess 仅放宽常规、敏感写入护栏保留（默认档）', () => {
  const tier = resolveTier(null, { fullAccess: true });
  const cwd = 'C:/proj';
  const normal = policy.computeApprovalDecision({}, { action: 'echo hi', requireApproval: true }, cwd, tier);
  assert.equal(normal.requiresApproval, false, 'fullAccess → 跳过常规审批');
  const sens = policy.computeApprovalDecision({}, { action: 'echo x > .env' }, cwd, tier);
  assert.equal(sens.mandatory, true, 'fullAccess 不关闭敏感写入护栏（与 fullAccess && !info.mandatory 一致）');
});

test('computeApprovalDecision: 无 tierCfg 退化为历史保守行为（敏感写入强制）', () => {
  const cwd = 'C:/proj';
  const sens = policy.computeApprovalDecision({}, { action: 'echo x > .env' }, cwd);
  assert.equal(sens.mandatory, true, '无档位时敏感写入强制（向后兼容）');
  const normal = policy.computeApprovalDecision({}, { action: 'echo hi' }, cwd);
  assert.equal(normal.requiresApproval, false);
  assert.equal(normal.mandatory, false);
});
