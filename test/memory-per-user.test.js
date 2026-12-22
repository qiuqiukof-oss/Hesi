/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase1 per-user：偏好与事实按账号隔离回归测试
//  - 偏好：个人项仅本人可见/注入；共享项全员可见、仅 admin 可改删；clear 只清自己的
//  - 事实：按归属去重、按人可见、归属删除（共享仅 admin）
//  - 路由级：非 admin 创建共享偏好 → 403；GET 只回「共享+本人」
// 隔离：HESI_DATA_DIR 指向临时目录（require 任何模块之前设置）。

'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-peruser-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-peruser-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert/strict');

const prefs = require('../lib/memory/preferences');
const profile = require('../lib/memory/profile');
const prefsRouter = require('../routes/memory/preferences');

const A = { userId: 'user-a-0001', role: 'user' };
const B = { userId: 'user-b-0002', role: 'user' };
const ADMIN = { userId: 'admin-0000', role: 'admin' };

function actorAs(actor) {
  return { userId: actor.userId, role: actor.role };
}

// ── 偏好：lib 层 ──

test('偏好: 个人项仅本人可见与注入（A 写 B 看不到）', () => {
  prefs.clear(A.userId);
  prefs.clear(B.userId);
  prefs.add('用中文回答', { userId: A.userId });

  const aList = prefs.listFor(A.userId);
  const bList = prefs.listFor(B.userId);
  assert.ok(aList.some((p) => p.text === '用中文回答'), 'A 应能看到自己的偏好');
  assert.ok(!bList.some((p) => p.text === '用中文回答'), 'B 不应看到 A 的个人偏好');

  const aBlock = prefs.getBlock(A.userId);
  const bBlock = prefs.getBlock(B.userId);
  assert.ok(aBlock && aBlock.content.includes('用中文回答'), 'A 的注入块应含该偏好');
  assert.strictEqual(bBlock, null, 'B 的注入块不应含 A 的偏好');
});

test('偏好: 共享项（userId=null）全员可见并注入', () => {
  prefs.clear(A.userId);
  prefs.clear(B.userId);
  prefs.add('团队通知走邮件', { userId: A.userId, shared: true });

  assert.ok(prefs.listFor(A.userId).some((p) => p.text === '团队通知走邮件'));
  assert.ok(prefs.listFor(B.userId).some((p) => p.text === '团队通知走邮件'), '共享项对 B 可见');
  const bBlock = prefs.getBlock(B.userId);
  assert.ok(bBlock && bBlock.content.includes('团队通知走邮件'), '共享项注入 B 的块');
});

test('偏好: 所有权——他人/非 admin 不能改删他人项与共享项，本人/admin 可以', () => {
  prefs.clear(A.userId);
  prefs.clear(B.userId);
  prefs.add('我的规矩', { userId: A.userId });
  prefs.add('共享规矩', { userId: A.userId, shared: true });
  const own = prefs.listFor(A.userId).find((p) => p.text === '我的规矩');
  const shared = prefs.listFor(A.userId).find((p) => p.text === '共享规矩');

  // 他人改/删 A 的个人项 → forbidden
  assert.equal(prefs.update(own.id, { text: 'x' }, actorAs(B)).error, 'forbidden');
  assert.equal(prefs.remove(own.id, actorAs(B)).error, 'forbidden');
  // 非 admin 改/删共享项 → forbidden
  assert.equal(prefs.update(shared.id, { text: 'x' }, actorAs(A)).error, 'forbidden');
  assert.equal(prefs.remove(shared.id, actorAs(A)).error, 'forbidden');
  // 本人改自己的 → ok；admin 改共享 → ok
  assert.equal(prefs.update(own.id, { text: '我的新规矩' }, actorAs(A)).item.text, '我的新规矩');
  assert.equal(prefs.remove(shared.id, actorAs(ADMIN)).removed, 1);
});

test('偏好: clear 只清自己的个人项，共享与他人不动', () => {
  prefs.clear(A.userId);
  prefs.clear(B.userId);
  prefs.add('A 的', { userId: A.userId });
  prefs.add('B 的', { userId: B.userId });
  prefs.add('共享的', { userId: A.userId, shared: true });

  const n = prefs.clear(A.userId);
  assert.equal(n, 1, '只清掉 A 的 1 条个人项');
  assert.ok(prefs.listFor(A.userId).some((p) => p.text === '共享的'), '共享项保留');
  assert.ok(prefs.listFor(B.userId).some((p) => p.text === 'B 的'), '他人个人项保留');
});

