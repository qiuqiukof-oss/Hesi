/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 端到端复现并验证「HOST=0.0.0.0 + 账号删光 = 系统锁死」这条真实故障链。
//
// 复现条件与用户现场一致：.env 为 HOST=0.0.0.0 + AUTH_MODE=enterprise。
// 修复前：/api/auth/status 与 /api/auth/setup-token 都用 exposure.level（绑定地址）
// 判"是否本机"，0.0.0.0 恒为 public，机主坐在服务器前也拿不到令牌 → bootstrap 恒 403。
//
// 这里起一个只挂 auth 路由的临时 app（不碰 server.js，避免触发 ensure-agent-config
// 重写 AGENTS.md），用真实 HTTP 请求走通「本机拿令牌 → 建管理员」全链路。
'use strict';

const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'enterprise';
delete process.env.QCLI_ACCESS_TOKEN;
delete process.env.HESI_BOOTSTRAP_ADMIN_USER;
delete process.env.HESI_BOOTSTRAP_ADMIN_PASS;
process.env.SESSION_SECRET = 'test-setup-endpoint-secret';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-endpoint-test-' + crypto.randomUUID());

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const express = require('express');
const { createRouter: createAuthRouter } = require('../routes/auth');
const { resetBind, recordBind } = require('../lib/exposure');

let server; let base;

before(async () => {
  // 关键：服务绑定 0.0.0.0（= 用户现场的企业部署），exposure 判定为 public
  resetBind();
  recordBind('0.0.0.0');

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter());

  // 监听回环，这样测试客户端的来源 IP 就是 127.0.0.1 —— 模拟"机主坐在服务器前"
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { if (server) server.close(); });

async function get(p, headers) {
  const r = await fetch(base + p, { headers: headers || {} });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function post(p, body, headers) {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

test('HOST=0.0.0.0 且无账号：本机请求 /status 必须回带 setupToken', async () => {
  const r = await get('/api/auth/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.hasUsers, false, '前置条件：应无账号');
  assert.strictEqual(r.body.needsSetup, true, '无账号应进首次设置流程');
  assert.strictEqual(r.body.exposure.level, 'public', '绑定 0.0.0.0 → exposure 仍应判 public');
  assert.ok(
    r.body.setupToken && r.body.setupToken.length >= 32,
    '修复前这里是 undefined（判据用了绑定地址），机主因此永远拿不到令牌',
  );
});

test('非本机来源（经代理转发）不得拿到 setupToken', async () => {
  const r = await get('/api/auth/status', { 'x-forwarded-for': '203.0.113.9' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.needsSetup, true);
  assert.strictEqual(r.body.setupToken, undefined, '令牌绝不能下发给远程/代理来源');
  assert.strictEqual(r.body.setupTokenRequired, true, '但仍应告知前端需要令牌');
});

test('/setup-token：本机可读，代理来源 403', async () => {
  const ok = await get('/api/auth/setup-token');
  assert.strictEqual(ok.status, 200, '修复前 HOST=0.0.0.0 时这里恒 403');
  assert.ok(ok.body.setupToken);

  const denied = await get('/api/auth/setup-token', { 'x-forwarded-for': '10.1.2.3' });
  assert.strictEqual(denied.status, 403, '非本机来源必须拒绝');
});

test('bootstrap：错令牌 403 且带取件指引；对令牌可建管理员', async () => {
  const bad = await post('/api/auth/bootstrap', {
    username: 'boss', password: 'boss-pass-123', setupToken: 'wrong-token',
  });
  assert.strictEqual(bad.status, 403);
  assert.ok(bad.body.hint && bad.body.hint.includes('setup-token.txt'), '403 必须告诉用户去哪儿取令牌');
  assert.ok(bad.body.tokenFile, '应回带令牌文件绝对路径');

  const st = await get('/api/auth/status');
  const good = await post('/api/auth/bootstrap', {
    username: 'boss', password: 'boss-pass-123', setupToken: st.body.setupToken,
  });
  assert.strictEqual(good.status, 200, '本机机主应能用自动填充的令牌建成管理员');
  assert.strictEqual(good.body.user.role, 'admin');

  const after2 = await get('/api/auth/status');
  assert.strictEqual(after2.body.hasUsers, true);
  assert.strictEqual(after2.body.needsSetup, false, '建成后应退出首次设置流程');
  assert.strictEqual(after2.body.setupToken, undefined, '令牌应作废');
});
