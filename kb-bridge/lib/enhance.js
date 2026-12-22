/**
 * KB-Bridge 行业检索增强（差异化核心）。
 * 同义词扩展：命中某组同义词时，把组内其它词并入查询 token（同义词也算命中，不改打分权重）。
 * 查询模板 / category boost 由引擎在检索期结合，这里只负责同义词改写。
 */

'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 收集所有知识包的同义词表。
 * @param {Array} packs scanAll 产出的包元信息数组（含 .id）
 * @param {string} packsDir
 */
function collectSynonyms(packs, packsDir) {
  const out = [];
  for (const p of packs || []) {
    const id = p.meta?.id ?? p.id;
    if (!id) continue;
    const sp = path.join(packsDir, id, 'synonyms.json');
    if (!fs.existsSync(sp)) continue;
    try {
      const arr = JSON.parse(fs.readFileSync(sp, 'utf8'));
      if (Array.isArray(arr)) out.push(...arr);
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

/**
 * 同义词改写查询串。
 * @param {string} q 原始查询
 * @param {Array} synonyms 同义词组 [{ canonical, terms[] }]
 */
function expandQuery(q, synonyms) {
  if (!q || !Array.isArray(synonyms) || !synonyms.length) return q;
  let expanded = q;
  const seen = new Set(q.toLowerCase().split(/\s+/));
  for (const s of synonyms) {
    const group = [s.canonical, ...(s.terms || [])].map((t) => String(t).toLowerCase()).filter(Boolean);
    const matched = group.some((t) => seen.has(t) || q.toLowerCase().includes(t));
    if (!matched) continue;
    for (const t of group) {
      if (!seen.has(t)) {
        expanded += ` ${t}`;
        seen.add(t);
      }
    }
  }
  return expanded;
}

module.exports = { collectSynonyms, expandQuery };
