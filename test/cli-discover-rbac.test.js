/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
const assert = require('assert');
const express = require('express');
const test = require('node:test');

const rbac = require('../lib/auth/rbac');
const { requireRoleByMethod } = require('../lib/auth/session');
const { mountGuard } = require('../lib/auth/mount-guard');

// 在 require routes/clis 之前桩掉 discoverCLIsAsync，避免真实扫描 PATH 的副作用/耗时。
const cliDiscovery = require('../cli-discovery');
cliDiscovery.discoverCLIsAsync = async () => ({ registry: { clis: [] }, discovered: [] });
const { createRouter: createCLIRouter } = require('../routes/clis');
const { createRouter: createAgentInstallRouter } = require('../routes/agent-install');

// 透传式限流器（无副作用），带 .reset 以满足 handler 调用。
function passthroughLimiter() { return (req, res, next) => next(); }
passthroughLimiter.reset = () => {};

function makeCLIApp(role) {
  const app = express();
  app.use(express.json());
  app.use('/api', mountGuard(
    (req, res, next) => next(), // stub requireToken
    (req, res, next) => { req.user = { id: 'u', username: 'qqq', role }; next(); }, // stub requireAuth
    requireRoleByMethod('config:write', 'config:read'),
    createCLIRouter({ discoverLimiter: passthroughLimiter }),
  ));
  return app;
}

function makeAgentInstallApp(role) {
  const app = express();
  app.use(express.json());
  app.use('/api', mountGuard(
    (req, res, next) => next(),
    (req, res, next) => { req.user = { id: 'u', username: 'qqq', role }; next(); },
    requireRoleByMethod('config:write', 'config:read'), // 新守卫：GET→config:read
    createAgentInstallRouter({ broadcastFn: () => {} }),
  ));
  return app;
}

// 启动临时 server 跑集成断言：先等 'listening' 再取 port，fetch 带 AbortController 超时，
// finally 用 closeAllConnections + await close 解决 Node fetch keep-alive 导致挂起的问题。
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => resolve(server));
    server.on('error', reject);
  });
}

async function withServer(app, fn) {
  const server = await listen(app);
  const port = server.address().port;
  try {
    return await fn('http://127.0.0.1:' + port);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function getJSON(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 5000);
  try {
    const resp = await fetch(url, { method: 'GET', signal: ac.signal });
    return resp;
  } finally {
    clearTimeout(t);
  }
}

test('rbac: user 有 config:read 无 config:write（方案3 基线）', () => {
  assert.strictEqual(rbac.can('user', 'config:read'), true);
  assert.strictEqual(rbac.can('user', 'config:write'), false);
  assert.strictEqual(rbac.can('admin', 'config:write'), true);
});

test('requireRoleByMethod: GET 走 config:read、POST 走 config:write', () => {
  const gate = requireRoleByMethod('config:write', 'config:read');
  const run = (role, method) => {
    let passed = false, status = null;
    const req = { user: role ? { role } : null, method, ip: '1.2.3.4', connection: { remoteAddress: '1.2.3.4' } };
    const res = { status(s) { status = s; return this; }, json() { return this; } };
    gate(req, res, () => { passed = true; });
    return { passed, status };
  };
  assert.strictEqual(run('user', 'GET').passed, true, 'user GET 应放行(config:read)');
  assert.strictEqual(run('user', 'POST').passed, false, 'user POST 应 403(需 config:write)');
  assert.strictEqual(run('admin', 'POST').passed, true, 'admin POST 应放行');
});

test('CLI 路由 /discover 注册为 GET（命中读闸 config:read，员工可见）', () => {
  // 直接断言路由方法表：discover 必须是 GET 才能被 requireRoleByMethod 判为读操作
  // （config:read），员工/viewer 方能拉到 CLI 列表。若退回 POST 则会被判写操作强制
  // config:write → 员工 403、CLI 面板空白。此断言不执行 handler（避免真实 discover 扫描 PATH 的副作用）。
  const router = createCLIRouter({ discoverLimiter: passthroughLimiter });
  const layer = router.stack.find((l) => l.route && l.route.path === '/discover');
  assert.ok(layer, '/discover 路由应存在');
  assert.strictEqual(layer.route.methods.get, true, '/discover 必须是 GET（读闸 config:read）');
  assert.notStrictEqual(layer.route.methods.post, true, '/discover 不应是 POST');
});

test('员工 POST /api/clis（新增）仍 403（写操作保护不降级）', async () => {
  await withServer(makeCLIApp('user'), async (base) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5000);
    const resp = await fetch(base + '/api/clis', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }), signal: ac.signal,
    });
    clearTimeout(t);
    assert.strictEqual(resp.status, 403, '员工 POST /clis 应 403');
  });
});

test('员工 GET /api/agents/install/registry 不再 403（查看可装清单=只读）', async () => {
  await withServer(makeAgentInstallApp('user'), async (base) => {
    const resp = await getJSON(base + '/api/agents/install/registry');
    assert.notStrictEqual(resp.status, 403, '员工查看安装注册表不应 403；实际=' + resp.status);
  });
});

test('员工 POST /api/agents/install/:id（安装）仍 403（服务器端 npm install 仅 admin）', async () => {
  await withServer(makeAgentInstallApp('user'), async (base) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5000);
    const resp = await fetch(base + '/api/agents/install/opencode', { method: 'POST', signal: ac.signal });
    clearTimeout(t);
    assert.strictEqual(resp.status, 403, '员工安装 Agent 应 403');
  });
});
