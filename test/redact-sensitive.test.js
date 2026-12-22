/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase8 (P2 卫生)：redactSensitive 扩展回归测试
// 覆盖：URL 查询参数、Authorization/Bearer、CLI 标志内联值、key=value 赋值、
// URL userinfo；保留命令名/键名（排障信息不丢失）。

const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSensitive } = require('../lib/auth/session');

test('Phase8: URL 查询参数 token 脱敏（原有行为不回退）', () => {
  assert.equal(redactSensitive('/api/x?token=SECRET&a=1'), '/api/x?token=***&a=1');
  assert.equal(redactSensitive('/api/x?setup_token=SECRET'), '/api/x?setup_token=***');
});

test('Phase8: Authorization/Bearer 头值脱敏', () => {
  assert.equal(redactSensitive('-H "Authorization: Bearer sk-abc123"'), '-H "Authorization: Bearer ***"');
  assert.equal(redactSensitive('Authorization: Token tkn_xyz'), 'Authorization: Token ***');
  assert.equal(redactSensitive('authorization: basic dXNlcjpwYXNz'), 'authorization: basic ***');
  // 裸 Bearer
  assert.equal(redactSensitive('curl -H "Bearer abcdef0123456789"'), 'curl -H "Bearer ***"');
});

test('Phase8: CLI 标志内联值脱敏（保留标志名与命令名）', () => {
  const out = redactSensitive('mycli --password hunter2 --api-key=k_123 run');
  assert.ok(out.includes('mycli'), '命令名应保留');
  assert.ok(out.includes('--password ***'), '--password 值应脱敏');
  assert.ok(out.includes('--api-key=***'), '--api-key= 值应脱敏');
  assert.ok(!out.includes('hunter2') && !out.includes('k_123'), '凭据不得残留');
});

test('Phase8: key=value 赋值脱敏（保留键名）', () => {
  const out = redactSensitive('curl -d "token=SECRET&payload=ok"');
  assert.ok(out.includes('token=***'), '键名保留、值脱敏');
  assert.ok(!out.includes('SECRET'));
});

test('Phase8: URL userinfo 脱敏', () => {
  assert.equal(redactSensitive('https://user:pass@host/api'), 'https://***@host/api');
});

test('Phase8: 非字符串/空串原样返回', () => {
  assert.strictEqual(redactSensitive(''), '');
  assert.strictEqual(redactSensitive(12345), 12345);
  assert.strictEqual(redactSensitive(null), null);
});

test('Phase8: 普通命令/日志不被误伤', () => {
  const out = redactSensitive('npm run build && git log --oneline -5 | head');
  assert.ok(out.includes('npm run build && git log --oneline -5 | head'), '普通命令应原样保留');
});
