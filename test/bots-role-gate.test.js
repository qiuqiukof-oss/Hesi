/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 回归测试：routes/bots/index.js 管理端点角色闸（GAP-1 / CWE-862）。
// 写方法（POST /bots/config、POST /bots/:platform/test、GET qrcode 绑定发起）
// 须 config:write（仅 admin）；只读 GET /bots/config 仅需 config:read（全角色）。
// 用回环 req 绕过 requireToken 的缓存差异，聚焦角色闸本身。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createRouter } = require('../routes/bots');

function loopbackReq(over = {}) {
  return {
    socket: { remoteAddress: '127.0.0.1' },
    connection: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1',
    headers: {},
    method: 'GET',
    url: '/bots/config',
    baseUrl: '',
    originalUrl: '/bots/config',
    path: '/bots/config',
    query: {},
    body: {},
    user: null,
    ...over,
  };
}

function call(router, reqLike) {
  return new Promise((resolve) => {
    let statusCode = 0;
    let body = null;
    const res = {
      status(c) { statusCode = c; return this; },
      json(o) { body = o; return this; },
    };
    router.handle(reqLike, res, () => { statusCode = 404; body = { next: true }; });
    setImmediate(() => resolve({ statusCode, body }));
  });
}

const router = createRouter();

test('GAP-1：非 admin POST /bots/config → 403（防止覆写 bot secret）', async () => {
  for (const role of ['user', 'leader', 'viewer', 'guest']) {
    const r = await call(router, loopbackReq({
      method: 'POST', url: '/bots/config', originalUrl: '/bots/config', path: '/bots/config',
      body: { platform: 'qq', fields: {} }, user: { role },
    }));
    assert.strictEqual(r.statusCode, 403, `${role} 写 bot 配置应 403`);
  }
});

test('GAP-1：admin POST /bots/config 通过角色闸（抵达处理器，缺参返回 400 而非 403）', async () => {
  const r = await call(router, loopbackReq({
    method: 'POST', url: '/bots/config', originalUrl: '/bots/config', path: '/bots/config',
    body: {}, user: { role: 'admin' },
  }));
  assert.strictEqual(r.statusCode, 400, 'admin 应过闸，缺参返回 400');
});

test('GAP-1：非 admin POST /bots/:platform/test → 403（防止触发连接测试）', async () => {
  const r = await call(router, loopbackReq({
    method: 'POST', url: '/bots/qq/test', originalUrl: '/bots/qq/test', path: '/bots/qq/test',
    params: { platform: 'qq' }, user: { role: 'user' },
  }));
  assert.strictEqual(r.statusCode, 403, 'user 触发连接测试应 403');
});

test('GAP-1：guest GET /bots/config → 200（只读 config:read 全角色可访问，无回归）', async () => {
  const r = await call(router, loopbackReq({ user: { role: 'guest' } }));
  // 成功响应不显式调 res.status(200)，statusCode 为 0（默认 200）
  assert.ok(r.statusCode === 0 || r.statusCode === 200, 'guest 读配置应 200');
});
