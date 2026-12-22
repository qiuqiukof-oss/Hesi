/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：单页入口可见性开关（成员页 admin 配置 hidePageEntries）。
// 覆盖：accounts.setPageEntries 字段读写 + sanitize 带出；
//       POST /api/auth/users/:id/visibility 端点（admin 可设 / 非 admin 403）；
//       /api/auth/me 返回 hidePageEntries。
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');

process.env.AUTH_MODE = 'enterprise';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-visibility-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-vis-test-' + crypto.randomUUID());

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const accounts = require('../lib/auth/accounts');
const { createRouter } = require('../routes/auth');

let srv;
let base;

before(async () => {
  // 老板 + 员工
  await accounts.createUser({ username: 'boss', password: 'boss-pass-123', role: 'admin' });
  await accounts.createUser({ username: 'staff', password: 'staff-pass-123', role: 'user' });

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createRouter());
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}/api/auth`;
});

after(() => {
  srv.close();
});

function authHeader(token) {
  return { Authorization: 'Bearer ' + token };
}

async function login(username, password) {
  const res = await fetch(base + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const j = await res.json();
  return j.token || null;
}

test('setPageEntries: 字段读写 + sanitize 带出（默认 false）', async () => {
  const staff = accounts.getUserById(accounts.listUsers().find((u) => u.username === 'staff').id);
  assert.strictEqual(staff.hidePageEntries, false, '默认显示单页入口');

  const u1 = accounts.setPageEntries(staff.id, true);
  assert.strictEqual(u1.hidePageEntries, true, '设置后 sanitize 应带出 true');
  assert.ok(!('hash' in u1) && !('salt' in u1), 'sanitize 不得泄漏凭据');

  const u2 = accounts.setPageEntries(staff.id, false);
  assert.strictEqual(u2.hidePageEntries, false, '可恢复为显示');
});

test('POST /users/:id/visibility: admin 可设置', async () => {
  const bossTok = await login('boss', 'boss-pass-123');
  assert.ok(bossTok, 'boss 登录成功');
  const staff = accounts.listUsers().find((u) => u.username === 'staff');

  const res = await fetch(base + '/users/' + staff.id + '/visibility', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader(bossTok) },
    body: JSON.stringify({ hidePageEntries: true }),
  });
  const j = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(j.user.hidePageEntries, true);

  // 回读：/users 列表带出字段
  const list = await fetch(base + '/users', { headers: authHeader(bossTok) }).then((r) => r.json());
  const st2 = list.users.find((u) => u.username === 'staff');
  assert.strictEqual(st2.hidePageEntries, true, '成员列表应带出开关状态');
});

test('POST /users/:id/visibility: 非 admin（staff 自己/他人）403', async () => {
  const staffTok = await login('staff', 'staff-pass-123');
  assert.ok(staffTok);
  const boss = accounts.listUsers().find((u) => u.username === 'boss');

  const res = await fetch(base + '/users/' + boss.id + '/visibility', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader(staffTok) },
    body: JSON.stringify({ hidePageEntries: true }),
  });
  assert.strictEqual(res.status, 403, '非 admin 不得改可见性');
});

test('POST /users/:id/visibility: 不存在用户 404', async () => {
  const bossTok = await login('boss', 'boss-pass-123');
  const res = await fetch(base + '/users/no-such-user/visibility', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader(bossTok) },
    body: JSON.stringify({ hidePageEntries: true }),
  });
  assert.strictEqual(res.status, 404);
});

test('/api/auth/me 返回 hidePageEntries（主应用页据此隐藏入口）', async () => {
  // staff 已被上例设为 hidePageEntries=true
  const staffTok = await login('staff', 'staff-pass-123');
  const me = await fetch(base + '/me', { headers: authHeader(staffTok) }).then((r) => r.json());
  assert.strictEqual(me.user.hidePageEntries, true, '/me 应带出 hidePageEntries');
  assert.strictEqual(me.user.role, 'user');

  const bossTok = await login('boss', 'boss-pass-123');
  const meBoss = await fetch(base + '/me', { headers: authHeader(bossTok) }).then((r) => r.json());
  assert.strictEqual(meBoss.user.hidePageEntries, false, '未配置默认 false');
});
