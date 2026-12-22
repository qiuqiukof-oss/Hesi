/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 内容工作区（Workspace）节点注册表 —— P0 基座
//
// 与 lib/workspace.js（AI 的工作目录 cwd）解耦：本模块管理**用户自管的内容
// 节点**（table / doc / deck），存储归 Hesi 管，路径从 HESI_DATA_DIR 读，
// 缺省回退 data/workspace/。不含任何 UI / 路由 / LLM 依赖。
//
// 节点类型：
//   - table：复用 lib/table-store（Bitable），ref = tableId
//   - doc  ：Markdown 文件，ref = docs/<id>.md
//   - deck ：结构化幻灯片 JSON，ref = decks/<id>.json（编辑器在 P5）
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const storage = require('./memory/storage');
const tableStore = require('./table-store');
const { buildDoc, query } = require('./memory/index-store');
const embed = require('./memory/embed');
const { dataPath } = require('./config');

function baseDir() {
  // G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
  const base = dataPath('workspace');
  storage.ensureDir(base);
  return base;
}

function nodesFile() { return path.join(baseDir(), 'nodes.json'); }
function docDir() { const d = path.join(baseDir(), 'docs'); storage.ensureDir(d); return d; }
function deckDir() { const d = path.join(baseDir(), 'decks'); storage.ensureDir(d); return d; }
function versionsDir() { const d = path.join(baseDir(), 'versions'); storage.ensureDir(d); return d; }

// 内容版本历史（P2）：writeContent 写前快照，保留最近 MAX_VERSIONS 版，可回滚。
// 存 data/workspace/versions/<nodeId>.json：{ versions: [{ ts, content }] }（旧→新）。
const MAX_VERSIONS = 20;

function versionsPath(id) { return path.join(versionsDir(), `${path.basename(id)}.json`); }

function listVersions(id) {
  try {
    const raw = storage.readJSON(versionsPath(id), null);
    const arr = (raw && Array.isArray(raw.versions) && raw.versions) || [];
    return arr.map((v) => ({
      ts: v.ts,
      preview: String(v.content || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    }));
  } catch { return []; }
}

function restoreVersion(id, ts) {
  try {
    const raw = storage.readJSON(versionsPath(id), null);
    const arr = (raw && Array.isArray(raw.versions) && raw.versions) || [];
    const v = arr.find((x) => x.ts === ts) || arr[Number(ts)] || null;
    if (!v) return false;
    return !!writeContent(id, v.content);
  } catch { return false; }
}

// 写前快照：与最新一版内容相同则不重复入版；超上限丢最旧
function pushVersion(id, content) {
  try {
    const raw = storage.readJSON(versionsPath(id), null);
    const arr = (raw && Array.isArray(raw.versions) && raw.versions) || [];
    if (arr.length && arr[arr.length - 1].content === content) return;
    arr.push({ ts: Date.now(), content });
    if (arr.length > MAX_VERSIONS) arr.splice(0, arr.length - MAX_VERSIONS);
    storage.writeJSON(versionsPath(id), { versions: arr });
  } catch { /* 版本快照失败不阻断保存 */ }
}

function readNodes() {
  try { return storage.readJSON(nodesFile(), []) || []; } catch { return []; }
}
function writeNodes(arr) { storage.writeJSON(nodesFile(), arr); }

const KINDS = ['table', 'doc', 'deck'];
function defaultName(kind) {
  return kind === 'table' ? '未命名表格' : kind === 'doc' ? '未命名文档' : '未命名幻灯片';
}

// ref 白名单校验（纵深防御）：ref 最终会被 path.join(baseDir(), ref) 用于
// 读写/删除，因此只允许本工作区内的安全相对路径——
//   docs/<uuid>.md / decks/<uuid>.json（doc/deck 节点）
//   纯 uuid 串（Bitable tableId）
// 严禁 ..、绝对路径、盘符、反斜杠等任何越界可能。
const SAFE_REF_RE = /^(?:docs\/[0-9a-zA-Z-]+\.md|decks\/[0-9a-zA-Z-]+\.json|[0-9a-zA-Z-]{8,64})$/;
function isSafeRef(ref) {
  return (
    typeof ref === 'string' &&
    ref.length > 0 &&
    ref.length <= 200 &&
    !ref.includes('..') &&
    SAFE_REF_RE.test(ref)
  );
}

function listNodes() {
  return readNodes().sort((a, b) => b.updatedAt - a.updatedAt);
}

function getNode(id) { return readNodes().find((n) => n.id === id) || null; }

function createNode({ kind, name, ref } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`invalid kind: ${kind}`);
  const id = uuidv4();
  const node = {
    id,
    kind,
    name: String(name || defaultName(kind)).trim() || defaultName(kind),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
    ref: null,
    realtime: false,
    vec: null,
  };
  if (kind === 'table') {
    // 显式传入 ref（来自已有 Bitable）时直接复用，不再新建表格
    if (ref) node.ref = ref;
    else { const t = tableStore.createTable({ name: node.name }); node.ref = t.id; }
  } else if (kind === 'doc') {
    node.ref = `docs/${id}.md`;
    fs.writeFileSync(path.join(docDir(), `${id}.md`), '', 'utf-8');
  } else if (kind === 'deck') {
    node.ref = `decks/${id}.json`;
    fs.writeFileSync(
      path.join(deckDir(), `${id}.json`),
      JSON.stringify({ title: node.name, slides: [] }, null, 2),
      'utf-8'
    );
  }
  const all = readNodes();
  all.push(node);
  writeNodes(all);
  return node;
}

