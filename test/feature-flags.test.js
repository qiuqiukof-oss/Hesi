/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：前端入口管理（全局 per-entry 开关）+ AI 感知联动。
// 覆盖：feature-flags 默认/读写/disabledToolPrefixes；
//       GET /api/features/page-entries（登录可读）；
//       PUT /api/features/page-entries/:id（admin OK / 非 admin 403 / 未知入口 400）；
//       getChatToolDefs：关闭 inventory-page 后 inventory_* 工具对 LLM 不可见。
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');

process.env.AUTH_MODE = 'enterprise';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-flags-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-flags-test-' + crypto.randomUUID());

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const flags = require('../lib/feature-flags');
const accounts = require('../lib/auth/accounts');
const { requireAuth } = require('../lib/auth/session');
const { createRouter: createAuthRouter } = require('../routes/auth');
const { createRouter: createFeaturesRouter } = require('../routes/features');
const { getChatToolDefs } = require('../routes/chat/tools');

let srv;
let base;

before(async () => {
  await accounts.createUser({ username: 'boss', password: 'boss-pass-123', role: 'admin' });
  await accounts.createUser({ username: 'staff', password: 'staff-pass-123', role: 'user' });

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter());
  app.use('/api/features', requireAuth, createFeaturesRouter());
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}/api`;
});

after(() => {
  srv.close();
});

async function login(username, password) {
  const res = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const j = await res.json();
  return j.token || null;
}

test('feature-flags: 默认全开 + setEntry/listEntries 读写', () => {
  const all = flags.listEntries();
  assert.strictEqual(all.length, 12, '12 个单页入口');
  assert.ok(all.every((e) => e.enabled === true), '默认全部启用');
  assert.strictEqual(flags.isEntryEnabled('inventory-page'), true);

  const r = flags.setEntry('inventory-page', false);
  assert.strictEqual(r.enabled, false);
  assert.strictEqual(flags.isEntryEnabled('inventory-page'), false);
  const afterSet = flags.listEntries().find((e) => e.id === 'inventory-page');
  assert.strictEqual(afterSet.enabled, false);
  // 其它入口不受影响
  assert.strictEqual(flags.isEntryEnabled('kb-bridge'), true);

  assert.throws(() => flags.setEntry('no-such-entry', true), /未知入口/, '未知入口 fail-closed');
  flags.setEntry('inventory-page', true); // 还原
});

test('disabledToolPrefixes: 关闭入口 → 对应工具名前缀', () => {
  flags.setEntry('inventory-page', false);
  const prefixes = flags.disabledToolPrefixes();
  assert.ok(prefixes.includes('inventory_'), '应含 inventory_');
  assert.ok(!prefixes.includes('kb_'), 'kb 未关不含');

  flags.setEntry('kb-bridge', false);
  const p2 = flags.disabledToolPrefixes();
  assert.ok(p2.includes('inventory_') && p2.includes('kb_'), '两入口都关 → 两个前缀');

  flags.setEntry('inventory-page', true);
  flags.setEntry('kb-bridge', true);
  assert.strictEqual(flags.disabledToolPrefixes().length, 0, '全开 → 无过滤');
});

test('getChatToolDefs: 关闭进销存 → inventory_* 工具对 LLM 不可见（省 token）', () => {
  const before = getChatToolDefs();
  assert.ok(before.some((t) => (t.function && t.function.name || t.name || '').startsWith('inventory_')), '默认含进销存工具');

  flags.setEntry('inventory-page', false);
  const after = getChatToolDefs();
  assert.ok(!after.some((t) => (t.function && t.function.name || t.name || '').startsWith('inventory_')), '关闭后进销存工具不可见');
  assert.ok(after.some((t) => (t.function && t.function.name || t.name || '').startsWith('kb_')), 'kb 工具仍可见（未关）');
  assert.ok(after.length < before.length, '过滤后工具数减少（token 注入节省）');

  flags.setEntry('inventory-page', true);
  const restored = getChatToolDefs();
  assert.strictEqual(restored.length, before.length, '重新启用后恢复');
});

test('GET /api/features/page-entries: 登录即可读', async () => {
  const staffTok = await login('staff', 'staff-pass-123');
  const res = await fetch(base + '/features/page-entries', { headers: { Authorization: 'Bearer ' + staffTok } });
  const j = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(j.entries.length, 12);
});

test('PUT /api/features/page-entries/:id: admin 可开关', async () => {
  const bossTok = await login('boss', 'boss-pass-123');
  const res = await fetch(base + '/features/page-entries/inventory-page', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bossTok },
    body: JSON.stringify({ enabled: false }),
  });
  const j = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(j.entry.enabled, false);
  assert.strictEqual(flags.isEntryEnabled('inventory-page'), false);
  flags.setEntry('inventory-page', true);
});

test('PUT /api/features/page-entries/:id: 非 admin 403 + 未知入口 400', async () => {
  const staffTok = await login('staff', 'staff-pass-123');
  const forbidden = await fetch(base + '/features/page-entries/inventory-page', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + staffTok },
    body: JSON.stringify({ enabled: false }),
  });
  assert.strictEqual(forbidden.status, 403, '非 admin 不得配置');

  const bossTok = await login('boss', 'boss-pass-123');
  const bad = await fetch(base + '/features/page-entries/no-such', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bossTok },
    body: JSON.stringify({ enabled: false }),
  });
  assert.strictEqual(bad.status, 400, '未知入口 400');
});
