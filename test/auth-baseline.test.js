/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 回归测试：lib/auth-baseline.js 全局 token 边缘校验。
// 覆盖 BUG-1（access-auth 漏导出 extractToken/TOKEN 导致远程全 500）、
// GAP-8（回环判据须用 isLoopbackRequest 而非 isLoopbackAddr(req.ip)，带反代保护）、
// 以及 bot webhook 回调例外。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

// access-auth 在模块加载时捕获 QCLI_ACCESS_TOKEN，故每次用例前清缓存 + 重设 env。
function freshBaseline(token, opts = {}) {
  if (token) process.env.QCLI_ACCESS_TOKEN = token;
  else delete process.env.QCLI_ACCESS_TOKEN;
  delete process.env.QCLI_TOKEN_REQUIRE_LOOPBACK;
  delete require.cache[require.resolve('../lib/access-auth')];
  delete require.cache[require.resolve('../lib/auth-baseline')];
  const { createAuthBaseline } = require('../lib/auth-baseline');
  return createAuthBaseline(opts);
}

function callBaseline(fn, reqLike) {
  let statusCode = 0;
  let body = null;
  const res = {
    status(c) { statusCode = c; return this; },
    json(o) { body = o; return this; },
  };
  let nexted = false;
  fn(reqLike, res, () => { nexted = true; });
  return { statusCode, nexted, body };
}

function remoteReq(over = {}) {
  return {
    socket: { remoteAddress: '203.0.113.9' },
    connection: { remoteAddress: '203.0.113.9' },
    ip: '203.0.113.9',
    headers: {},
    originalUrl: '/api/tts',
    url: '/api/tts',
    query: {},
    ...over,
  };
}

test('BUG-1: 设 token + 远程无 token → 401（而非 500）', () => {
  const baseline = freshBaseline('secret-token');
  const r = callBaseline(baseline, remoteReq());
  assert.strictEqual(r.nexted, false);
  assert.strictEqual(r.statusCode, 401);
});

test('BUG-1: 远程带正确 Bearer 令牌 → 放行', () => {
  const baseline = freshBaseline('secret-token');
  const r = callBaseline(baseline, remoteReq({
    headers: { authorization: 'Bearer secret-token' },
  }));
  assert.strictEqual(r.nexted, true);
  assert.strictEqual(r.statusCode, 0);
});

test('BUG-1: 远程带错误令牌 → 401', () => {
  const baseline = freshBaseline('secret-token');
  const r = callBaseline(baseline, remoteReq({
    headers: { authorization: 'Bearer wrong' },
  }));
  assert.strictEqual(r.nexted, false);
  assert.strictEqual(r.statusCode, 401);
});

test('GAP-8: 伪造 x-forwarded-for + socket=127.0.0.1 → 仍按非回环（401）', () => {
  const baseline = freshBaseline('secret-token');
  const r = callBaseline(baseline, remoteReq({
    socket: { remoteAddress: '127.0.0.1' },
    connection: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1',
    headers: { 'x-forwarded-for': '127.0.0.1' },
  }));
  assert.strictEqual(r.nexted, false, '反代转发头存在时必须按非回环处理');
  assert.strictEqual(r.statusCode, 401);
});

test('未设 token → no-op（本地模式行为不变）', () => {
  const baseline = freshBaseline(null);
  const r = callBaseline(baseline, remoteReq());
  assert.strictEqual(r.nexted, true);
  assert.strictEqual(r.statusCode, 0);
});

test('bot webhook 回调例外：远程 POST /api/bots/qq/webhook → 放行（无需令牌）', () => {
  const isBotWebhookPath = (req) => {
    const p = req.path || (req.originalUrl || '').split('?')[0];
    return /^\/bots\/[^/]+\/webhook$/.test(p) || /^\/api\/bots\/[^/]+\/webhook$/.test(p);
  };
  const baseline = freshBaseline('secret-token', { isWebhook: isBotWebhookPath });
  const r = callBaseline(baseline, remoteReq({
    method: 'POST',
    originalUrl: '/api/bots/qq/webhook',
    url: '/api/bots/qq/webhook',
  }));
  assert.strictEqual(r.nexted, true, 'webhook 回调应绕过全局 token 校验');
  assert.strictEqual(r.statusCode, 0);
});

test('非 webhook 路径在 token 模式下仍需令牌（webhook 例外不扩大面）', () => {
  const isBotWebhookPath = (req) => {
    const p = req.path || (req.originalUrl || '').split('?')[0];
    return /^\/bots\/[^/]+\/webhook$/.test(p) || /^\/api\/bots\/[^/]+\/webhook$/.test(p);
  };
  const baseline = freshBaseline('secret-token', { isWebhook: isBotWebhookPath });
  const r = callBaseline(baseline, remoteReq({ originalUrl: '/api/bots/config', url: '/api/bots/config' }));
  assert.strictEqual(r.nexted, false);
  assert.strictEqual(r.statusCode, 401);
});
