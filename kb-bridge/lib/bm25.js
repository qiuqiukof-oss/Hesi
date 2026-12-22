/**
 * KB-Bridge BM25 core.
 *
 * 零依赖 BM25 检索内核，从 Hesi `lib/memory/index-store.js` 提取（MIT, (c) 2026 qiuqiukof-oss）。
 * 中文通过 CJK unigram + bigram 切分，无需分词器即可检索。
 * 保留与上游一致的 k1=1.5 / b=0.75 超参，便于复用同一套评测基线。
 */

'use strict';

// Tokenize: latin words + CJK unigrams/bigrams. Keeps Chinese retrieval usable.
function tokenize(text) {
  if (!text) return [];
  const lower = String(text).toLowerCase();
  const tokens = [];
  const latin = lower.match(/[a-z0-9]+/g);
  if (latin) tokens.push(...latin);
  const cjk = lower.match(/[一-鿿]/g);
  if (cjk) {
    tokens.push(...cjk);
    for (let i = 0; i < cjk.length - 1; i++) tokens.push(cjk[i] + cjk[i + 1]);
  }
  return tokens;
}

// Build a retrievable doc from a raw record. `tf` is the term-frequency map.
function buildDoc({ ref, type, title, text, vec }) {
  const full = `${title || ''}\n${text || ''}`;
  const toks = tokenize(full);
  const tf = Object.create(null);
  for (const t of toks) tf[t] = (tf[t] || 0) + 1;
  const doc = {
    ref,
    type,
    title: title || '',
    text: text || '',
    tokens: toks.length,
    tf,
  };
  if (Array.isArray(vec)) doc.vec = vec; // optional; only when embedding enabled
  return doc;
}

// BM25 over the token-frequency map of each doc.
function query(index, q, { topK = 10, withScore = false } = {}) {
  const docs = index.docs || [];
  if (!docs.length) return [];
  const qTokens = tokenize(q);
  if (!qTokens.length) return [];
  const N = docs.length;
  const df = new Map();
  for (const d of docs) {
    for (const t of Object.keys(d.tf)) {
      if (qTokens.includes(t)) df.set(t, (df.get(t) || 0) + 1);
    }
  }
  const avgdl = N ? docs.reduce((s, d) => s + (d.tokens || 0), 0) / N : 1;
  const k1 = 1.5;
  const b = 0.75;
  const scored = docs
    .map((d) => {
      let score = 0;
      const dl = d.tokens || 0;
      for (const t of qTokens) {
        const f = d.tf[t];
        if (!f) continue;
        const n_t = df.get(t) || 0;
        const idf = Math.log(1 + (N - n_t + 0.5) / (n_t + 0.5));
        score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + b * (dl / avgdl)));
      }
      return { doc: d, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
  return scored.map((x) => (withScore ? { doc: x.doc, score: x.score } : x.doc));
}

module.exports = { tokenize, buildDoc, query };
