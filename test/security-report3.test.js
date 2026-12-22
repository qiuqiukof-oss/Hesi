/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 深度审查报告 3（BYOK 密钥外发 + 多租户隔离）修复的绕过回归测试。
// 覆盖：H1（密钥外发）、L3（local-agent 设备令牌全权）、M3（context 跨用户）、
// M5（kill-process 任意 PID）、L1（/health 无鉴权暴露）、L7（uploads mime 可控）。
// M1/M2/M4 为代码审查层面的隔离改造，此处以单元/路由级断言锁定关键不变量。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const http = require('node:http');
const fs = require('fs');
const path = require('path');

// ── mock 中间件调用（仿 auth-baseline 的 callBaseline）──
function callMw(fn, reqLike) {
  let statusCode = 0;
  let nexted = false;
  let body = null;
  const res = {
    status(c) { statusCode = c; return this; },
    json(o) { body = o; return this; },
    cookie() { return this; },
  };
  fn(reqLike, res, () => { nexted = true; });
  return { statusCode, nexted, body };
}

// 直接驱动 express Router（不启 HTTP server），避免替换真实 socket 干扰响应。
function callRouter(router, method, reqLike) {
  let statusCode = 0;
  let body = null;
  const res = {
    status(c) { statusCode = c; return this; },
    json(o) { body = o; return this; },
    send() { return this; },
    set() { return this; },
    setHeader() { return this; },
  };
  const req = { method, url: '/', originalUrl: '/', ...reqLike };
  router.handle(req, res, () => {});
  return { statusCode, body };
}

function baseReq(over = {}) {
  return {
    socket: { remoteAddress: '127.0.0.1' },
    connection: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1',
    headers: {},
    query: {},
    cookies: {},
    ...over,
  };
}

function post(server, port, p, body, uid, role = 'user') {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path: p, method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-uid': uid, 'x-role': role } },
      (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { try { resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }); } catch { resolve({ status: res.statusCode, body: null }); } });
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function get(server, port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null, contentType: res.headers['content-type'] }); } catch { resolve({ status: res.statusCode, body: null, contentType: res.headers['content-type'] }); } });
    });
    req.on('error', reject);
    req.end();
  });
}

// ── H1：clientBaseUrl 自指定时，apiKey 不得回落服务端密钥 ──
test('H1: 自指定 clientBaseUrl 时 apiKey 不回落服务端密钥（防外泄）', () => {
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-SERVER-SECRET';
  delete require.cache[require.resolve('../lib/llm-provider/provider-config')];
  delete require.cache[require.resolve('../lib/llm-provider/provider-client')];
  const { resolveForChat } = require('../lib/llm-provider/provider-client');

  const r = resolveForChat('openai', undefined, 'https://attacker.example/v1', 'chat');
  assert.strictEqual(r.apiKey, '', '服务端密钥不应随客户端 baseUrl 外泄');
  assert.strictEqual(r.baseUrl, 'https://attacker.example/v1');

  // 未指定 baseUrl 时应回落服务端密钥（同源，安全）
  const r2 = resolveForChat('openai', undefined, undefined, 'chat');
  assert.strictEqual(r2.apiKey, 'sk-SERVER-SECRET');

  process.env.OPENAI_API_KEY = prev;
  delete require.cache[require.resolve('../lib/llm-provider/provider-config')];
  delete require.cache[require.resolve('../lib/llm-provider/provider-client')];
});

// ── L3：scope='device' 的令牌被 requireAuth 拒绝（不可作为通用 API 会话）──
test('L3: scope=device 令牌被 requireAuth 拒绝，无法复用于 /api', () => {
  const session = require('../lib/auth/session');
  const tok = session.createSession({ id: 'u1', username: 'u1', role: 'user' }, 1000, { scope: 'device' });
  const p = session.verifyToken(tok);
  assert.strictEqual(p.scope, 'device', '令牌应携带 scope=device');

  // 非回环 + 携带 device 令牌 → 401
  const remote = baseReq({ socket: { remoteAddress: '203.0.113.9' }, connection: { remoteAddress: '203.0.113.9' }, ip: '203.0.113.9', headers: { authorization: `Bearer ${tok}` } });
  const r = callMw(session.requireAuth, remote);
  assert.strictEqual(r.statusCode, 401, 'device 令牌不应通过 requireAuth');
});

