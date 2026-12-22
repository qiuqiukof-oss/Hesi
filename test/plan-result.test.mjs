/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// plan-result 单测：失败分类 / 错误行提取 / 验证解析 / 无进展早停签名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  classifyFailure,
  buildFailureContext,
  pickErrorLines,
  summarizeAttemptReason,
  parseVerifyFromSummary,
  planStepSig,
} = require('../routes/ai-tools/plan-result');

test('classifyFailure: 权限错误 → fatal', () => {
  const body = { results: [{ id: 's1', status: 'error', error: 'permission denied (EACCES)' }] };
  assert.equal(classifyFailure(body), 'fatal');
});

test('classifyFailure: 语法错误 → fatal', () => {
  const body = { results: [{ id: 's1', status: 'error', error: 'SyntaxError: Unexpected token' }] };
  assert.equal(classifyFailure(body), 'fatal');
});

test('classifyFailure: 命令不存在/超时/一般 error → retryable', () => {
  assert.equal(classifyFailure({ results: [{ status: 'error', error: 'command not found: xyz' }] }), 'retryable');
  assert.equal(classifyFailure({ results: [{ status: 'error', error: 'ETIMEDOUT' }] }), 'retryable');
  assert.equal(classifyFailure({ results: [{ status: 'failed', error: 'just failed' }] }), 'retryable');
  // blocked（拦截）视为 retryable：可被修订修复
  assert.equal(classifyFailure({ results: [{ status: 'blocked', error: 'forbidden' }] }), 'retryable');
  // 无失败步骤 → retryable（默认）
  assert.equal(classifyFailure({ results: [{ status: 'completed' }] }), 'retryable');
});

test('pickErrorLines: 过滤噪声行，命中真实错误行', () => {
  const raw = [
    'some ok line',
    'Error: Cannot find module ./x',
    '  at Object.<anonymous> ...',
    '}',
    'Node.js v22.0.0',
  ].join('\n');
  const picked = pickErrorLines(raw);
  assert.ok(picked.includes('Cannot find module'), `应命中真实错误行，实际: ${picked}`);
  assert.ok(!picked.includes('Node.js v22'), '不应包含 Node 版本尾行');
  assert.ok(!picked.includes('}'), '不应包含孤立括号');
});

test('pickErrorLines: 全噪声 → 空串', () => {
  assert.equal(pickErrorLines('}\n\nNode.js v22.0.0\n  at foo'), '');
});

test('buildFailureContext / summarizeAttemptReason: 失败步骤汇总', () => {
  const body = {
    results: [
      { id: 's1', status: 'error', goal: '建目录', output: 'mkdir: cannot create' },
      { id: 's2', status: 'completed', goal: '写文件', output: 'ok' },
    ],
  };
  const ctx = buildFailureContext(body);
  assert.ok(ctx.includes('s1') && ctx.includes('mkdir: cannot create'));
  assert.ok(!ctx.includes('s2'), '成功步骤不进失败上下文');
  const reason = summarizeAttemptReason(body);
  assert.ok(reason.includes('步骤 s1') && reason.includes('mkdir'));
});

test('parseVerifyFromSummary: 整段 JSON / json 块 / 非 JSON', () => {
  const bare = '{"kind":"command","command":"node -v","expect":"v22"}';
  assert.deepEqual(parseVerifyFromSummary(bare), { kind: 'command', command: 'node -v', expect: 'v22' });
  const fenced = '总结：验证如下\n```json\n{"kind":"regex","command":"cat x","expect":"ok"}\n```';
  const v = parseVerifyFromSummary(fenced);
  assert.equal(v.kind, 'regex');
  assert.equal(parseVerifyFromSummary('没有 JSON 的纯文本'), null);
  assert.equal(parseVerifyFromSummary(''), null);
});

test('planStepSig: 步骤结构签名稳定且含 action', () => {
  const plan = { steps: [{ goal: 'g1', action: 'echo hi', type: 'command' }, { goal: 'g2', action: '写文件', type: 'natural' }] };
  const sig = planStepSig(plan);
  assert.ok(sig.includes('echo hi'));
  assert.equal(planStepSig({ steps: [] }), '[]');
});