test('偏好: 每用户上限独立（个人桶满后共享仍可加，反之亦然）', () => {
  prefs.clear(A.userId);
  const cfg = require('../lib/memory/config');
  const cap = cfg.MAX_PREFERENCES_USER;
  for (let i = 0; i < cap; i++) {
    prefs.add(`个人条目${i}`, { userId: A.userId });
  }
  const over = prefs.add('超限条目', { userId: A.userId });
  assert.equal(over.error, 'too many preferences (max ' + cap + ' per user)');
  // 共享桶独立
  const sh = prefs.add('共享超限条目', { userId: A.userId, shared: true });
  assert.equal(sh.created, true, '共享桶不受个人桶满影响');
});

// ── 事实：lib 层 ──

test('事实: 不同用户同文事实各自独立（去重按归属）', () => {
  profile.upsertFacts([{ fact: '喜欢喝咖啡' }], 'user-a-0001');
  profile.upsertFacts([{ fact: '喜欢喝咖啡' }], 'user-b-0002');
  const facts = profile.getFacts();
  const coffee = facts.filter((f) => f.fact === '喜欢喝咖啡');
  assert.equal(coffee.length, 2, 'A/B 各自的咖啡事实不合并');
  assert.equal(profile.getFactsFor('user-a-0001').length, 1, 'A 只见自己的');
  assert.equal(profile.getFactsFor('user-b-0002').length, 1, 'B 只见自己的');
});

test('事实: 归属删除——本人删自己的、admin 删共享、他人被拒', () => {
  profile.upsertFacts([{ fact: '本人事实' }], 'user-a-0001');
  profile.upsertFacts([{ fact: '共享事实' }], null);
  const ownId = profile.getFacts().find((f) => f.fact === '本人事实').id;
  const sharedId = profile.getFacts().find((f) => f.fact === '共享事实').id;

  assert.equal(profile.removeFact(ownId, actorAs(B)).error, 'forbidden', '他人不能删 A 的个人事实');
  assert.equal(profile.removeFact(ownId, actorAs(A)).removed, 1, '本人可删');
  assert.equal(profile.removeFact(sharedId, actorAs(A)).error, 'forbidden', '非 admin 不能删共享事实');
  assert.equal(profile.removeFact(sharedId, actorAs(ADMIN)).removed, 1, 'admin 可删共享事实');
});

// ── 路由层：权限与过滤 ──

function fakeReq(over) {
  return Object.assign({ method: 'GET', url: '/', headers: {}, body: {}, query: {}, params: {} }, over || {});
}
function fakeRes() {
  const res = { _status: 200, _json: null };
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}
function hit(method, url, body, user) {
  return new Promise((resolve) => {
    const req = fakeReq({ method, url, body, user, params: url === '/' ? {} : { id: url.split('/')[1] } });
    const res = fakeRes();
    prefsRouter.handle(req, res, () => resolve({ status: res._status, json: res._json }));
    setImmediate(() => resolve({ status: res._status, json: res._json }));
  });
}

test('路由: 非 admin 创建共享偏好 → 403；GET 只回本人+共享', async () => {
  prefs.clear(A.userId);
  prefs.add('路由个人项', { userId: A.userId });
  prefs.add('路由共享项', { userId: A.userId, shared: true });

  const denied = await hit('POST', '/', { text: '想共享', shared: true }, actorAs(A));
  assert.equal(denied.status, 403, '非 admin 建共享被拒');

  const asAdmin = await hit('POST', '/', { text: '管理员共享', shared: true }, actorAs(ADMIN));
  assert.equal(asAdmin.status, 201, 'admin 可建共享');

  const b = await hit('GET', '/', {}, actorAs(B));
  assert.equal(b.status, 200);
  const texts = b.json.items.map((p) => p.text);
  assert.ok(!texts.includes('路由个人项'), 'B 看不到 A 的个人项');
  assert.ok(texts.includes('路由共享项'), 'B 看得到共享项');
  assert.ok(texts.includes('管理员共享'), 'B 看得到 admin 建的共享项');
});
