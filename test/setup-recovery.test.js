/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 首次设置自救 + 本机机主豁免（v0.9.3 缺陷修复）。
//
// 回归的三个真实故障：
//  1. 账号被全部删除后，_setupTokenConsumed 内存标志仍为 true → bootstrap 永远 403、
//     getSetupToken() 永远 null，系统锁死，只能重启进程。
//  2. 本机机主曾用低权限账号登录，残留 cookie 把他自己锁成 viewer，
//     在自己电脑上新增成员报 "Insufficient permissions"。
//  3. 403 响应不含任何诊断信息，用户无从判断缺哪项权限。
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
delete process.env.HESI_BOOTSTRAP_ADMIN_USER;
delete process.env.HESI_BOOTSTRAP_ADMIN_PASS;
process.env.SESSION_SECRET = 'test-setup-recovery-secret';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-setup-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');

const accounts = require('../lib/auth/accounts');
const session = require('../lib/auth/session');
const { resetBind, recordBind } = require('../lib/exposure');

// v0.9.3 起 requireAuth 的机主豁免判据是 isLoopbackRequest(req)（请求来源 IP），
// 而非服务绑定地址。故默认构造「非本机来源」请求，机主用例显式用 loopbackReq。
function fakeReq(over) {
  return Object.assign(
    { headers: {}, cookies: {}, query: {}, method: 'POST', socket: { remoteAddress: '192.168.1.50' } },
    over || {},
  );
}
/** 本机来源请求（回环 socket）。 */
function loopbackReq(over) {
  return fakeReq(Object.assign({ socket: { remoteAddress: '127.0.0.1' } }, over || {}));
}
function fakeRes() {
  const res = { _status: 0, _json: null };
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}

test('setup token: 消费后再把账号删光 → 重新开放并换发新令牌', async () => {
  resetBind(); recordBind('0.0.0.0');

  // 首次：拿到令牌并消费（模拟首个 admin 建成）
  const first = accounts.getSetupToken();
  assert.ok(first && first.length >= 32, '首启应生成设置令牌');
  assert.strictEqual(accounts.consumeSetupToken(first), true, '正确令牌应被接受');
  assert.strictEqual(accounts.getSetupToken(), null, '消费后令牌应关闭');
  assert.strictEqual(accounts.consumeSetupToken(first), false, '令牌是一次性的');

  const admin = await accounts.createUser({ username: 'boss', password: 'boss-pass-123', role: 'admin' });
  assert.strictEqual(accounts.getSetupToken(), null, '有账号时不应再发令牌');

  // 账号被删光 → 必须自动重新开放，否则系统锁死
  await accounts.deleteUser(admin.id);
  assert.strictEqual(accounts.listUsers().length, 0, '账号应已清空');

  const reissued = accounts.getSetupToken();
  assert.ok(reissued, '账号归零后必须重新发放设置令牌（否则无法重建管理员）');
  assert.notStrictEqual(reissued, first, '应换发新令牌，旧令牌不得复用');
  assert.strictEqual(accounts.consumeSetupToken(first), false, '旧令牌仍应无效');
  assert.strictEqual(accounts.consumeSetupToken(reissued), true, '新令牌应可用');
});

test('setup token: 有账号时 consumeSetupToken 恒为 false（不被绕过）', async () => {
  resetBind(); recordBind('0.0.0.0');
  await accounts.createUser({ username: 'boss2', password: 'boss-pass-123', role: 'admin' });
  assert.strictEqual(accounts.getSetupToken(), null);
  assert.strictEqual(accounts.consumeSetupToken('anything'), false);
  assert.strictEqual(accounts.consumeSetupToken(''), false);
});

test('回环机主：带低权限会话 cookie 时仍可执行 admin 操作', async () => {
  resetBind(); recordBind('127.0.0.1'); // 本机绑定 → loopback

  const viewer = await accounts.createUser({ username: 'lowpriv', password: 'view-pass-123', role: 'viewer' });
  const tok = session.createSession({ id: viewer.id, username: viewer.username, role: 'viewer' });

  const req = loopbackReq({ headers: { authorization: 'Bearer ' + tok } });
  const res = fakeRes();
  let authed = false;
  session.requireAuth(req, res, () => { authed = true; });
  assert.strictEqual(authed, true, 'requireAuth 应放行');
  assert.strictEqual(req.user.role, 'viewer', '身份仍是登录的那个低权限账号');
  assert.strictEqual(req.isLoopbackOwner, true, '回环应标记为机主');

  // 关键：机主在本机做 users:write（新增成员）不应被 403
  const gate = session.requireRole('users:write');
  const res2 = fakeRes();
  let passed = false;
  gate(req, res2, () => { passed = true; });
  assert.strictEqual(passed, true, '本机机主应豁免（他清掉 cookie 就是 admin）');
  assert.strictEqual(res2._status, 0);
});

test('非回环 viewer：users:write 被拒，且 403 不回显身份（GAP-7）', async () => {
  resetBind(); recordBind('0.0.0.0'); // 公网绑定 → 非机主

  const viewer = await accounts.createUser({ username: 'remoteview', password: 'view-pass-123', role: 'viewer' });
  const tok = session.createSession({ id: viewer.id, username: viewer.username, role: 'viewer' });

  const req = fakeReq({ headers: { authorization: 'Bearer ' + tok } });
  const res = fakeRes();
  session.requireAuth(req, res, () => {});
  assert.strictEqual(req.isLoopbackOwner, false, '非回环不得标记为机主');

  const gate = session.requireRole('users:write');
  const res2 = fakeRes();
  let passed = false;
  gate(req, res2, () => { passed = true; });
  assert.strictEqual(passed, false, 'viewer 不应有 users:write');
  assert.strictEqual(res2._status, 403);
  // GAP-7：403 仅回报缺失权限，不回显调用者 role/username（避免向未授权请求泄露账号角色/用户名）
  assert.strictEqual(res2._json.required, 'users:write', '403 应回报缺失权限');
  assert.strictEqual(res2._json.role, undefined, 'GAP-7：403 不得回显 role');
  assert.strictEqual(res2._json.username, undefined, 'GAP-7：403 不得回显 username');
  assert.strictEqual(res2._json.hint, undefined, 'GAP-7：403 不得回显提示');
});
