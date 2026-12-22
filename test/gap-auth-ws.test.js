/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 回归测试：GAP-2（WS team-status 须登录）、GAP-4（session 令牌脱敏）、GAP-7（403 不回显身份）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { redactSensitive } = require('../lib/auth/session');
const { requireRole } = require('../lib/auth/session');
const { sanitize } = require('../lib/audit');
const { dispatchWSMessage } = require('../ws/message-dispatch');

// ── GAP-4：WS 握手 ?session=<token> 在日志/错误信息里脱敏 ──
test('GAP-4：?session=<token> 在 URL 中被脱敏', () => {
  const out = redactSensitive('GET /api/stream?session=abcSECRET123&x=1');
  assert.ok(out.includes('***'), 'session 令牌应被遮罩');
  assert.ok(!out.includes('abcSECRET123'), '明文 token 不应出现');
});

test('GAP-4：redactSensitive 对 session= 形式串脱敏', () => {
  // redactSensitive 面向 URL/日志字符串（键=值 形式），非 JSON 对象值
  const out = redactSensitive('Authorization: session=tok-xyz extra');
  assert.ok(!out.includes('tok-xyz'), 'session 值应被遮罩');
});

test('GAP-4：audit.sanitize 对 session 键脱敏', () => {
  const out = sanitize({ session: 'tok-xyz', action: 'login' });
  assert.strictEqual(out.session, '[REDACTED]');
  assert.strictEqual(out.action, 'login');
});

// ── GAP-7：403 不回显调用者 role / username ──
test('GAP-7：requireRole 403 不回显 role / username', () => {
  let statusCode = 0;
  let body = null;
  const res = { status(c) { statusCode = c; return this; }, json(o) { body = o; return this; } };
  requireRole('config:write')({ user: { role: 'user', username: 'alice' } }, res, () => {});
  assert.strictEqual(statusCode, 403);
  assert.strictEqual(body.role, undefined, '不应回显 role');
  assert.strictEqual(body.username, undefined, '不应回显 username');
  assert.strictEqual(body.required, 'config:write', '应保留所需权限供前端引导');
});

// ── GAP-2：WS de:team-status 须已登录会话，匿名不可枚举数字员工 ──
function fakeWs(opts = {}) {
  const sent = [];
  return { readyState: 1, ...opts, send: (s) => sent.push(JSON.parse(s)), _sent: sent };
}

const ctx = {
  digitalEmployeeTeam: { getTeamStatus: () => ({ ok: true, members: [{ role: 'worker', name: 'A' }] }) },
};

test('GAP-2：匿名 WS（无 _userId）枚举 team-status 被拒', () => {
  const ws = fakeWs({});
  dispatchWSMessage(ctx, ws, { type: 'de:team-status' });
  const types = ws._sent.map((m) => m.type);
  assert.ok(!types.includes('de:team-status'), '匿名连接不应拿到 team-status');
  assert.ok(types.includes('de:error'), '应返回权限错误');
});

test('GAP-2：已登录 WS（_userId + admin）可拿到 team-status', () => {
  const ws = fakeWs({ _userId: 'u1', _role: 'admin' });
  dispatchWSMessage(ctx, ws, { type: 'de:team-status' });
  const types = ws._sent.map((m) => m.type);
  assert.ok(types.includes('de:team-status'), '已登录连接应拿到 team-status');
});
