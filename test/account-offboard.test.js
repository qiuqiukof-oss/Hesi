/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 离职硬回收（v0.9.3）：删除账号 / 重设密码 / 改密吊销旧会话 / 最后一个管理员保护。
// 回应审计缺口「停用只是软标记，唯一硬回收手段是删 .session-secret 把全员踢下线」。
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// 与 session.test.js 同样的隔离手法：在 require 任何模块之前固定环境，
// 避免读到仓库 .env 且不污染真实 data/accounts.json。
process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-offboard-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-offboard-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');

const accounts = require('../lib/auth/accounts');
const session = require('../lib/auth/session');
const { resetBind, recordBind } = require('../lib/exposure');

function fakeReq(over) {
  return Object.assign({ headers: {}, cookies: {}, query: {} }, over || {});
}
function fakeRes() {
  const res = { _status: 0, _json: null };
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}

test('deleteUser: 硬回收后账号彻底消失，且原会话即刻失效', async () => {
  resetBind(); recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'gone', password: 'test-pass-123', role: 'user' });
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });

  // 删除前会话有效
  let req = fakeReq({ headers: { authorization: 'Bearer ' + tok } });
  let res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '删除前应放行');

  const ok = await accounts.deleteUser(u.id);
  assert.strictEqual(ok, true);
  assert.strictEqual(accounts.getUserById(u.id), null, '账号应已不存在');
  assert.strictEqual(accounts.listUsers().some((x) => x.username === 'gone'), false);

  // 删除后同一 token 立即 401（requireAuth 反查账号库）
  req = fakeReq({ headers: { authorization: 'Bearer ' + tok } });
  res = fakeRes(); nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false, '删除后会话必须失效');
  assert.strictEqual(res._status, 401);
});

test('deleteUser: 删除不存在的 id → false（不抛异常）', async () => {
  assert.strictEqual(await accounts.deleteUser('no-such-id'), false);
});

test('setPassword: 服务端强度校验（<8 位拒绝）', async () => {
  const u = await accounts.createUser({ username: 'weak', password: 'test-pass-123', role: 'user' });
  await assert.rejects(() => accounts.setPassword(u.id, '123'), /至少 8 位/);
  await assert.rejects(() => accounts.setPassword(u.id, ''), /至少 8 位/);
  // 旧密码仍然可用（未被改坏）
  assert.ok(accounts.authenticate('weak', 'test-pass-123'));
});

test('setPassword: 改密后新密码生效、旧密码失效', async () => {
  const u = await accounts.createUser({ username: 'rotate', password: 'old-pass-1234', role: 'user' });
  await accounts.setPassword(u.id, 'new-pass-5678');
  assert.strictEqual(accounts.authenticate('rotate', 'old-pass-1234'), null, '旧密码应失效');
  assert.ok(accounts.authenticate('rotate', 'new-pass-5678'), '新密码应可用');
});

test('setPassword: 写入 pwdChangedAt → 改密前签发的会话被吊销', async () => {
  resetBind(); recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'stolen', password: 'old-pass-1234', role: 'user' });
  const oldTok = session.createSession({ id: u.id, username: u.username, role: u.role });

  // 令牌 iat 用毫秒时间戳；同毫秒内改密会导致 iat === pwdChangedAt 而判定不出来，
  // 这里等 2ms 保证时间严格递增（真实场景不存在此竞态）。
  await new Promise((r) => setTimeout(r, 2));
  await accounts.setPassword(u.id, 'new-pass-5678');

  const req = fakeReq({ headers: { authorization: 'Bearer ' + oldTok } });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false, '改密前的旧令牌必须失效');
  assert.strictEqual(res._status, 401);
  assert.strictEqual(res._json.needsLogin, true);

  // 改密后重新登录签发的令牌可用
  const fresh = session.createSession(accounts.authenticate('stolen', 'new-pass-5678'));
  const req2 = fakeReq({ headers: { authorization: 'Bearer ' + fresh } });
  const res2 = fakeRes(); let n2 = false;
  session.requireAuth(req2, res2, () => { n2 = true; });
  assert.strictEqual(n2, true, '改密后新签发的会话应可用');
});

test('countActiveAdmins: 只统计 active 的 admin', async () => {
  const base = accounts.countActiveAdmins();
  const a1 = await accounts.createUser({ username: 'admin-a', password: 'test-pass-123', role: 'admin' });
  await accounts.createUser({ username: 'admin-b', password: 'test-pass-123', role: 'admin' });
  assert.strictEqual(accounts.countActiveAdmins(), base + 2);

  accounts.setActive(a1.id, false);
  assert.strictEqual(accounts.countActiveAdmins(), base + 1, '停用的 admin 不计入');

  await accounts.createUser({ username: 'plain-user', password: 'test-pass-123', role: 'user' });
  assert.strictEqual(accounts.countActiveAdmins(), base + 1, '非 admin 不计入');
});

test('exports: setup token 相关函数已导出（曾漏导致 /api/auth/status 崩溃）', () => {
  assert.strictEqual(typeof accounts.getSetupToken, 'function');
  assert.strictEqual(typeof accounts.consumeSetupToken, 'function');
  assert.strictEqual(typeof accounts.deleteUser, 'function');
  assert.strictEqual(typeof accounts.setPassword, 'function');
  assert.strictEqual(typeof accounts.countActiveAdmins, 'function');
});

test('updateRole: 唯一活跃 admin 不能被降级（防锁死护栏）', async () => {
  // 先清掉本文件前序测试遗留的活跃 admin，确保环境确定性
  for (const u of accounts.listUsers()) {
    if (u.role === 'admin' && u.active !== false) {
      await accounts.deleteUser(u.id);
    }
  }
  const solo = await accounts.createUser({ username: 'solo-admin-last', password: 'test-pass-123', role: 'admin' });
  assert.strictEqual(accounts.countActiveAdmins(), 1, '前置：solo 是唯一活跃 admin');

  // 唯一 admin → 降级被拒（store 层抛错）
  assert.throws(() => accounts.updateRole(solo.id, 'user'), /管理员/, '唯一 admin 不可降级为 user');
  assert.throws(() => accounts.updateRole(solo.id, 'viewer'), /管理员/, '唯一 admin 不可降级为 viewer');
  assert.strictEqual(accounts.getUserById(solo.id).role, 'admin', '角色未被改动');

  // 出现第二个 admin 后，降级第一个即被允许
  const second = await accounts.createUser({ username: 'second-admin-last', password: 'test-pass-123', role: 'admin' });
  assert.strictEqual(accounts.updateRole(solo.id, 'user').role, 'user', '非唯一时允许降级');
  assert.strictEqual(accounts.updateRole(second.id, 'admin').role, 'admin', 'admin→admin 恒允许');

  // 清理
  await accounts.deleteUser(solo.id);
  await accounts.deleteUser(second.id);
});