// 把一个已存在的外部对象（如 Bitable）登记为工作区节点，便于开启实时协作 /
// 出现在工作区列表。已存在则直接返回，避免重复登记。
function registerRefNode({ ref, kind = 'table', name } = {}) {
  if (!isSafeRef(ref)) throw new Error('invalid ref: must be docs/<id>.md, decks/<id>.json or a plain table id');
  const existing = findByRef(ref);
  if (existing) return existing;
  return createNode({ kind, name: name || defaultName(kind), ref });
}

function renameNode(id, name) {
  const all = readNodes();
  const n = all.find((x) => x.id === id);
  if (!n) return null;
  n.name = String(name || '').trim() || n.name;
  n.updatedAt = Date.now();
  writeNodes(all);
  return n;
}

function deleteNode(id) {
  const all = readNodes();
  const n = all.find((x) => x.id === id);
  if (!n) return false;
  try {
    if (n.kind === 'table' && n.ref) tableStore.deleteTable(n.ref);
    else if (n.ref && isSafeRef(n.ref)) fs.unlinkSync(path.join(baseDir(), n.ref));
  } catch (e) {
    /* best-effort：清不掉也不阻断节点注销 */
  }
  writeNodes(all.filter((x) => x.id !== id));
  return true;
}

// 更新节点元信息（rename + realtime 开关 + 可选 vec）。其余字段不动。
function updateNodeMeta(id, patch = {}) {
  const all = readNodes();
  const n = all.find((x) => x.id === id);
  if (!n) return null;
  if (typeof patch.name === 'string' && patch.name.trim()) n.name = patch.name.trim();
  if (typeof patch.realtime === 'boolean') n.realtime = patch.realtime;
  // vec 只在显式传数组时更新（reindex 流程写入）；其余情况不变
  if (Array.isArray(patch.vec)) n.vec = patch.vec;
  n.updatedAt = Date.now();
  writeNodes(all);
  return n;
}

// 按 ref 反查节点（表格/文档/幻灯片都能定位到 nodeId，实时同步用）
function findByRef(ref) {
  return readNodes().find((n) => n.ref === ref) || null;
}

// ============================================================
// P3 · 知识库（L1 BM25 + L2 向量重排）
// ============================================================

// 构建一篇 doc 的 BM25 文档（带 vec 时一并附带，供 L2 重排）
function _docToBM25(n) {
  const c = readContent(n.id);
  if (c == null) return null;
  const d = buildDoc({ ref: n.id, type: 'ws-doc', title: n.name, text: c });
  if (Array.isArray(n.vec)) d.vec = n.vec;
  return d;
}

/**
 * 搜索我的笔记。L1 永远走 BM25；当 semantic=true 且 embedding 可用时，
 * 用查询向量对已建 vec 的文档做余弦重排（无 vec 的文档保持 BM25 顺序）。
 * @param {string} q
 * @param {{topK?:number, offset?:number, semantic?:boolean}} [opts] — topK 每页条数、offset 偏移
 * @returns {Array<{id:string,name:string,snippet:string,score:number}>}
 */
