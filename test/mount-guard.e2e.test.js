/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 权限闸「串扰」回归 —— 真实 Express 多路由器挂载
//
// 现场：管理员账号下 AI 助手 exec_terminal 返回 "Insufficient permissions"
//（上一轮修完 401 之后浮出的第二层问题）。
//
// 根因：Express 的 `app.use('/api', gate, routerA)` 会把 gate 与 routerA 拆成两个
// 挂在同一前缀上的 layer —— gate 对**每一个** /api/* 请求都先执行，哪怕 routerA
// 根本不处理该路径。routes/index.js 有 20+ 个路由器挂在裸 '/api' 上，于是
// 「先注册的路由器的闸」拦下了发往「后注册的路由器」的请求：
//   user   → 任何 POST /api/*（含 /api/tools/exec）撞上 CLI 路由器的 config:write → 403
//   viewer → 任何 /api/*（连 GET）撞上 agent-install 的 requireRole('workspaces:write') → 403
// admin 与本机机主在 requireRole 内部直通，所以长期没暴露；AI 助手内部自调用被
// 刻意锁在 user 档，正好把它踩了出来。
//
// 修法：lib/auth/mount-guard.js 的 mountGuard —— 先用 router 自身 stack 预匹配
// method+path，命中才跑闸门链。本文件用真实 http + 真实 socket 双向验证：
//   1) 串扰已消除（该通的通）；2) 各路由器自己的闸没有被放宽（该拦的仍拦）。
// ============================================================
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'enterprise'; // 回环也强制登录 → 真正按 role 判定，不走机主直通
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-mount-guard-secret';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-mount-guard-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');

const session = require('../lib/auth/session');
const { mountGuard, routerHandles } = require('../lib/auth/mount-guard');
const { internalHeaders } = require('../lib/internal-token');
const { resetBind, recordBind } = require('../lib/exposure');

const hit = (name) => (req, res) => res.json({ ok: true, who: name, role: req.user && req.user.role });

/** 与生产同构的四个路由器（注册顺序照抄 routes/index.js 的相对次序）。 */
function buildRouters() {
  const clis = express.Router();
  clis.get('/clis', hit('clis'));
  clis.post('/clis', hit('clis'));

  const agentInstall = express.Router();
  agentInstall.post('/agents/install', hit('agent-install'));

  const tools = express.Router();
  tools.post('/tools/exec', hit('tools'));
  tools.get('/tools/read-file', hit('tools'));

  const tables = express.Router();
  tables.get('/tables', hit('tables'));
  tables.post('/tables', hit('tables'));

  return { clis, agentInstall, tools, tables };
}

/** guarded=false 时还原「修复前」的挂法，用于证明缺陷真实存在。 */
async function startApp({ guarded }) {
  const app = express();
  app.use(express.json());
  const { clis, agentInstall, tools, tables } = buildRouters();

  const mounts = [
    [session.requireRoleByMethod('config:write', 'config:read'), clis],
    [session.requireRole('workspaces:write'), agentInstall],
    [session.requireRoleByMethod('workspaces:write', 'files:read'), tools],
    [session.requireRoleByMethod('workspaces:write', 'workspaces:read'), tables],
  ];
  for (const [gate, router] of mounts) {
    if (guarded) app.use('/api', mountGuard(session.requireAuth, gate, router));
    else app.use('/api', session.requireAuth, gate, router);
  }

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = /** @type {any} */ (server.address());
  return { server, base: `http://127.0.0.1:${port}` };
}

async function tokenFor(role) {
  const accounts = require('../lib/auth/accounts');
  const u = await accounts.createUser({
    username: role + '-' + crypto.randomUUID().slice(0, 8),
    password: 'mount-guard-pass-123',
    role,
  });
  return session.createSession({ id: u.id, username: u.username, role });
}
const auth = (tok) => ({ authorization: 'Bearer ' + tok });

test('缺陷复现：未加 mountGuard 时，成员 POST /api/tools/exec 被 CLI 路由器的 config:write 拦下', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: false });
  t.after(() => server.close());

  const tok = await tokenFor('user');
  const r = await fetch(`${base}/api/tools/exec`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(tok) }, body: '{}',
  });
  assert.strictEqual(r.status, 403, '这正是维护者看到的 Insufficient permissions');
  const body = await r.json();
  assert.strictEqual(body.error, 'Insufficient permissions');
  assert.strictEqual(body.required, 'config:write', '拦它的是 CLI 路由器的闸，而非 tools 自己的');
});

test('修复后：成员 POST /api/tools/exec 打通，落到 tools 路由器', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: true });
  t.after(() => server.close());

  const tok = await tokenFor('user');
  const r = await fetch(`${base}/api/tools/exec`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(tok) }, body: '{}',
  });
  assert.strictEqual(r.status, 200);
  const body = await r.json();
  assert.strictEqual(body.who, 'tools');
  assert.strictEqual(body.role, 'user');
});

