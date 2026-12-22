/**
 * KB-Bridge 检索评测：基于 qrels.json 计算 Recall@K（M2 验收：top-5 Recall ≥ 0.7）。
 * 运行：node test/eval/recall.js
 */
'use strict';

const path = require('path');
const { Engine } = require('../../lib/engine');

const ROOT = path.join(__dirname, '..', '..');
const qrels = require('./qrels.json');
const topK = qrels.topK || 5;
const THRESHOLD = 0.7;

async function main() {
  const engine = new Engine({
    packsDir: path.join(ROOT, 'packs'),
    sourcesDir: path.join(ROOT, 'sources', 'local'),
    dataDir: path.join(ROOT, 'data'),
  });
  await engine.buildIndex();

  let hit = 0;
  const misses = [];
  for (const item of qrels.qrels) {
    const res = engine.search(item.query, { topK });
    const titles = res.map((r) => r.title);
    const ok = item.relevant.some((rel) => res.some((r) => (r.title + r.text).includes(rel)));
    if (ok) hit++;
    else misses.push({ query: item.query, expected: item.relevant, got: titles.slice(0, 3) });
  }
  const recall = hit / qrels.qrels.length;
  console.log(`Recall@${topK}: ${hit}/${qrels.qrels.length} = ${recall.toFixed(3)}（阈值 ${THRESHOLD}）`);
  if (misses.length) {
    console.log('\n未命中查询：');
    for (const m of misses) {
      console.log(`  - 「${m.query}」 期望含【${m.expected.join('/')}】 实际 TOP3: ${m.got.join(' | ') || '无'}`);
    }
  }
  process.exit(recall >= THRESHOLD ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