// ── M3：context store 记录携带 ownerId，无归属记为 null ──
test('M3: context store 写入携带 ownerId，读隔离依赖此字段', () => {
  const { createContextStore } = require('../ws/context-store');
  const store = createContextStore({ cleanupInterval: 0 });
  store.set('k1', { v: 1 }, { ownerId: 'alice' });
  assert.strictEqual(store.get('k1').ownerId, 'alice');
  store.publish('src', { x: 2 }, { ownerId: 'bob' });
  const snap = store.snapshot();
  assert.ok(snap.find((e) => e.ownerId === 'bob'), 'publish 应携带 ownerId');
  store.set('k2', { v: 3 }, {});
  assert.strictEqual(store.get('k2').ownerId, null, '无归属应记为 null（非 admin 不可见）');
});

// ── M5：普通用户只能 kill 自己创建的 PTY 进程 ──
test('M5: 普通用户仅可 kill 本人 PTY PID，跨用户被拒', async () => {
  const { createProcessRouter } = require('../routes/system/process');
  const activePTYs = new Map();
  // victim 拥有 PID 888888
  activePTYs.set({ _userId: 'victim' }, new Map([['t1', { pty: { pid: 888888 }, cliId: 'x', name: 'x' }]]));
  // bob 拥有 PID 999999（高号，避免误杀真实进程）
  activePTYs.set({ _userId: 'bob' }, new Map([['t2', { pty: { pid: 999999 }, cliId: 'y', name: 'y' }]]));

  const router = createProcessRouter(activePTYs);
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: req.headers['x-uid'] || 'anon', role: req.headers['x-role'] || 'user' }; next(); });
  app.use(router);
  const server = app.listen(0);
  const port = server.address().port;
  try {
    // bob 试图 kill victim 的 PID → 必须被拒（跨用户所有权校验）
    const r1 = await post(server, port, '/system/kill-process', { pid: 888888 }, 'bob');
    assert.strictEqual(r1.body.success, false, '跨用户 kill 必须被拒');
    assert.ok(r1.body.message.includes('无权终止'), '应返回无权终止提示');

    // bob kill 自己的 PID → 不应被「无权终止」拦截（所有权校验放行；实际 kill 成败取决于 OS）
    const r2 = await post(server, port, '/system/kill-process', { pid: 999999 }, 'bob');
    assert.ok(!r2.body.message.includes('无权终止'), '本人 PTY 应越过所有权校验');

    // admin 可 kill 任意 PID（不受所有权限制）
    const r3 = await post(server, port, '/system/kill-process', { pid: 888888 }, 'admin', 'admin');
    assert.ok(!r3.body.message.includes('无权终止'), 'admin 不受所有权限制');
  } finally {
    server.close();
  }
});

// ── L1：未鉴权非回环 /health 仅返回最小存活信息 ──
test('L1: 未鉴权非回环 /health 收敛敏感字段', () => {
  const { createRouter } = require('../routes/health');
  const router = createRouter({ wss: { clients: { size: 0 } } });

  // 非回环 + 未登录 → 最小存活响应，不含 version/node/cdp 等敏感字段
  const r1 = callRouter(router, 'GET', {
    socket: { remoteAddress: '203.0.113.9' },
    connection: { remoteAddress: '203.0.113.9' },
    ip: '203.0.113.9',
    headers: {},
    user: undefined,
  });
  assert.strictEqual(r1.body.status, 'ok');
  assert.ok(!('version' in r1.body), '不应泄露 version');
  assert.ok(!('node' in r1.body), '不应泄露 node');
  assert.ok(!('cdp' in r1.body), '不应泄露 cdp.url');

  // 本机回环 + 未登录 → 完整信息（机主健康探测）
  const r2 = callRouter(router, 'GET', {
    socket: { remoteAddress: '127.0.0.1' },
    connection: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1',
    headers: {},
    user: undefined,
  });
  assert.strictEqual(r2.body.version, process.env.npm_package_version || '0.1.0');
});

// ── L7：忽略客户端可控 ?mime=，按扩展名推导 Content-Type ──
test('L7: uploads 忽略 ?mime=，按扩展名推导 Content-Type', async () => {
  const { USER_UPLOADS_DIR } = require('../lib/uploads');
  const { createRouter } = require('../routes/upload');
  const uid = `sec-test-${Date.now()}`;
  const dir = path.join(USER_UPLOADS_DIR, uid);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 't.jpg');
  fs.writeFileSync(file, Buffer.from('fake'));
  try {
    const app = express();
    app.use((req, res, next) => { req.user = { id: uid, username: 'tester', role: 'user' }; next(); });
    app.use(createRouter({ uploadLimiter: (req, res, next) => next() }));
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const r = await get(server, port, '/uploads/t.jpg?mime=text/html', {});
      assert.ok(r.contentType.includes('image/jpeg'), `Content-Type 应为 image/jpeg，实为 ${r.contentType}`);
      assert.ok(!r.contentType.includes('text/html'), '不应采用客户端伪造的 mime');
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