function searchNotes(q, { topK = 10, offset = 0, semantic = false } = {}) {
  const query_ = String(q || '').trim();
  if (!query_) return [];
  const docs = [];
  for (const n of listNodes()) {
    if (n.kind !== 'doc') continue;
    const d = _docToBM25(n);
    if (d) docs.push({ node: n, doc: d });
  }
  if (!docs.length) return [];
  const idx = { docs: docs.map((x) => x.doc) };
  const hits = query(idx, query_, { topK: docs.length, withScore: true });
  let ranked = hits.map((d) => {
    const n = docs.find((x) => x.doc.ref === d.doc.ref).node;
    return { id: n.id, name: n.name, snippet: makeSnippet(d.doc.text || '', query_), score: d.score || 0 };
  });
  // L2：向量重排（仅当 embedding 可用且命中文档带 vec）
  if (semantic && embed.enabled && embed.enabled()) {
    const qv = embed.embed(query_);
    const scored = ranked.map((r) => {
      const d = docs.find((x) => x.doc.ref === r.id).doc;
      const s = d.vec ? embed.cosine(qv, d.vec) : -1;
      return { r, s };
    });
    const anyVec = scored.some((x) => x.s >= 0);
    if (anyVec) {
      ranked = scored
        .sort((a, b) => (b.s >= 0 ? b.s : -Infinity) - (a.s >= 0 ? a.s : -Infinity))
        .map((x) => x.r);
    }
  }
  return ranked.slice(offset, offset + topK);
}

function makeSnippet(text, q) {
  const plain = String(text || '').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  const i = plain.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return plain.slice(0, 120);
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + plain.slice(start, start + 120);
}

/**
 * 重建向量索引（L2 数据准备）。对每篇 doc 调用 embedding 后端写入 node.vec。
 * 无 embedding 端点时全部 skipped，返回统计。绝不让单篇失败阻断整体。
 * @returns {{indexed:number, skipped:number, enabled:boolean}}
 */
async function reindexVectors() {
  const enabled = !!(process.env.HESI_EMBED_URL && process.env.OPENAI_API_KEY);
  let indexed = 0;
  let skipped = 0;
  if (!enabled) return { indexed, skipped, enabled };
  for (const n of listNodes()) {
    if (n.kind !== 'doc') continue;
    const c = readContent(n.id);
    if (c == null) { skipped++; continue; }
    try {
      const v = await embed.embed(c);
      if (v) { updateNodeMeta(n.id, { vec: v }); indexed++; }
      else skipped++;
    } catch { skipped++; }
  }
  return { indexed, skipped, enabled };
}

function embeddingEnabled() {
  return !!(process.env.HESI_EMBED_URL && process.env.OPENAI_API_KEY) || (embed.enabled && embed.enabled());
}

// ── 内容读写（doc=md 文本，deck=json 文本）──
function readContent(id) {
  const n = getNode(id);
  if (!n || !n.ref || !isSafeRef(n.ref)) return null;
  try { return fs.readFileSync(path.join(baseDir(), n.ref), 'utf-8'); } catch { return null; }
}

function writeContent(id, content, baseVersion) {
  return storage.withLock(`ws-node:${  id}`, () => {
    const all = readNodes();
    const n = all.find((a) => a.id === id);
    if (!n || !n.ref || !isSafeRef(n.ref)) return false;
    // 乐观锁：调用方传了 baseVersion 且不匹配当前版本 → 冲突，拒绝静默覆盖
    if (baseVersion != null && n.version !== baseVersion) {
      let cur = '';
      try { cur = fs.readFileSync(path.join(baseDir(), n.ref), 'utf-8'); } catch { /* ignore */ }
      return { conflict: true, current: cur };
    }
    pushVersion(id, String(content || '')); // 写前快照（版本历史/回滚用）
    fs.writeFileSync(path.join(baseDir(), n.ref), String(content || ''), 'utf-8');
    n.updatedAt = Date.now();
    n.version = (n.version || 1) + 1;
    writeNodes(all);
    return { version: n.version };
  });
}

// ── deck（结构化幻灯片 JSON）读写 ──
function readDeck(id) {
  const n = getNode(id);
  if (!n || n.kind !== 'deck' || !isSafeRef(n.ref)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(baseDir(), n.ref), 'utf-8')); }
  catch { return { title: n.name, slides: [] }; }
}

