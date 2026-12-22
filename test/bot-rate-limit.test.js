/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase6 (P0-2/P1-5)：bot 通道 per-sender 限流回归测试
//  - 令牌桶：突发容量耗尽 → 'rate'；按时间补充后恢复
//  - 月度预算：达上限 → 'budget'；跨月重置；跨实例持久化（文件读回）
// 通过注入 now/budgetFile 精确控制时钟与存储位置，避免真实等待/污染 data/。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSenderLimiter } = require('../lib/bot-rate-limit');

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-botlim-'));
  return path.join(dir, name);
}

test('Phase6: 令牌桶按突发容量拒绝超额，时间补充后恢复', () => {
  let now = 1_700_000_000_000; // 固定时刻
  const limiter = createSenderLimiter({
    burst: 2,
    refillPerMin: 1,
    monthlyBudget: 1000,
    now: () => now,
    budgetFile: tmpFile('b.json'),
  });
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'rate', '突发容量耗尽应拒');
  // 1 分钟 → 补 1 令牌
  now += 60000;
  assert.equal(limiter.allow('k'), 'ok');
  // 补票封顶 burst：多等 10 分钟也只恢复到 2
  now += 10 * 60000;
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'rate');
});

test('Phase6: 不同 sender key 独立计费（互不拖累）', () => {
  const now = 1_700_000_000_000;
  const limiter = createSenderLimiter({
    burst: 1,
    refillPerMin: 1,
    monthlyBudget: 1000,
    now: () => now,
    budgetFile: tmpFile('b2.json'),
  });
  assert.equal(limiter.allow('a'), 'ok');
  assert.equal(limiter.allow('a'), 'rate');
  assert.equal(limiter.allow('b'), 'ok', '其他 sender 不受影响');
});

test('Phase6: 月度预算达上限拒发，跨月重置', () => {
  let now = Date.parse('2026-08-11T00:00:00Z');
  const limiter = createSenderLimiter({
    burst: 100,
    refillPerMin: 100,
    monthlyBudget: 3,
    now: () => now,
    budgetFile: tmpFile('b3.json'),
  });
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'ok');
  assert.equal(limiter.allow('k'), 'budget', '8 月配额用尽');
  // 跨到 9 月 → 重置
  now = Date.parse('2026-09-01T00:00:00Z');
  assert.equal(limiter.allow('k'), 'ok', '新自然月应重置预算');
});

test('Phase6: 月度预算跨实例持久化（文件读回）', () => {
  const now = Date.parse('2026-08-11T00:00:00Z');
  const file = tmpFile('persist.json');
  const mk = () => createSenderLimiter({
    burst: 100,
    refillPerMin: 100,
    monthlyBudget: 2,
    now: () => now,
    budgetFile: file,
  });
  const a = mk();
  assert.equal(a.allow('k'), 'ok');
  assert.equal(a.allow('k'), 'ok');
  // 新实例读回同一文件：配额应已用尽
  const b = mk();
  assert.equal(b.allow('k'), 'budget', '计数器应随文件持久化');
});
