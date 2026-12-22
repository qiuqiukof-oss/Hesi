/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P2 #40：Layer B 用户显式偏好 + recallAsync 向量重排修复。
// Phase1 per-user：测试全部走显式 userId（'tester' 个人桶），覆盖按人可见/注入/所有权。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.HESI_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-mem-prefs-'));
for (const k of Object.keys(require.cache)) {
  if (k.includes(`lib${path.sep}memory`)) delete require.cache[k];
}
const prefs = require('../lib/memory/preferences');
const config = require('../lib/memory/config');
const MemoryStore = require('../lib/memory');
const recall = require('../lib/memory/recall');
const embed = require('../lib/memory/embed');
const storage = require('../lib/memory/storage');

const TESTER = { userId: 'tester', role: 'user' };
function add(text, extra) { return prefs.add(text, Object.assign({ userId: TESTER.userId }, extra)); }
function reset() { prefs.clear(TESTER.userId); }

// ── 基础 CRUD ──────────────────────────────────────────────────────────────

test('prefs: 空库 list() 返回空数组、getBlock() 返回 null（不给 prompt 加空壳）', () => {
  reset();
  assert.deepStrictEqual(prefs.listFor(TESTER.userId), []);
  assert.strictEqual(prefs.getBlock(TESTER.userId), null);
});

test('prefs: add 写入并持久化到 PREFS_FILE', () => {
  reset();
  const r = add('  回答一律用   简体中文  ');
  assert.strictEqual(r.created, true);
  assert.strictEqual(r.item.text, '回答一律用 简体中文', '应归一化空白');
  assert.strictEqual(r.item.scope, 'general');
  assert.strictEqual(r.item.enabled, true);
  assert.ok(fs.existsSync(config.PREFS_FILE), 'preferences.json 应落盘');
  assert.strictEqual(prefs.listFor(TESTER.userId).length, 1);
});

test('prefs: 同文本（忽略大小写/空白）判重，不产生第二条', () => {
  reset();
  add('Commit 前必须跑 lint');
  const r2 = add('commit   前必须跑    LINT');
  assert.strictEqual(r2.created, false);
  assert.strictEqual(prefs.listFor(TESTER.userId).length, 1);
  assert.ok(r2.item, '判重也应回传既有条目，方便前端高亮');
});

test('prefs: 空文本被拒绝且不落盘', () => {
  reset();
  const r = add('   ');
  assert.strictEqual(r.created, false);
  assert.match(r.error, /required/);
  assert.strictEqual(prefs.listFor(TESTER.userId).length, 0);
});

test('prefs: 超过 MAX_PREFERENCES_USER 后拒绝新增（防止偏好块变成固定税）', () => {
  reset();
  for (let i = 0; i < config.MAX_PREFERENCES_USER; i++) add(`规则 ${i}`);
  assert.strictEqual(prefs.listFor(TESTER.userId).length, config.MAX_PREFERENCES_USER);
  const r = add('再来一条');
  assert.strictEqual(r.created, false);
  assert.match(r.error, /too many/);
  assert.strictEqual(prefs.listFor(TESTER.userId).length, config.MAX_PREFERENCES_USER);
});

test('prefs: update 支持改文本/作用域/启停，非法 scope 被忽略；带所有权', () => {
  reset();
  const { item } = add('用中文', { scope: 'style' });
  const u = prefs.update(item.id, { text: '用英文', scope: 'not-a-scope', enabled: false }, TESTER);
  assert.strictEqual(u.item.text, '用英文');
  assert.strictEqual(u.item.scope, 'style', '非法 scope 应保留原值');
  assert.strictEqual(u.item.enabled, false);
  assert.ok(u.item.updatedAt >= u.item.createdAt);
  // 他人改 → forbidden；不存在 → not_found
  assert.strictEqual(prefs.update(item.id, { text: 'x' }, { userId: 'other', role: 'user' }).error, 'forbidden');
  assert.strictEqual(prefs.update('no-such-id', { text: 'x' }, TESTER).error, 'not_found');
});

test('prefs: remove 幂等，删不存在的 id 返回 0；带所有权', () => {
  reset();
  const { item } = add('临时规则');
  assert.strictEqual(prefs.remove(item.id, TESTER).removed, 1);
  assert.strictEqual(prefs.remove(item.id, TESTER).removed, 0);
  assert.strictEqual(prefs.listFor(TESTER.userId).length, 0);
  // 他人删 → forbidden
  const { item: item2 } = add('他人不可删');
  assert.strictEqual(prefs.remove(item2.id, { userId: 'other', role: 'user' }).error, 'forbidden');
});

// ── 注入块 ─────────────────────────────────────────────────────────────────

test('prefs: getBlock 产出 system 角色的 <user_preferences> 块，含全部启用条目', () => {
  reset();
  add('回答用中文');
  add('代码不要写注释以外的中文');
  const block = prefs.getBlock(TESTER.userId);
  assert.strictEqual(block.role, 'system');
  assert.match(block.content, /^<user_preferences>/);
  assert.match(block.content, /<\/user_preferences>$/);
  assert.match(block.content, /- 回答用中文/);
  assert.match(block.content, /- 代码不要写注释以外的中文/);
  assert.match(block.content, /本轮指令为准/, '应声明与本轮指令冲突时的优先级');
});

test('prefs: enabled=false 的条目不进注入块；全部停用 → null', () => {
  reset();
  const a = add('规则A').item;
  const b = add('规则B').item;
  prefs.update(a.id, { enabled: false }, TESTER);
  const block = prefs.getBlock(TESTER.userId);
  assert.doesNotMatch(block.content, /规则A/);
  assert.match(block.content, /规则B/);
  prefs.update(b.id, { enabled: false }, TESTER);
  assert.strictEqual(prefs.getBlock(TESTER.userId), null);
});

