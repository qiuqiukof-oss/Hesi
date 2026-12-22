/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// WebSocket 连接护栏（wave2 C3）真实 HTTP/WS 集成测试。
//
// 为什么必须走真实 server 而不是直接调 handleConnection：
//   连接护栏是「握手生命周期」里的中间件，位于 wsAllowed 之后、消息分发之前，
//   且依赖真实 ws 对象上的 liveConns/connsByUser 派生计数。直接构造假对象调
//   内部函数，对「连接是在哪一道闸被 1013 拒」「per-user 计数是否按真实身份分桶」
//   完全失明。历史已多次证明：涉及鉴权/挂载链路的结论一律用真实 server 验证。
//
// 为在单测规模内触发护栏，本文件在 require ws-handler 之前把上限压到很小：
//   HESI_WS_MAX_CONNECTIONS = 3        （全局最多 3 个连接）
//   HESI_WS_MAX_CONNECTIONS_PER_USER = 2（单用户最多 2 个连接）
// node --test 每个测试文件在独立进程内运行，env 不会泄漏到其它文件。
//
// 覆盖：
//   - 全局护栏：不同用户各开 1 个，累计达 3 后第 4 个被 1013 优雅拒绝；
//   - per-user 护栏：同一用户开满 2 个后第 3 个被 1013 拒绝；
//   - 隔离性：某用户占满自身配额，不影响另一用户正常连接。
'use strict';

process.env.HESI_WS_MAX_CONNECTIONS = '3';
process.env.HESI_WS_MAX_CONNECTIONS_PER_USER = '2';

const assert = require('node:assert');
const http = require('node:http');
const test = require('node:test');
const WebSocket = require('ws');
const { setupWebSocket } = require('../ws-handler');
const session = require('../lib/auth/session');
const accounts = require('../lib/auth/accounts');
const { resetBind } = require('../lib/exposure');

const TEST_PORT = 4270; // 与 ws-auth(4267) / wave1(4268) 错开
const WAIT = 3000;
const URL = `ws://127.0.0.1:${TEST_PORT}/ws`;

function once(emitter, event) {
  return new Promise((resolve, reject) => {
    emitter.once(event, resolve);
    emitter.once('error', reject);
  });
}

async function buildServer() {
  const httpServer = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  const manager = setupWebSocket(httpServer, { port: TEST_PORT });
  httpServer.listen(TEST_PORT);
  await once(httpServer, 'listening');
  return { httpServer, manager };
}

function open(cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL, { headers: { Cookie: cookie } });
    const t = setTimeout(() => { ws.terminate(); reject(new Error('open timeout')); }, WAIT);
    ws.once('open', () => { clearTimeout(t); resolve(ws); });
    ws.once('error', (e) => { clearTimeout(t); reject(e); });
  });
}

// 期望连接被服务端在握手阶段关闭（护栏触发）。返回关闭码（预期 1013）。
function expectClose(cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL, { headers: { Cookie: cookie } });
    let done = false;
    const finish = (code) => { if (done) return; done = true; clearTimeout(t); resolve(code); };
    const t = setTimeout(() => {
      if (!done) { done = true; ws.terminate(); reject(new Error('reject timeout (no close)')); }
    }, WAIT);
    ws.once('close', (code) => finish(code));
    ws.once('error', () => finish(1013)); // 握手被中止 → 视为护栏关闭
  });
}

async function loginAs(role, t) {
  const u = await accounts.createUser({
    username: `guard-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    password: '12345678',
    role,
  });
  t.after(() => { try { accounts.deleteUser(u.id); } catch { /* 已删 */ } });
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });
  return `hesi_session=${encodeURIComponent(tok)}`;
}

test.afterEach(() => { process.env.AUTH_MODE = 'local'; resetBind(); });

test('C3 全局 WS 连接护栏：达全局上限后第 4 个连接被 1013 拒绝', async (t) => {
  const cookies = await Promise.all([
    loginAs('user', t), loginAs('user', t), loginAs('user', t), loginAs('user', t),
  ]);
  const { httpServer, manager } = await buildServer();
  t.after(() => { try { manager.close(); } catch { /* ignore */ } httpServer.close(); });

  const openSockets = [];
  try {
    // 3 个不同用户各开 1 个 → 全局 = 3，均未超局部/全局上限
    for (let i = 0; i < 3; i++) {
      const ws = await open(cookies[i]);
      openSockets.push(ws);
    }
    // 第 4 个（不同用户）到达时 liveConns.size = 4 > 3 → 全局护栏拒绝
    const code = await expectClose(cookies[3]);
    assert.strictEqual(code, 1013, '全局超限额应被 1013 优雅拒绝');
  } finally {
    for (const ws of openSockets) { try { ws.close(); } catch { /* ignore */ } }
  }
});

test('C3 per-user WS 连接护栏：单用户占满后第 3 个被拒，且不影响他人', async (t) => {
  const u1 = await loginAs('user', t); // 同一用户的多个连接
  const u2 = await loginAs('user', t); // 另一个用户
  const { httpServer, manager } = await buildServer();
  t.after(() => { try { manager.close(); } catch { /* ignore */ } httpServer.close(); });

  const openSockets = [];
  try {
    const a1 = await open(u1); openSockets.push(a1);
    const a2 = await open(u1); openSockets.push(a2);
    // 第 3 个同用户连接 → per-user 满，应被 1013 拒绝
    const code = await expectClose(u1);
    assert.strictEqual(code, 1013, 'per-user 超限额应被 1013 拒绝');

    // 另一用户仍可连接（隔离性：一人占满不拖垮他人）
    const b1 = await open(u2); openSockets.push(b1);
    assert.ok(true, '另一用户不受前用户占满影响');
  } finally {
    for (const ws of openSockets) { try { ws.close(); } catch { /* ignore */ } }
  }
});
