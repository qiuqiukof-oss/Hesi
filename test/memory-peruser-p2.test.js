/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase2 per-user：主题服务端隔离 + 会话 ownerId 过滤回归测试
//  - userSettings：按 userId 存取、非法主题拒绝
//  - /settings/theme 路由：任何登录用户存取自己的主题（A 存 B 读不到）
//  - 会话可见性：无主会话全员可见、本人会话仅本人、admin 全量

'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-p2-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-p2-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert/strict');

const userSettings = require('../lib/user-settings');
const { createUserSettingsRouter } = require('../routes/user-settings');
const MemoryStore = require('../lib/memory');
const sessionsRouter = require('../routes/memory/sessions');

// ── 主题 lib 层 ──

test('主题: 按 userId 隔离存取，非法主题拒绝', () => {
  userSettings.setTheme('user-a-0001', 'dark');
  assert.equal(userSettings.getTheme('user-a-0001'), 'dark');
  assert.equal(userSettings.getTheme('user-b-0002'), null, 'B 读不到 A 的主题');
  assert.equal(userSettings.setTheme('user-a-0001', 'neon-blue'), null, '非法主题不落盘');
  assert.equal(userSettings.getTheme('user-a-0001'), 'dark', '非法主题不改动原值');
});

// ── 主题路由层 ──

function fakeReq(over) {
  return Object.assign({ method: 'GET', url: '/', headers: {}, body: {}, query: {}, params: {} }, over || {});
}
function fakeRes() {
  const res = { _status: 200, _json: null };
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}
function hitRouter(router, method, url, body, user) {
  return new Promise((resolve) => {
    const req = fakeReq({ method, url, body, user, params: {} });
    const res = fakeRes();
    router.handle(req, res, () => resolve({ status: res._status, json: res._json }));
    setImmediate(() => resolve({ status: res._status, json: res._json }));
  });
}

test('主题路由: A 存自己的主题，B 读取为空；非法主题 400', async () => {
  const router = createUserSettingsRouter();
  const putA = await hitRouter(router, 'PUT', '/settings/theme', { theme: 'dark' }, { id: 'user-a-0001', role: 'user' });
  assert.equal(putA.status, 200);
  assert.equal(putA.json.theme, 'dark');

  const getA = await hitRouter(router, 'GET', '/settings/theme', {}, { id: 'user-a-0001', role: 'user' });
  assert.equal(getA.json.theme, 'dark', 'A 读回自己的主题');
  const getB = await hitRouter(router, 'GET', '/settings/theme', {}, { id: 'user-b-0002', role: 'user' });
  assert.equal(getB.json.theme, null, 'B 读不到 A 的主题');

  const bad = await hitRouter(router, 'PUT', '/settings/theme', { theme: 'purple' }, { id: 'user-a-0001', role: 'user' });
  assert.equal(bad.status, 400, '非法主题返回 400');
});

// ── 会话 ownerId 过滤 ──

test('会话: 创建带 ownerId；列表按归属过滤（无主共享 / 本人 / admin 全量）', async () => {
  MemoryStore.ensure('s_own_a', { title: 'A 的会话', ownerId: 'user-a-0001' });
  MemoryStore.ensure('s_own_b', { title: 'B 的会话', ownerId: 'user-b-0002' });
  MemoryStore.ensure('s_shared_old', { title: '老数据无主会话' }); // 无 ownerId → 共享

  const viewAs = async (id, role) => {
    const r = await hitRouter(sessionsRouter, 'GET', '/', {}, { id, role });
    return r.json.sessions.map((s) => s.id);
  };

  const aSees = await viewAs('user-a-0001', 'user');
  assert.ok(aSees.includes('s_own_a'), 'A 看到自己的会话');
  assert.ok(aSees.includes('s_shared_old'), 'A 看到无主共享会话');
  assert.ok(!aSees.includes('s_own_b'), 'A 看不到 B 的会话');

  const adminSees = await viewAs('admin-x', 'admin');
  assert.ok(adminSees.includes('s_own_b'), 'admin 看到全部会话');
});

// ── Phase3：个人人设覆盖档 ──

test('人设覆盖: 按 userId 隔离存取；非法/空档不落盘；sanitize 裁剪非法字段', () => {
  userSettings.setProfile('user-a-0001', { role: '资深工程师', language: 'zh' });
  const a = userSettings.getProfile('user-a-0001');
  assert.equal(a.role, '资深工程师', 'A 的人设覆盖档含 role');
  assert.equal(a.language, 'zh');
  assert.equal(userSettings.getProfile('user-b-0002'), null, 'B 读不到 A 的覆盖档');
  // sanitize：persona 非法值被裁掉，但合法字段保留
  userSettings.setProfile('user-a-0001', { persona: '不存在的形象', role: '产品经理' });
  const a2 = userSettings.getProfile('user-a-0001');
  assert.equal(a2.role, '产品经理');
  assert.equal(a2.persona, undefined, '非法 persona 被 sanitize 裁掉');
  // 空档 → null（相当于无覆盖）
  userSettings.setProfile('user-a-0001', {});
  assert.equal(userSettings.getProfile('user-a-0001'), null, '空覆盖档视为无覆盖');
});

test('人设覆盖路由: A 存自己的覆盖档，B 读取为空', async () => {
  const router = createUserSettingsRouter();
  const putA = await hitRouter(router, 'PUT', '/settings/profile', { profile: { role: '后端' } }, { id: 'user-a-0001', role: 'user' });
  assert.equal(putA.status, 200);
  assert.equal(putA.json.profile.role, '后端');

  const getB = await hitRouter(router, 'GET', '/settings/profile', {}, { id: 'user-b-0002', role: 'user' });
  assert.equal(getB.json.profile, null, 'B 读不到 A 的覆盖档');
});
