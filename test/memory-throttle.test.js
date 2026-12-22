/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Tests for #4 fact-extraction throttle: per-session counter, force-before-compact,
// and per-session isolation (no cross-member mixing).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.HESI_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-mem-thr-'));
// #4：确定性轮数
process.env.HESI_FACT_EXTRACT_EVERY_N = '3';
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep + 'memory')) delete require.cache[k];
}
const MemoryStore = require('../lib/memory');
const profile = require('../lib/memory/profile');
const llm = require('../lib/memory/llm-bridge');

function seed(id, texts) {
  MemoryStore.ensure(id, { title: 'throttle' });
  return MemoryStore.append(id, texts.map((t, i) => ({ id: `m${i}`, role: 'user', content: t })));
}

test('#4 throttle: only every Nth turn (N=3) actually calls the model', async () => {
  llm.setLLMCaller(async () => '- 用户偏好 A\n- 用户偏好 B');
  try {
    const id = 's_thr_' + Date.now().toString(36);
    await seed(id, ['我习惯用深色模式', '我叫张三', '我在做 Hesi 项目']);
    let r1 = await profile.extractFacts(id, {});
    assert.strictEqual(r1.skipped, true);
    assert.strictEqual(r1.reason, 'throttled');
    assert.strictEqual(r1.round, 1);

    await seed(id, ['北京有个办公室']);
    let r2 = await profile.extractFacts(id, {});
    assert.strictEqual(r2.reason, 'throttled');
    assert.strictEqual(r2.round, 2);

    await seed(id, ['周四要开会']);
    let r3 = await profile.extractFacts(id, {});
    assert.strictEqual(r3.extracted, 2, '3rd turn should trigger extraction');
    assert.strictEqual(r3.round, undefined, 'counter should reset after trigger');

    // 4th turn: counter restarts at 1
    await seed(id, ['又加一条事实']);
    let r4 = await profile.extractFacts(id, {});
    assert.strictEqual(r4.reason, 'throttled');
    assert.strictEqual(r4.round, 1);
  } finally {
    llm.setLLMCaller(null);
  }
});

test('#4 force: bypasses throttle and #1 trivial gate (used before compaction)', async () => {
  llm.setLLMCaller(async () => '- 压缩前的事实');
  try {
    const id = 's_force_' + Date.now().toString(36);
    await seed(id, ['重要事实一', '重要事实二', '重要事实三']);
    // 第 1 轮本应被节流，但 force 应直接抽取
    let r = await profile.extractFacts(id, { force: true });
    assert.strictEqual(r.extracted, 1);
    // force 后计数器归零；随后即便最新消息是「你好」也已被 force 抽取整段
    await seed(id, ['你好']);
    let r2 = await profile.extractFacts(id, { force: true });
    assert.strictEqual(r2.extracted, 1);
  } finally {
    llm.setLLMCaller(null);
  }
});

test('#4 isolation: two sessions keep independent counters (no cross-member mixing)', async () => {
  llm.setLLMCaller(async () => '- 独立事实');
  try {
    const a = 's_iso_a_' + Date.now().toString(36);
    const b = 's_iso_b_' + Date.now().toString(36);
    await seed(a, ['A 的偏好一', 'A 的偏好二', 'A 的偏好三']);
    await seed(b, ['B 的偏好一', 'B 的偏好二', 'B 的偏好三']);
    // 交错调用：A 第 1 轮、B 第 1 轮、A 第 2 轮...
    let ra1 = await profile.extractFacts(a, {});
    let rb1 = await profile.extractFacts(b, {});
    assert.strictEqual(ra1.round, 1);
    assert.strictEqual(rb1.round, 1, 'B 的计数独立于 A');
    let ra2 = await profile.extractFacts(a, {});
    assert.strictEqual(ra2.round, 2);
    let rb2 = await profile.extractFacts(b, {});
    assert.strictEqual(rb2.round, 2);
    // 第 3 轮各自独立触发
    await seed(a, ['A 补充']);
    await seed(b, ['B 补充']);
    let ra3 = await profile.extractFacts(a, {});
    let rb3 = await profile.extractFacts(b, {});
    assert.strictEqual(ra3.extracted, 1);
    assert.strictEqual(rb3.extracted, 1);
  } finally {
    llm.setLLMCaller(null);
  }
});

test('#4 trivial gate still applies within throttle window (no wasted call on 你好)', async () => {
  // 若被调用直接抛错 → 强断言 LLM 未被触发
  llm.setLLMCaller(async () => { throw new Error('LLM must NOT be called for trivial messages'); });
  try {
    const id = 's_triv_' + Date.now().toString(36);
    await seed(id, ['你好', '谢谢', '好的']);
    let r = await profile.extractFacts(id, {});
    // 最新为「好的」→ #1 门控拦截（在节流计数之前）
    assert.strictEqual(r.skipped, true);
    assert.strictEqual(r.reason, 'trivial');
  } finally {
    llm.setLLMCaller(null);
  }
});