test('修复后：AI 助手内部自调用（internal-token, user 档）可执行 exec', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: true });
  t.after(() => server.close());

  const r = await fetch(`${base}/api/tools/exec`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...internalHeaders() }, body: '{}',
  });
  assert.strictEqual(r.status, 200, '内置工具链路必须全通');
  const body = await r.json();
  assert.strictEqual(body.who, 'tools');
  assert.strictEqual(body.role, 'user', '内部自调用仍锁最小权限档');
});

test('修复后：viewer 的只读 GET 不再被 agent-install 的 workspaces:write 连坐', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: true });
  t.after(() => server.close());

  const tok = await tokenFor('viewer');
  for (const [url, who] of [['/api/clis', 'clis'], ['/api/tables', 'tables'], ['/api/tools/read-file', 'tools']]) {
    const r = await fetch(`${base}${url}`, { headers: auth(tok) });
    assert.strictEqual(r.status, 200, `${url} 只读角色应看得到`);
    assert.strictEqual((await r.json()).who, who);
  }
});

test('修复后不放宽：各路由器自己的写闸仍然生效', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: true });
  t.after(() => server.close());

  const viewer = await tokenFor('viewer');
  const member = await tokenFor('user');

  // viewer 无 workspaces:write → 建表必须 403
  const r1 = await fetch(`${base}/api/tables`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(viewer) }, body: '{}',
  });
  assert.strictEqual(r1.status, 403);
  assert.strictEqual((await r1.json()).required, 'workspaces:write');

  // 成员无 config:write → 改 CLI 配置必须 403（且拦它的是 CLI 自己的闸）
  const r2 = await fetch(`${base}/api/clis`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(member) }, body: '{}',
  });
  assert.strictEqual(r2.status, 403);
  assert.strictEqual((await r2.json()).required, 'config:write');
});

test('修复后：未登录仍被 requireAuth 拦在门外（闸门顺序未被打乱）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp({ guarded: true });
  t.after(() => server.close());

  const r = await fetch(`${base}/api/tools/exec`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(r.status, 401);
});

test('routerHandles：递归下钻嵌套路由器（router.use(subRouter) 无路径组装）', () => {
  // routes/browser.js、plugin-market.js、system.js 都是这种组装方式。
  // 若不下钻而保守放行，它们的 workspaces:write 闸会退化成「拦截所有 /api/*」。
  const sub = express.Router();
  sub.post('/browser/connect', (req, res) => res.end());
  const outer = express.Router();
  outer.use(sub);

  assert.strictEqual(routerHandles(outer, { url: '/browser/connect', method: 'POST' }), true);
  assert.strictEqual(routerHandles(outer, { url: '/tools/exec', method: 'POST' }), false, '不得再吞掉别人的路径');

  // 带路径前缀的嵌套（routes/memory/index.js 的 router.use('/sessions', r)）
  const inner = express.Router();
  inner.get('/list', (req, res) => res.end());
  const outer2 = express.Router();
  outer2.use('/sessions', inner);
  assert.strictEqual(routerHandles(outer2, { url: '/sessions/list', method: 'GET' }), true);
  assert.strictEqual(routerHandles(outer2, { url: '/sessions/nope', method: 'GET' }), false);
  assert.strictEqual(routerHandles(outer2, { url: '/tools/exec', method: 'POST' }), false);
});

test('真实 browser 路由器不再吞掉别人的路径（回归 routes/browser.js 的嵌套组装）', () => {
  const { createRouter: createBrowserRouter } = require('../routes/browser');
  const br = createBrowserRouter();
  assert.strictEqual(
    routerHandles(br, { url: '/tools/exec', method: 'POST' }), false,
    'browser 的 workspaces:write 闸不得拦下 /api/tools/exec',
  );
  assert.strictEqual(
    routerHandles(br, { url: '/memory/sessions', method: 'GET' }), false,
    'browser 的闸不得拦下 /api/memory/*',
  );
});

test('routerHandles：只对本 router 真正注册的 method+path 返回 true', () => {
  const r = express.Router();
  r.post('/tools/exec', (req, res) => res.end());
  r.get('/tools/read-file', (req, res) => res.end());

  assert.strictEqual(routerHandles(r, { url: '/tools/exec', method: 'POST' }), true);
  assert.strictEqual(routerHandles(r, { url: '/tools/exec', method: 'GET' }), false, '方法不符不应命中');
  assert.strictEqual(routerHandles(r, { url: '/clis', method: 'POST' }), false, '别人的路径不应命中');
  assert.strictEqual(routerHandles(r, { url: '/tools/read-file?x=1', method: 'GET' }), true, '应忽略 query');
  assert.strictEqual(routerHandles(r, { url: '/tools/read-file', method: 'HEAD' }), true, 'HEAD 复用 GET');
});
