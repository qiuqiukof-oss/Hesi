/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 只读文件浏览器（routes/fs.js GET /api/fs/dirs）个人沙箱默认锁回归。
//
// 与「非 admin → 沙箱」模型一致：非 admin（user/viewer/guest/leader）的只读浏览器
// 默认根 = data/user-workspaces/<uid>/，且无法越界到全局工作区；admin 仍用全局白名单。
// 使用临时 HESI_DATA_DIR + 临时端口启动真实 server 验证（全程只读 GET，不污染项目）。

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const test = require('node:test');

const TMPD = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-fs-data-'));
// 2026-08-14（S0-3 测试隔离）：固定端口 4521 在并发/占用时会 bind 失败 →
// "server not ready" flaky。改为启动前动态取一个空闲端口（listen(0) 探测）。
const net = require('node:net');
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}
let PORT;
let BASE;
async function initPort() {
  PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
}

function req(method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(`${BASE}${urlPath}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        let json = null;
        try { json = buf ? JSON.parse(buf) : null; } catch { /* ignore */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await req('GET', '/api/auth/setup-token');
      if (r.status === 200 && r.json && r.json.setupToken) return;
    } catch { /* not ready */ }
    await new Promise((s) => setTimeout(s, 500));
  }
  throw new Error('server not ready');
}

let serverProc;
let admTok;
let uTok;
let uid;
test.before(async () => {
  await initPort(); // 动态端口（S0-3 测试隔离）
  serverProc = spawn(process.execPath, ['server.js'], {
    cwd: __dirname.includes('test') ? path.resolve(__dirname, '..') : process.cwd(),
    // 2026-08-14（S0-3 测试隔离）：显式清除证书 env + 指向空证书目录强制 http——
    // 环境若带证书 env / 内置证书存在，server 自动切 https，本测试用 http:// 请求 → 永远
    // "server not ready"（flaky 真因）。v0.9.5.1+ 内置证书兜底：需 HESI_CERTS_DIR 空目录。
    env: { ...process.env, AUTH_MODE: 'enterprise', HESI_DATA_DIR: TMPD, PORT: String(PORT), HESI_SSL_CERT: '', HESI_SSL_KEY: '', HESI_CERTS_DIR: TMPD },
    stdio: 'ignore',
  });
  await waitReady();
  // 仅 bootstrap 一次（server 全局只接受首次 bootstrap）
  const st = await req('GET', '/api/auth/setup-token');
  const admin = await req('POST', '/api/auth/bootstrap', {
    body: { setupToken: st.json.setupToken, username: 'boss', password: 'boss-pw-123' },
  });
  admTok = admin.json.token;
  await req('POST', '/api/auth/users', {
    token: admTok, body: { username: 'u1', password: 'u1-pw-123', role: 'user' },
  });
  const login = await req('POST', '/api/auth/login', {
    body: { username: 'u1', password: 'u1-pw-123' },
  });
  uTok = login.json.token;
  const me = await req('GET', '/api/auth/me', { token: uTok });
  uid = me.json.user.id;
});

test.after(() => {
  if (serverProc) serverProc.kill();
  try { fs.rmSync(TMPD, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('非 admin 的 /api/fs/dirs 默认锁个人沙箱，且无法越界到全局', async () => {
  // 默认（无 dir 参数）→ 个人沙箱根
  const def = await req('GET', '/api/fs/dirs', { token: uTok });
  assert.strictEqual(def.status, 200);
  assert.ok(def.json.dir.includes(`user-workspaces${path.sep}${uid}`), `期望个人沙箱根，实际 ${def.json.dir}`);
  assert.ok(def.json.dir.endsWith(uid), '默认根应以 uid 结尾');

  // 越界访问全局工作区 → 403
  const escape = await req('GET', `/api/fs/dirs?dir=${encodeURIComponent(path.resolve(__dirname, '..'))}`, { token: uTok });
  assert.strictEqual(escape.status, 403, '非 admin 不应能浏览全局工作区');
});

test('admin 的 /api/fs/dirs 仍用全局工作区白名单', async () => {
  const def = await req('GET', '/api/fs/dirs', { token: admTok });
  assert.strictEqual(def.status, 200);
  // 全局工作区 = server cwd（项目根），admin 默认根不含 user-workspaces
  assert.ok(!def.json.dir.includes('user-workspaces'), `admin 不应落个人沙箱，实际 ${def.json.dir}`);
});
