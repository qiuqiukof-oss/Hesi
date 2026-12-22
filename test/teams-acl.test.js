/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次B-2（审查v4 #2）：协作空间（teams）成员/owner 校验回归——
// 非成员 403、成员管理仅 owner/admin、admin 放行。
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

// 隔离 data 目录（accounts.json 的 workspaces 存在其中）BEFORE require
process.env.HESI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-team-acl-'));
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep + 'config') || k.includes('lib' + path.sep + 'teams')) delete require.cache[k];
}
const teams = require('../lib/teams');
void teams; // 仅触发隔离后首次加载（config/teams cache 已清，见上）
// 回环+local 模式下 session.requireAuth 会把无 token 请求的身份覆盖为机主(local/admin)，
// 使 ACL 测试失真——测试注入 req.user 前先替换 requireAuth 为透传（ACL 中间件不受影响）。
const session = require('../lib/auth/session');
session.requireAuth = (req, res, next) => next();
const { createRouter } = require('../routes/teams');

function startServer(role) {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { id: role === 'admin' ? 'admin-1' : 'user-' + role, username: role, role };
      next();
    });
    app.use('/api/workspaces', createRouter());
    const server = http.createServer(app);
    server.listen(0, () => resolve(server));
  });
}

async function withServer(role, fn) {
  const server = await startServer(role);
  const base = `http://127.0.0.1:${server.address().port}/api/workspaces`;
  try { return await fn(base); } finally { server.close(); }
}

async function post(base, p, body) {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function get(base, p) {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

test('teams ACL: 非成员 403、成员 200、成员管理仅 owner/admin、admin 放行', { skip: !hasExpress }, async () => {
  // user-a 建 workspace（owner=a，members=[a]）
  let wsId = '';
  await withServer('a', async (base) => {
    const created = await post(base, '/', { name: 'acl-test-' + Date.now() });
    wsId = created.body.workspace && created.body.workspace.id;
    assert.ok(wsId, 'a 应能创建 workspace');
    // owner 可读写线程
    assert.strictEqual((await get(base, '/' + wsId + '/messages')).status, 200, 'owner 读线程 200');
    assert.strictEqual((await post(base, '/' + wsId + '/messages', { content: 'hi' })).status, 200, 'owner 发言 200');
  });

  // user-b 非成员：读/写/加人全 403
  await withServer('b', async (base) => {
    assert.strictEqual((await get(base, '/' + wsId + '/messages')).status, 403, '非成员读线程 403');
    assert.strictEqual((await post(base, '/' + wsId + '/messages', { content: 'x' })).status, 403, '非成员发言 403');
    assert.strictEqual((await post(base, '/' + wsId + '/agent', { prompt: 'x' })).status, 403, '非成员 AI 接话 403');
    assert.strictEqual((await post(base, '/' + wsId + '/members', { userId: 'user-b' })).status, 403, '非成员加人 403（仅 owner/admin）');
  });

  // owner 加 user-b 为成员 → b 可读
  await withServer('a', async (base) => {
    assert.strictEqual((await post(base, '/' + wsId + '/members', { userId: 'user-b' })).status, 200, 'owner 加成员 200');
  });
  await withServer('b', async (base) => {
    assert.strictEqual((await get(base, '/' + wsId + '/messages')).status, 200, '加入后 b 读线程 200');
  });

  // admin 任意访问（即使非成员）
  await withServer('admin', async (base) => {
    assert.strictEqual((await get(base, '/' + wsId + '/messages')).status, 200, 'admin 读任意线程 200');
  });
});
