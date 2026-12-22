/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Layer A — automatic user profile (facts + profile.md).
// After each compaction / session close, the session text is sent to the LLM to
// extract durable facts. Facts are de-duplicated (confidence accumulates),
// aged out when forgotten, and distilled into a human-readable profile.md.
// Degrades gracefully: no LLM → no facts (chat is unaffected).
'use strict';

const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const session = require('./session');
const storage = require('./storage');
const llm = require('./llm-bridge');

const AGEOUT_MS = 30 * 24 * 3600 * 1000; // 30 days

function readFacts() {
  return storage.readJSON(config.FACTS_FILE, []);
}

function writeFacts(facts) {
  storage.writeJSON(config.FACTS_FILE, facts);
}

function normalizeFact(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

/** 安全的 profile 文件名键（userId 通常为 UUID/'local'，防路径注入）。 */
function safeProfileKey(userId) {
  const key = typeof userId === 'string' && userId ? userId : 'shared';
  return String(key).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_');
}

/** per-user profile 文件路径（data/memory/profiles/<safeKey>.md）。 */
function profileFile(userId) {
  return path.join(config.PROFILE_DIR, `${safeProfileKey(userId)}.md`);
}

// Phase1 per-user：事实条目带 userId（null=团队共享）；去重键为「归属 + 文本」——
// 不同用户的同文事实各自累积置信度，互不干扰。
function upsertFacts(items, userId = null) {
  const facts = readFacts();
  const owner = typeof userId === 'string' && userId ? userId : null;
  const byNorm = new Map();
  for (const f of facts) byNorm.set(`${f.userId || ''}::${normalizeFact(f.fact).toLowerCase()}`, f);
  let added = 0;
  for (const it of items) {
    const norm = normalizeFact(it.fact).toLowerCase();
    if (!norm) continue;
    const key = `${owner || ''}::${norm}`;
    const existing = byNorm.get(key);
    if (existing) {
      // Confidence accumulates across mentions (acts as a strength weight used
      // for sorting/recall); it is intentionally unbounded above 1 so frequently
      // repeated facts float to the top of the profile.
      existing.confidence = (existing.confidence || 0.5) + 0.1;
      existing.lastSeen = Date.now();
      if (it.source) existing.source = it.source;
    } else {
      const fact = {
        id: `f_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        fact: normalizeFact(it.fact),
        source: it.source || '',
        confidence: 1,
        userId: owner,
        createdAt: Date.now(),
        lastSeen: Date.now(),
      };
      facts.push(fact);
      byNorm.set(key, fact);
      added++;
    }
  }
  const now = Date.now();
  const pruned = facts.filter((f) => (f.confidence || 0) >= 0.3 || now - (f.lastSeen || 0) < AGEOUT_MS);
  writeFacts(pruned);
  return added;
}

// Regenerate per-user profile.md from that user's facts when we have enough signal.
function maybeRegenerateProfile(userId = null) {
  const owner = typeof userId === 'string' && userId ? userId : null;
  const facts = readFacts().filter((f) => (owner ? f.userId === owner : !f.userId));
  if (facts.length < config.PROFILE_MIN_FACTS) return false;
  const lines = facts
    .slice()
    .sort((a, b) => (b.confidence || 0) - (a.confidence || 0))
    .map((f) => `- ${f.fact}`)
    .join('\n');
  const md = `# 用户画像（自动生成，请勿手改）\n${lines}\n`;
  storage.ensureDir(path.dirname(profileFile(owner)));
  storage.writeFileAtomic(profileFile(owner), md);
  return true;
}

// ── 实质内容门控（#1）：只拦截「明显无任何可抽取信息」的最新用户消息 ──
// 目标：避免对「你好/谢谢/收到/👍」这类消息跑一次完整推理模型调用（省算力、降延迟）。
// 原则：严格保守——只允许纯问候/客套/应答/表情被跳过；任何含实质词的消息
// （如「用红色」「我叫张三」「北京」「今天周五」）都必须放行，绝不让记忆变笨。
// 实现：归一化后，去掉所有已知琐碎短语与分隔符，若已无残留实质内容则判定为无内容。
const TRIVIAL_PHRASES = [
  // 问候
  '你好', '您好', '你好啊', '你好呀', '嗨', 'hi', 'hello', 'hey', '哈喽', '哈啰',
  // 致谢
  '谢谢', '感谢', '多谢', '谢啦', '谢了', '不客气', '别客气',
  'thanks', 'thankyou', 'thank you', 'thx', 'ty', 'tyvm',
  // 应答 / 肯定
  '好的', '好', '好吧', '好滴', '好嘞', '行', '行吧', '行啊', '可以', '可以的',
  '没问题', '中', '成', '是的', '对', '对的', '对啊', '嗯', '嗯嗯', '恩', '恩恩',
  '哦', '哦哦', '噢', '噢噢', '诶', '额', '昂',
  'ok', 'okay', 'okey', 'yep', 'yup', 'yeah', 'yea', 'sure', 'k',
  // 收到 / 理解
  '收到', '了解', '明白', '明白了', '知道了', '懂了', '清楚了', '晓得了', '懂',
  'gotit', 'gotcha', 'understood', 'roger', 'got it',
  // 表情 / 笑声
  '哈哈', '哈哈哈', '哈哈哈哈', '呵呵', '嘿嘿', '嘻嘻', '嘎嘎', '咯咯', '笑死', '笑死我了',
  'lol', 'lmao', 'haha', 'hahaha', 'hehe',
  // 在吗 / 搭话
  '在吗', '在么', '在不在', '有人吗', '忙吗', '在不在呀', 'areyouthere', 'anyone',
];
// 按长度降序匹配：避免「明白了」被「明白」先切出残留「了」而误判为含内容。
// 去重后排序，长短语优先。
const TRIVIAL_LIST = [...new Set(TRIVIAL_PHRASES.map((p) => p.toLowerCase()))]
  .sort((a, b) => b.length - a.length);
// 句尾中文语气助词，递归去除（处理「你好啊呀」这类）。
const TRAILING_PARTICLES = ['啊', '呀', '呢', '吧', '哦', '啦', '嘛', '咯', '哈', '呐', '嘞', '诶', '额', '昂'];

/** 去首尾标点 / 符号 / emoji / 空白，仅保留中段用于判定。 */
function _stripWrappers(s) {
  return s.replace(/^[\s\p{P}\p{S}]+/u, '').replace(/[\s\p{P}\p{S}]+$/u, '');
}

/** 归一化：小写 + 去首尾符号 + 递归去句尾语气助词。 */
function _normalizeMsg(s) {
  let t = String(s || '').trim().toLowerCase();
  t = _stripWrappers(t);
  let prev;
  do {
    prev = t;
    for (const p of TRAILING_PARTICLES) {
      if (t.endsWith(p)) { t = t.slice(0, -p.length); break; }
    }
  } while (t !== prev);
  return t;
}

/**
 * 最新一条用户消息是否「明显无任何可抽取信息」。
 * 严格保守：只在纯问候/客套/应答/表情时返回 true；含实质词一律 false。
 * @param {string} raw
 * @returns {boolean}
 */
function isTrivialUserMessage(raw) {
  let t = _normalizeMsg(raw);
  if (!t) return true; // 空 / 纯标点 emoji
  // 去掉所有已知琐碎短语 + 分隔符后，若无任何残留实质内容，则判定为无内容。
  let cleaned = t;
  for (const phrase of TRIVIAL_LIST) {
    cleaned = cleaned.split(phrase).join('');
  }
  cleaned = cleaned.replace(/[\s，,、。.！!？?；;：:]/g, '');
  cleaned = _stripWrappers(cleaned);
  if (!cleaned) return true;
  // 残留仅含标点/符号/emoji（无 CJK / 字母 / 数字）→ 视为无内容。
  const hasContent = /[一-鿿0-9a-z]/i.test(cleaned);
  return !hasContent;
}

// Extract facts from a session and persist them. Called async after a chat
// turn (fire-and-forget). Returns a summary; never throws.
async function extractFacts(sessionId, opts = {}) {
  if (!config.MEMORY_ENABLED) return { skipped: true };
  try {
    const s = session.load(sessionId);
    if (!s) return { skipped: true };
    const text = [
      s.summary || '',
      ...(s.messages || []).filter((m) => m.role !== 'tool').map((m) => `[${m.role}] ${m.content || ''}`),
    ].join('\n');
    if (!text.trim()) return { skipped: true, reason: 'empty' };

    // #4 节流 + force 语义：
    // - 默认每 N 个用户轮抽一次（env HESI_FACT_EXTRACT_EVERY_N，默认 4）。
    // - force=true（压缩前强制抽取）时，跳过节流与 #1 门控，直接抽整段会话，
    //   避免被压缩丢弃的旧段事实丢失。
    // - 计数器按 session 存于 s.extractRound，绝不跨会话共享 → 不会把成员对话混到一起。
    const N = Math.max(1, parseInt(process.env.HESI_FACT_EXTRACT_EVERY_N, 10) || 4);
    const force = !!opts.force;

    if (!force) {
      // #1 实质门控：最新 user 消息明显无内容 → 跳过整轮抽取（省算力，不变笨）
      const lastUser = [...(s.messages || [])]
        .reverse()
        .find((m) => m.role === 'user' && typeof m.content === 'string');
      if (lastUser && isTrivialUserMessage(lastUser.content)) {
        return { skipped: true, reason: 'trivial' };
      }
      // 节流：未达 N 轮 → 仅累加计数、不调模型
      const counter = (s.extractRound || 0) + 1;
      if (counter < N) {
        s.extractRound = counter;
        session.save(s);
        return { skipped: true, reason: 'throttled', round: counter, everyN: N };
      }
    }

    // 触发抽取（达到 N 轮 或 force）：重置计数
    s.extractRound = 0;
    session.save(s);

    const facts = await llm.extractFacts(text, opts);
    if (!facts.length) return { skipped: true, reason: 'no-facts' };
    // Phase1 per-user：抽取结果归属当前请求用户（chat 传 req.user.id）
    const owner = (typeof opts.userId === 'string' && opts.userId) || null;
    const added = upsertFacts(facts.map((f) => ({ fact: f, source: sessionId })), owner);
    const regenerated = maybeRegenerateProfile(owner);
    return { extracted: facts.length, added, regenerated };
  } catch (e) {
    return { skipped: true, reason: 'error', error: e.message };
  }
}

/** 某用户可见的事实 = 共享（userId 缺失/null）+ 本人。 */
function getFactsFor(userId) {
  const uid = typeof userId === 'string' ? userId : '';
  return readFacts().filter((f) => !f.userId || f.userId === uid);
}

function getFacts() {
  return readFacts();
}

/**
 * 删除一条事实（所有权校验：本人项仅本人；共享项仅 admin）。
 * @returns {{removed:number, error?:'forbidden'}}
 */
function removeFact(id, actor = {}) {
  const facts = readFacts();
  const it = facts.find((f) => f.id === id);
  if (!it) return { removed: 0 };
  const actorId = actor && actor.userId;
  const allowed = it.userId ? it.userId === actorId : !!(actor && actor.role === 'admin');
  if (!allowed) return { removed: 0, error: 'forbidden' };
  const next = facts.filter((f) => f.id !== id);
  writeFacts(next);
  return { removed: facts.length - next.length };
}

/** 读取该用户的画像摘要（无则空串）。 */
function getProfile(userId) {
  return storage.readFile(profileFile(userId), '');
}

module.exports = { extractFacts, getFacts, getFactsFor, removeFact, getProfile, upsertFacts, maybeRegenerateProfile, profileFile, isTrivialUserMessage };
