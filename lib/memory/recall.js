/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Cross-session recall: produce the <memory> block injected into the system
// prompt, and the <session_summary> block for the current session. BM25 over
// index-store; optional vector rerank (M7) when embeddings are enabled.
'use strict';

const config = require('./config');
const session = require('./session');
const indexStore = require('./index-store');
const embed = require('./embed');

// Returns { role:'system', content:'<session_summary>…' } or null.
function getSummaryBlock(id) {
  const s = session.load(id);
  if (s && s.summary) {
    return {
      role: 'system',
      content: `<session_summary>\n（本会话早期内容的压缩摘要，仅作背景参考）\n${s.summary}\n</session_summary>`,
    };
  }
  return null;
}

// Returns { role:'system', content:'<memory>…' } or null when nothing matches.
//
// 同步版：保留原签名（调用方 routes/chat/index.js 不 await）。向量重排需要
// 异步 embed，故拆到 relevantAsync；此处只做 BM25 顺序。
function relevant(query, { topK = config.TOPK_RECALL } = {}) {
  const idx = indexStore.load();
  const docs = indexStore.query(idx, query, { topK });
  return _render(docs);
}

/**
 * 带向量重排的召回（M7）。
 *
 * ⚠️ 原实现把 `embed.embed()`（async）的返回值直接当向量用 —— 拿到的是 Promise，
 * `cosine(Promise, vec)` 恒为 NaN，排序比较器返回 NaN 即"不交换"，
 * 于是"向量重排"实际上从未生效，只是白白多跑一次 embedding 请求。
 * 这里补上 await，并把它独立成 async 函数，避免污染同步调用方。
 */
async function relevantAsync(query, { topK = config.TOPK_RECALL } = {}) {
  const idx = indexStore.load();
  let docs = indexStore.query(idx, query, { topK });
  if (embed.enabled() && docs.length) {
    try {
      const qv = await embed.embed(query);
      if (qv) {
        docs = docs.slice().sort((a, b) => {
          const sa = a.vec ? embed.cosine(qv, a.vec) : -1;
          const sb = b.vec ? embed.cosine(qv, b.vec) : -1;
          return sb - sa;
        });
      }
    } catch { /* embedding 失败 → 退回 BM25 顺序，不影响召回 */ }
  }
  return _render(docs);
}

function _render(docs) {
  if (!docs.length) return null;
  const facts = docs.filter((d) => d.type === 'fact');
  const sessions = docs.filter((d) => d.type === 'session');
  const plans = docs.filter((d) => d.type === 'plan');
  const lines = [];
  if (facts.length) {
    lines.push('【长期事实】');
    for (const f of facts) lines.push(`- ${f.text}`);
  }
  if (sessions.length) {
    lines.push('【相关历史会话】');
    for (const s of sessions) lines.push(`- 《${s.title}》: ${s.text}`);
  }
  if (plans.length) {
    lines.push('【已完成 Plan】');
    for (const p of plans) lines.push(`- 《${p.title}》: ${p.text}`);
  }
  if (!lines.length) return null;
  let block = `<memory>\n${  lines.join('\n')  }\n</memory>`;
  if (block.length > config.MAX_MEMORY_BLOCK_CHARS) {
    block = `${block.slice(0, config.MAX_MEMORY_BLOCK_CHARS)  }\n...</memory>`;
  }
  return { role: 'system', content: block };
}

module.exports = { relevant, relevantAsync, getSummaryBlock };