test('prefs: 注入块受 MAX_PREF_BLOCK_CHARS 硬截断', () => {
  reset();
  const long = 'x'.repeat(200);
  for (let i = 0; i < 20; i++) add(`${long}-${i}`);
  const block = prefs.getBlock(TESTER.userId);
  assert.ok(block.content.length <= config.MAX_PREF_BLOCK_CHARS + 32,
    `实际 ${block.content.length} 应不超过上限+省略号`);
  assert.match(block.content, /\.\.\.<\/user_preferences>$/);
});

test('prefs: 存储损坏时 list/getBlock 降级而不抛（对话不可被记忆拖垮）', () => {
  reset();
  add('正常规则');
  storage.writeFileAtomic(config.PREFS_FILE, '{ 这不是 JSON');
  // storage.readJSON 会回退 .bak；把 .bak 也毁掉，逼出真正的降级路径
  storage.writeFileAtomic(`${config.PREFS_FILE}.bak`, 'also broken');
  assert.doesNotThrow(() => prefs.listFor(TESTER.userId));
  assert.doesNotThrow(() => prefs.getBlock(TESTER.userId));
  assert.deepStrictEqual(prefs.listFor(TESTER.userId), []);
});

test('prefs: 非数组 / 脏条目被过滤（老版本文件或手改坏了也不炸）', () => {
  reset();
  storage.writeJSON(config.PREFS_FILE, { not: 'an array' });
  assert.deepStrictEqual(prefs.listFor(TESTER.userId), []);
  storage.writeJSON(config.PREFS_FILE, [{ id: 'a', text: 'ok' }, null, { id: 'b' }, 42]);
  const items = prefs.listFor(TESTER.userId);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].text, 'ok');
  // 清理：该测试落下的脏条目（无 userId=共享）不应污染后续测试
  storage.writeJSON(config.PREFS_FILE, []);
});

// ── facade 接线 ────────────────────────────────────────────────────────────

test('facade: MemoryStore 暴露 getPreferenceBlock / recallAsync', () => {
  reset();
  assert.strictEqual(typeof MemoryStore.getPreferenceBlock, 'function');
  assert.strictEqual(typeof MemoryStore.recallAsync, 'function');
  assert.strictEqual(MemoryStore.getPreferenceBlock(TESTER.userId), null);
  add('通过 facade 也能看到');
  assert.match(MemoryStore.getPreferenceBlock(TESTER.userId).content, /通过 facade 也能看到/);
});

// ── recallAsync：向量重排修复 ──────────────────────────────────────────────

test('recall: relevant 保持同步签名（旧调用方不 await 也不会拿到 Promise）', () => {
  const r = recall.relevant('随便查点什么');
  assert.ok(!(r instanceof Promise), 'relevant 必须是同步的');
});

test('recall: relevantAsync 真正 await 了 embedding（旧实现 cosine 恒 NaN）', async () => {
  const origEnabled = embed.enabled;
  const origEmbed = embed.embed;
  const origCosine = embed.cosine;
  const seen = [];
  try {
    embed.enabled = () => true;
    // 异步返回向量：旧代码不 await，cosine 会收到 Promise
    embed.embed = async () => [1, 0];
    embed.cosine = (a, b) => { seen.push(a); return origCosine([1, 0], b); };

    const idxStore = require('../lib/memory/index-store');
    const origQuery = idxStore.query;
    idxStore.query = () => ([
      { type: 'fact', text: '低相关', vec: [0, 1] },
      { type: 'fact', text: '高相关', vec: [1, 0] },
    ]);
    try {
      const block = await recall.relevantAsync('q');
      assert.ok(block && block.content.includes('高相关'));
      assert.ok(seen.length > 0, 'cosine 应被调用');
      for (const v of seen) {
        assert.ok(Array.isArray(v), 'cosine 收到的必须是数组，不能是 Promise');
      }
      // 高相关（与 [1,0] 同向）应排到低相关前面
      const iHigh = block.content.indexOf('高相关');
      const iLow = block.content.indexOf('低相关');
      assert.ok(iHigh < iLow, `向量重排应生效：高相关(${iHigh}) 须在 低相关(${iLow}) 之前`);
    } finally {
      idxStore.query = origQuery;
    }
  } finally {
    embed.enabled = origEnabled;
    embed.embed = origEmbed;
    embed.cosine = origCosine;
  }
});

test('recall: embedding 抛错时 relevantAsync 退回 BM25 顺序而非崩掉', async () => {
  const origEnabled = embed.enabled;
  const origEmbed = embed.embed;
  try {
    embed.enabled = () => true;
    embed.embed = async () => { throw new Error('embedding service down'); };
    const idxStore = require('../lib/memory/index-store');
    const origQuery = idxStore.query;
    idxStore.query = () => ([{ type: 'fact', text: 'BM25 第一条' }]);
    try {
      const block = await recall.relevantAsync('q');
      assert.match(block.content, /BM25 第一条/);
    } finally {
      idxStore.query = origQuery;
    }
  } finally {
    embed.enabled = origEnabled;
    embed.embed = origEmbed;
  }
});

test('recall: 无命中返回 null（不注入空 <memory> 标签）', async () => {
  const idxStore = require('../lib/memory/index-store');
  const origQuery = idxStore.query;
  idxStore.query = () => [];
  try {
    assert.strictEqual(recall.relevant('q'), null);
    assert.strictEqual(await recall.relevantAsync('q'), null);
  } finally {
    idxStore.query = origQuery;
  }
});
