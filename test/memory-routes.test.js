/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// HTTP-layer tests for /api/memory. Spins up a real Express app on a random
// port and exercises the routes end-to-end. Isolated to a temp dir.
//
// NOTE: Express is a runtime dependency that may be absent in a dependency-free
// checkout. When `express` cannot be resolved we skip these tests instead of
// failing — they run automatically once `npm install` is present.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

// Isolate the subsystem to an ephemeral dir BEFORE requiring it.
process.env.HESI_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-mem-rt-'));
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep + 'memory') || k.endsWith(path.join('lib', 'memory', 'config.js'))) {
    delete require.cache[k];
  }
}
const MemoryStore = require('../lib/memory');
const { createMemoryRouter } = require('../routes/memory');

function startServer() {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json());
    // Phase1 per-user：真实挂载链有 requireAuth 提供 req.user；测试裸挂载需手动补身份，
    // 否则 per-user 归属逻辑拿不到 userId。固定给 admin 身份以覆盖全部所有权路径。
    app.use((req, res, next) => {
      req.user = { id: 'tester-admin', role: 'admin' };
      next();
    });
    app.use('/api/memory', createMemoryRouter());
    const server = http.createServer(app);
    server.listen(0, () => resolve(server));
  });
}

test('memory routes: create / list / recall / rename / delete', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api/memory`;
  try {
    // seed a session via the facade (chat route wires this in M4)
    const id = 's_rt_' + Date.now().toString(36);
    MemoryStore.ensure(id, { title: '测试记忆路由', model: 'm', provider: 'p' });
    await MemoryStore.append(id, [
      { id: 'r1', role: 'user', content: '帮我记住：用户喜欢红色主题。' },
    ]);

    // GET /sessions
    const listRes = await fetch(`${base}/sessions`);
    assert.strictEqual(listRes.status, 200);
    const listBody = await listRes.json();
    assert.ok(listBody.sessions.find((s) => s.id === id), 'session should appear in list');

    // POST /recall
    const recallRes = await fetch(`${base}/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '用户 主题' }),
    });
    assert.strictEqual(recallRes.status, 200);
    const recallBody = await recallRes.json();
    assert.ok(recallBody.block && recallBody.block.content.includes('测试记忆路由'), 'recall should surface the title');

    // PATCH /sessions/:id rename
    const renameRes = await fetch(`${base}/sessions/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '改名后的会话' }),
    });
    assert.strictEqual(renameRes.status, 200);
    const got = MemoryStore.get(id);
    assert.strictEqual(got.title, '改名后的会话');

    // DELETE /sessions/:id
    const delRes = await fetch(`${base}/sessions/${id}`, { method: 'DELETE' });
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(MemoryStore.get(id), null);

    // health
    const h = await fetch(`${base}/health`);
    assert.strictEqual((await h.json()).ok, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('memory routes: recall rejects missing query', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api/memory`;
  try {
    const res = await fetch(`${base}/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── P2 #40：Layer B 用户显式偏好的 HTTP 面 ────────────────────────────────

test('memory routes: preferences CRUD（增/查/改/删/清空）', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api/memory/preferences`;
  const json = (r) => r.json();
  const post = (url, body) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    // 初始为空
    let body = await json(await fetch(base));
    const startCount = body.items.length;
    assert.ok(Array.isArray(body.scopes) && body.scopes.includes('style'));

    // POST 新增
    const created = await post(base, { text: '回答一律用简体中文', scope: 'style' });
    assert.strictEqual(created.status, 201);
    const item = (await created.json()).item;
    assert.strictEqual(item.text, '回答一律用简体中文');

    // 重复 POST → 200 且不新增
    const dup = await post(base, { text: '回答一律用简体中文' });
    assert.strictEqual(dup.status, 200);
    assert.strictEqual((await dup.json()).created, false);
    body = await json(await fetch(base));
    assert.strictEqual(body.items.length, startCount + 1);

    // 空文本 → 400
    assert.strictEqual((await post(base, { text: '  ' })).status, 400);

    // PATCH 停用
    const patched = await fetch(`${base}/${item.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.strictEqual(patched.status, 200);
    assert.strictEqual((await patched.json()).item.enabled, false);

    // PATCH 不存在 → 404
    const missing = await fetch(`${base}/nope`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.strictEqual(missing.status, 404);

    // DELETE
    const del = await fetch(`${base}/${item.id}`, { method: 'DELETE' });
    assert.strictEqual((await del.json()).removed, 1);

    // clear
    await post(base, { text: '临时A' });
    await post(base, { text: '临时B' });
    const cleared = await post(`${base}/clear`, {});
    assert.ok((await cleared.json()).removed >= 2);
    assert.strictEqual((await json(await fetch(base))).items.length, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
