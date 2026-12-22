/**
 * KB-Bridge scanner: 扫描 packs/ 目录下所有知识包，解析 pack.json + docs/*.md + faq.json，
 * 产出带「包归属」的原始记录，供 indexer 构建检索索引。
 */

'use strict';

const fs = require('fs');
const path = require('path');

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// 支持文档头部的可选 YAML front-matter：
//   ---
//   title: 员工手册
//   ---
function splitFrontMatter(raw, fallbackTitle) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (m) {
    const fm = m[1];
    const titleLine = fm.split('\n').find((l) => /^title\s*:/.test(l));
    const title = titleLine
      ? titleLine.replace(/^title\s*:\s*/, '').trim().replace(/^["']|["']$/g, '')
      : fallbackTitle;
    return { title, body: raw.slice(m[0].length) };
  }
  return { title: fallbackTitle, body: raw };
}

function listPacks(packsDir) {
  if (!fs.existsSync(packsDir)) return [];
  return fs
    .readdirSync(packsDir)
    .filter((n) => fs.statSync(path.join(packsDir, n)).isDirectory());
}

function scanPack(packDir) {
  const meta = readJson(path.join(packDir, 'pack.json'));
  const docsDir = path.join(packDir, 'docs');
  const docs = [];
  if (fs.existsSync(docsDir)) {
    for (const f of fs.readdirSync(docsDir).sort()) {
      if (!f.endsWith('.md')) continue;
      const raw = fs.readFileSync(path.join(docsDir, f), 'utf8');
      const { title, body } = splitFrontMatter(raw, f.replace(/\.md$/, ''));
      docs.push({
        ref: `${meta.id}::${f}`,
        type: 'doc',
        title,
        text: body,
        packId: meta.id,
        packName: meta.name,
        scale: meta.scale,
        source: f,
      });
    }
  }
  let faqs = [];
  const faqPath = path.join(packDir, 'faq.json');
  if (fs.existsSync(faqPath)) {
    const fj = readJson(faqPath);
    const arr = fj.faqs || fj.items || [];
    faqs = arr.map((q, i) => ({
      ref: `${meta.id}::faq:${i}`,
      type: 'faq',
      title: q.question,
      text: q.answer,
      packId: meta.id,
      packName: meta.name,
      scale: meta.scale,
    }));
  }
  return { meta, docs, faqs };
}

function scanAll(packsDir) {
  return listPacks(packsDir)
    .map((id) => {
      try {
        return scanPack(path.join(packsDir, id));
      } catch (e) {
        // 单个包损坏（缺 pack.json / JSON 非法）不应拖垮整个索引构建：
        // 跳过它并告警，其余包照常加载（支撑「丢文件夹即生效」的健壮性承诺）。
        console.warn(`[kb-bridge:scanner] 跳过无法解析的知识包「${id}」：${e.message}`);
        return null;
      }
    })
    .filter(Boolean);
}

module.exports = { listPacks, scanPack, scanAll, splitFrontMatter, readJson };