function writeDeck(id, deck) {
  const n = getNode(id);
  if (!n || n.kind !== 'deck' || !isSafeRef(n.ref)) return false;
  fs.writeFileSync(path.join(baseDir(), n.ref), JSON.stringify(deck, null, 2), 'utf-8');
  const all = readNodes();
  const x = all.find((a) => a.id === id);
  if (x) { x.updatedAt = Date.now(); if (deck && deck.title) x.name = deck.title; writeNodes(all); }
  return true;
}

// ============================================================
// P1/P2 · Obsidian 式链接 / 标签 / 关系图
// ============================================================

// 去掉围栏代码块 ```...``` 与行内代码 `...`，避免误把代码里的 [[ ]] / # 当链接/标签
function stripCode(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

// [[名称]] 或 [[名称|别名]]；返回 { raw, target, alias }
const WIKILINK_RE = /\[\[([^\]\|]+?)(?:\|([^\]]+?))?\]\]/g;
function extractWikiLinks(content) {
  const out = [];
  const clean = stripCode(content);
  let m;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(clean)) !== null) {
    out.push({ raw: m[0], target: m[1].trim(), alias: (m[2] || '').trim() });
  }
  return out;
}

// #标签（unicode 词，# 后紧跟字母/数字，不抓 Markdown 标题 "# 标题" 因含空格）
const TAG_RE = /(?:^|[\s(（，。、，])#([\p{L}\p{N}_-]{1,50})/gu;
function extractTags(content) {
  const out = new Set();
  const clean = stripCode(content);
  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(clean)) !== null) {
    const t = m[1].trim();
    if (t) out.add(t);
  }
  return Array.from(out);
}

// 构建 name(小写) → nodeId 映射
function _nameMap() {
  const map = new Map();
  listNodes().forEach((n) => map.set(n.name.toLowerCase(), n.id));
  return map;
}

// 某节点的出链 + 入链（反向链接）
function getNodeLinks(id) {
  const target = getNode(id);
  if (!target) return { out: [], back: [] };
  const nm = _nameMap();
  const out = [];
  const back = [];
  const myContent = readContent(id);
  if (myContent != null) {
    for (const l of extractWikiLinks(myContent)) {
      out.push({ raw: l.raw, target: l.target, targetId: nm.get(l.target.toLowerCase()) || null });
    }
  }
  for (const n of listNodes()) {
    if (n.id === id || n.kind !== 'doc') continue;
    const c = readContent(n.id);
    if (c == null) continue;
    for (const l of extractWikiLinks(c)) {
      if (nm.get(l.target.toLowerCase()) === id) {
        back.push({ sourceId: n.id, sourceName: n.name, raw: l.raw });
      }
    }
  }
  return { out, back };
}

// 全部标签聚合：tag → [{id, name}]
function getAllTags() {
  const map = {};
  for (const n of listNodes()) {
    if (n.kind !== 'doc') continue;
    const c = readContent(n.id);
    if (c == null) continue;
    for (const t of extractTags(c)) {
      (map[t] = map[t] || []).push({ id: n.id, name: n.name });
    }
  }
  return map;
}

// 关系图：节点 + 去重无向边（按 wikilink 建立）
function getGraph() {
  const all = listNodes();
  const nm = _nameMap();
  const nodes = all.map((n) => ({ id: n.id, name: n.name, kind: n.kind }));
  const edges = [];
  const seen = new Set();
  for (const n of all) {
    if (n.kind !== 'doc') continue;
    const c = readContent(n.id);
    if (c == null) continue;
    for (const l of extractWikiLinks(c)) {
      const tid = nm.get(l.target.toLowerCase());
      if (tid && tid !== n.id) {
        const key = n.id < tid ? `${n.id  }|${  tid}` : `${tid  }|${  n.id}`;
        if (!seen.has(key)) { seen.add(key); edges.push({ from: n.id, to: tid }); }
      }
    }
  }
  return { nodes, edges };
}

module.exports = {
  KINDS,
  listNodes,
  getNode,
  createNode,
  renameNode,
  deleteNode,
  updateNodeMeta,
  registerRefNode,
  findByRef,
  isSafeRef,
  readContent,
  writeContent,
  readDeck,
  writeDeck,
  listVersions,
  restoreVersion,
  extractWikiLinks,
  extractTags,
  getNodeLinks,
  getAllTags,
  getGraph,
  searchNotes,
  reindexVectors,
  embeddingEnabled,
};
