/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Bot Rate Limit — bot 通道 per-sender 限流（Phase6，P0-2/P1-5）
//
// 微信/QQ 平台消息经 bot-loop 进 Hesi。原实现只有微信「全局 800ms 轮询间隔」，
// QQ 完全无限流——一个被刷屏的聊天能让 LLM 高成本空转。本模块提供：
//   1. per-sender 令牌桶：按 `${platform}:${chatId}` 独立计费（突发容量 + 每分钟补充），
//      避免"一个慢 sender 拖累所有"的全局桶问题。
//   2. 月度预算：持久化计数器（data/bot-limits.json，原子读写），跨重启累计，
//      防单一 sender 长期刷量。
//
// 配置（env，均可缺省）：
//   HESI_BOT_SENDER_BURST   — 每 sender 令牌桶突发容量（默认 10）
//   HESI_BOT_SENDER_RATE    — 每 sender 每分钟补充令牌数（默认 10）
//   HESI_BOT_MONTHLY_BUDGET — 每 sender 每自然月消息上限（默认 1000）
// ============================================================
'use strict';

const path = require('path');
const storage = require('./memory/storage');
const { DATA_DIR } = require('./config');

function envInt(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const DEFAULTS = Object.freeze({
  burst: envInt('HESI_BOT_SENDER_BURST', 10),
  refillPerMin: envInt('HESI_BOT_SENDER_RATE', 10),
  monthlyBudget: envInt('HESI_BOT_MONTHLY_BUDGET', 1000),
});

/**
 * 创建 per-sender 限流器（可注入，便于测试）。
 * @param {object} [opts]
 * @param {number}  [opts.burst]          令牌桶突发容量
 * @param {number}  [opts.refillPerMin]   每分钟补充令牌数
 * @param {number}  [opts.monthlyBudget]  每自然月消息上限
 * @param {string}  [opts.budgetFile]     月度预算持久化文件（缺省 data/bot-limits.json）
 * @param {() => number} [opts.now]       时钟注入（测试用）
 * @returns {{ allow: (key: string) => 'ok'|'rate'|'budget' }}
 */
function createSenderLimiter(opts = {}) {
  const burst = opts.burst || DEFAULTS.burst;
  const refillPerMin = opts.refillPerMin || DEFAULTS.refillPerMin;
  const monthlyBudget = opts.monthlyBudget || DEFAULTS.monthlyBudget;
  const budgetFile = opts.budgetFile || path.join(DATA_DIR, 'bot-limits.json');
  const nowFn = opts.now || (() => Date.now());

  /** key → { tokens, last }（内存态，重启即重置突发桶，月度预算仍由文件兜底） */
  const buckets = new Map();

  function bucketAllow(key) {
    const now = nowFn();
    const b = buckets.get(key) || { tokens: burst, last: now };
    // 补票：按流逝分钟 × refillPerMin，封顶 burst
    b.tokens = Math.min(burst, b.tokens + ((now - b.last) / 60000) * refillPerMin);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    buckets.set(key, b);
    return true;
  }

  function monthKey() {
    const d = new Date(nowFn());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function monthlyAllow(key) {
    const month = monthKey();
    const db = storage.readJSON(budgetFile, {});
    const rec = (db && db[key] && db[key].month === month) ? db[key] : { month, count: 0 };
    if (rec.count >= monthlyBudget) return false;
    rec.count += 1;
    db[key] = rec;
    storage.writeJSON(budgetFile, db);
    return true;
  }

  return {
    /** 放行判定：先令牌桶（内存，便宜），后月度预算（持久化）。 */
    allow(key) {
      if (!bucketAllow(key)) return 'rate';
      if (!monthlyAllow(key)) return 'budget';
      return 'ok';
    },
  };
}

module.exports = { createSenderLimiter, DEFAULTS };
