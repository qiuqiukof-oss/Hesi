/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次B-1（审查v4 #1）：memory 会话 IDOR 回归——
// 单条路由必须对象级可见性（本人/无主/admin），他人 404；圆桌共享（ownerId 空）不受影响。
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

// 隔离到临时目录 BEFORE require memory 模块
process.env.HESI_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-idor-'));
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep + 'memory')) delete require.cache[k];
}
const MemoryStore = require('../lib/memory');
const sessionsRouter = require('../routes/memory/sessions');

function startServer(role) {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json());
    // 手动注入身份（真实链路有 requireAuth）
    app.use((req, res, next) => {
      req.user = { id: role === 'admin' ? 'admin-1' : 'user-' + role, role };
      next();
    });
    app.use('/api/memory/sessions', sessionsRouter);
    const server = http.createServer(app);
    server.listen(0, () => resolve(server));
  });
}

async function withServer(role, fn) {
  const server = await startServer(role);
  const base = `http://127.0.0.1:${server.address().port}/api/memory/sessions`;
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
async function del(base, p) {
  const r = await fetch(base + p, { method: 'DELETE' });
  return { status: r.status };
}

test('IDOR: 本人可读写、他人 404、admin 全量、无主共享可见', { skip: !hasExpress }, async () => {
  // 用 user-a 身份建两个会话：本人一个 + 无主（共享）一个
  let mine = '';
  await withServer('a', async (base) => {
    const created = await post(base, '/', { title: 'mine' });
    mine = created.body.id;
    assert.ok(mine, 'user-a 建会话应成功');
  });
  MemoryStore.ensure('s_shared_1', { title: '共享会话', model: 'm', provider: 'p' }); // ownerId 空 = 圆桌共享

  // user-b 视角
  await withServer('b', async (base) => {
    // 本人会话不可见（404 不泄露存在性）
    assert.strictEqual((await get(base, '/' + mine)).status, 404, 'b 读 a 的会话应 404');
    assert.strictEqual((await post(base, '/' + mine + '/messages', { messages: [{ id: 'm1', role: 'user', content: '注入' }] })).status, 404, 'b 向 a 会话注入消息应 404');
    assert.strictEqual((await post(base, '/' + mine + '/checkpoint', {})).status, 404, 'b 对 a 会话打点应 404');
    assert.strictEqual((await post(base, '/' + mine + '/rollback', {})).status, 404, 'b 对 a 会话回滚应 404');
    assert.strictEqual((await post(base, '/' + mine + '/turn-metrics', { metrics: { x: 1 } })).status, 404, 'b 写 a 会话收益应 404');
    // 无主共享会话仍可见（圆桌兼容）
    const shared = await get(base, '/s_shared_1');
    assert.strictEqual(shared.status, 200, '无主共享会话 b 应可见');
  });

  // user-a 本人视角
  await withServer('a', async (base) => {
    assert.strictEqual((await get(base, '/' + mine)).status, 200, 'a 读自己会话应 200');
    assert.strictEqual((await post(base, '/' + mine + '/checkpoint', {})).status, 200, 'a 打点应 200');
  });

  // admin 全量
  await withServer('admin', async (base) => {
    assert.strictEqual((await get(base, '/' + mine)).status, 200, 'admin 读任意会话应 200');
  });
});

test('IDOR: trash 单条操作（restore/purge）同样按归属', { skip: !hasExpress }, async () => {
  let mine = '';
  await withServer('a', async (base) => {
    const created = await post(base, '/', { title: 'to-trash' });
    mine = created.body.id;
    assert.strictEqual((await del(base, '/' + mine)).status, 200, 'a 删除自己会话');
  });
  await withServer('b', async (base) => {
    assert.strictEqual((await post(base, '/trash/' + mine + '/restore', {})).status, 404, 'b 不能恢复 a 的回收站会话');
    assert.strictEqual((await del(base, '/trash/' + mine)).status, 404, 'b 不能清除 a 的回收站会话');
  });
  await withServer('a', async (base) => {
    assert.strictEqual((await post(base, '/trash/' + mine + '/restore', {})).status, 200, 'a 恢复自己会话');
  });
});
