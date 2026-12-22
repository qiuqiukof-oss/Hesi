/**
 * KB-Bridge 检索引擎：聚合「行业知识包(packs/) + 本地目录源(sources/local)」，
 * 构建 BM25 内存索引，提供 search / fetch / sync / status。
 *
 * 零依赖；索引为纯内存 + data/index.json 元信息持久化（不落全量文档，避免大文件）。
 * 同步采用「全量重扫」以保证正确性，适合中小语料；轮询 60s 由 server 触发。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { buildDoc } = require('./bm25');
const { scanAll } = require('./scanner');
const { scanLocal } = require('./local-scanner');
const { collectSynonyms, expandQuery } = require('./enhance');

class Engine {
  constructor(opts = {}) {
    this.packsDir = opts.packsDir;
    this.sourcesDir = opts.sourcesDir;
    this.dataDir = opts.dataDir;
    this.index = { docs: [], packs: [], builtAt: null, docCount: 0, packCount: 0 };
    this.synonyms = [];
  }

  async buildIndex() {
    const packs = scanAll(this.packsDir);
    const docs = [];
    const meta = [];
    for (const p of packs) {
      meta.push(p.meta);
      for (const d of [...p.docs, ...p.faqs]) {
        const bd = buildDoc(d);
        bd.packId = d.packId;
        bd.packName = d.packName;
        bd.scale = d.scale;
        bd.source = d.source || null;
        docs.push(bd);
      }
    }
    const local = await scanLocal(this.sourcesDir);
    for (const d of local) {
      const bd = buildDoc(d);
      bd.packId = 'local';
      bd.packName = '本地知识源';
      bd.scale = null;
      bd.source = d.source || null;
      docs.push(bd);
    }
    this.synonyms = collectSynonyms(packs, this.packsDir);
    this.index = {
      docs,
      packs: meta,
      builtAt: new Date().toISOString(),
      docCount: docs.length,
      packCount: meta.length,
    };
    this._persist();
    return this.index;
  }

  _persist() {
    if (!this.dataDir) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(this.dataDir, 'index.json'),
        JSON.stringify(
          { builtAt: this.index.builtAt, docCount: this.index.docCount, packCount: this.index.packCount },
          null,
          2,
        ),
        'utf8',
      );
    } catch {
      /* 持久化失败不致命 */
    }
  }

  /**
   * BM25 检索 + 同义词改写 + 按包/规模过滤。
   * @returns {Array<{score,ref,packId,packName,scale,type,title,text,source}>}
   */
  search(q, { topK = 5, packId = null, scale = null, expand = true } = {}) {
    const queryText = expand ? expandQuery(q, this.synonyms) : q;
    const { query } = require('./bm25');
    let res = query(this.index, queryText, { topK: topK * 4, withScore: true });
    if (scale) res = res.filter((r) => r.doc.scale === scale);
    if (packId) res = res.filter((r) => r.doc.packId === packId);
    return res.slice(0, topK).map((r) => ({
      score: Number(r.score.toFixed(4)),
      ref: r.doc.ref,
      packId: r.doc.packId,
      packName: r.doc.packName,
      scale: r.doc.scale,
      type: r.doc.type,
      title: r.doc.title,
      text: r.doc.text,
      source: r.doc.source || null,
    }));
  }

  /** 按 ref 取单条完整内容（出处定位到块）。 */
  fetch(ref) {
    const d = this.index.docs.find((x) => x.ref === ref);
    if (!d) return null;
    return {
      ref: d.ref,
      title: d.title,
      text: d.text,
      source: d.source || null,
      packId: d.packId,
      packName: d.packName,
    };
  }

  status() {
    return {
      docs: this.index.docCount,
      packCount: this.index.packCount,
      builtAt: this.index.builtAt,
      lastSync: this.index.builtAt,
      embedEnabled: false,
      packs: this.index.packs.map((p) => ({
        id: p.id,
        version: p.version,
        name: p.name,
        scale: p.scale,
        industry: p.industry || null,
      })),
    };
  }

  /** 重新扫描并重建索引（增量同步入口）。 */
  async sync() {
    return this.buildIndex();
  }
}

module.exports = { Engine };
