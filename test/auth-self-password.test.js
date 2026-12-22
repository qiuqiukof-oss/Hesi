// @ts-check
// 员工自助修改密码（POST /api/auth/password）——校验旧密码、新密码强度、
// 改后旧会话全部失效（pwdChangedAt 推进）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.HESI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-cpwd-'));
process.env.AUTH_MODE = 'enterprise'; // 回环也强制登录，避免 loopbackOwner 自动 admin 干扰鉴权断言
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep) || k.includes('routes' + path.sep)) delete require.cache[k];
}
const accounts = require('../lib/auth/accounts');
const { createRouter: createAuthRouter } = require('../routes/auth');

function startServer() {
  return new Promise((resolve) => {
    const app = express();
    // 零依赖 cookie 解析（与 routes/index.js 同款）：extractToken 依赖 req.cookies
    app.use((req, res, next) => {
      const header = req.headers.cookie || '';
      req.cookies = {};
      header.split(';').forEach((pair) => {
        const idx = pair.indexOf('=');
        if (idx > 0) {
          const k = pair.slice(0, idx).trim();
          const v = decodeURIComponent(pair.slice(idx + 1).trim());
          req.cookies[k] = v;
        }
      });
      next();
    });
    app.use(express.json());
    app.use('/api/auth', createAuthRouter());
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function req(server, method, p, body, cookie) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (cookie) headers.Cookie = cookie;
    const r = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method, headers }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    r.on('error', (e) => resolve({ status: 0, body: String(e) }));
    r.setTimeout(5000, () => { r.destroy(); resolve({ status: 0, body: 'timeout' }); });
    if (data) r.write(data);
    r.end();
  });
}

test('自助改密码: 旧密码错误 403；成功后旧会话失效需重新登录', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const u = await accounts.createUser({ username: 'selfpwd', password: 'old-pass-1234', role: 'user' });
  // 登录拿旧 cookie（走 /api/auth/login 需完整 auth 路由——用 session 直签更稳）
  const session = require('../lib/auth/session');
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });
  const cookie = `hesi_session=${encodeURIComponent(tok)}`;

  // 旧密码错误 → 403
  const bad = await req(server, 'POST', '/api/auth/password', { oldPassword: 'wrong-pass', password: 'new-pass-5678' }, cookie);
  assert.strictEqual(bad.status, 403);
  assert.match(bad.body, /当前密码不正确/);

  // 新密码太短 → 400
  const short = await req(server, 'POST', '/api/auth/password', { oldPassword: 'old-pass-1234', password: 'short' }, cookie);
  assert.strictEqual(short.status, 400);

  // 成功修改
  const ok = await req(server, 'POST', '/api/auth/password', { oldPassword: 'old-pass-1234', password: 'new-pass-5678' }, cookie);
  assert.strictEqual(ok.status, 200);
  assert.match(ok.body, /needsLogin/);

  // 旧密码已失效 → 用旧密码登录失败
  assert.strictEqual(accounts.authenticate('selfpwd', 'old-pass-1234'), null, '旧密码应失效');
  const fresh = accounts.authenticate('selfpwd', 'new-pass-5678');
  assert.ok(fresh && fresh.id === u.id, '新密码应可登录');

  // 旧会话 token 失效（pwdChangedAt 推进）→ /me 401
  const me = await req(server, 'GET', '/api/auth/me', null, cookie);
  assert.strictEqual(me.status, 401, '改密后旧会话应立即失效');
});

test('自助改密码: 未登录 401；缺字段 400', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const anon = await req(server, 'POST', '/api/auth/password', { oldPassword: 'x', password: 'y' });
  assert.strictEqual(anon.status, 401);

  const u = await accounts.createUser({ username: 'selfpwd2', password: 'old-pass-1234', role: 'user' });
  const session = require('../lib/auth/session');
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });
  const cookie = `hesi_session=${encodeURIComponent(tok)}`;
  const missing = await req(server, 'POST', '/api/auth/password', { oldPassword: 'old-pass-1234' }, cookie);
  assert.strictEqual(missing.status, 400);
});
