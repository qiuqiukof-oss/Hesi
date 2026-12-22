/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Skills Registry — singleton holding ingested WorkBuddy
// skills as a native, queryable part of Hesi.
//
// Skills are ingested from the local WorkBuddy connector cache
// (connectors/*/skills/SKILL.md) plus any built-in skills in
// skills/builtin/. Persisted to data/skills/catalog.json so
// they survive restarts and are independently editable.
// ============================================================
const fs = require('fs');
const path = require('path');
const { parseSkillMd, scanConnectorCacheSkills, scanBuiltinSkills } = require('./loader');
// v0.3.1 M4: reuse the zero-dependency BM25 scorer from lib/memory for
// on-demand skill retrieval. Vector reranking slots in later (M6/M7) via
// the reserved `vec` field on each doc — same pattern as index-store.
const indexStore = require('../lib/memory/index-store');
const embed = require('../lib/memory/embed');
const storage = require('../lib/memory/storage');
const { dataPath } = require('../lib/config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const DATA_DIR = dataPath('skills');
const CATALOG_PATH = path.join(DATA_DIR, 'catalog.json');
// 用户覆盖（停用/删除）独立持久化：reingest 重建 catalog 时不会冲掉用户操作。
//   disabled: { "<skillId>": true }  停用（不注入 AI）
//   deleted:  { "<skillId>": true }  删除（reingest 后不复活）
const OVERRIDES_PATH = path.join(DATA_DIR, 'overrides.json');
const BUILTIN_DIR = path.join(__dirname, 'builtin');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadOverrides() {
  // P1-1: 原子读（损坏回退 .bak）
  const d = storage.readJSON(OVERRIDES_PATH, null);
  if (!d) return { disabled: {}, deleted: {} };
  return {
    disabled: (d && typeof d.disabled === 'object' && d.disabled) || {},
    deleted: (d && typeof d.deleted === 'object' && d.deleted) || {},
  };
}

function saveOverrides(overrides) {
  // P1-1: 原子写（temp + rename + .bak 兜底）
  storage.writeJSON(OVERRIDES_PATH, overrides);
}

// 应用用户覆盖：剔除已删除、标记停用；默认 enabled:true。
function applyOverrides(skills, overrides) {
  return skills
    .filter((s) => !overrides.deleted[s.id])
    .map((s) => ({ ...s, enabled: !overrides.disabled[s.id] }));
}

function loadCatalog() {
  // P1-1: 原子读（损坏回退 .bak）
  const d = storage.readJSON(CATALOG_PATH, null);
  if (!d || !Array.isArray(d.skills)) return { skills: [], ingestedAt: 0 };
  return d;
}

function saveCatalog(catalog) {
  // P1-1: 原子写（temp + rename + .bak 兜底）
  storage.writeJSON(CATALOG_PATH, catalog);
}

function ingestFromCache() {
  // 保留用户通过 POST /api/skills 添加的自定义 skill（source==='custom'）：
  // reingest 重建 catalog 时避免把它们冲掉（2026-08-04 修复）。
  const prev = loadCatalog();
  const prevCustom = (prev.skills || []).filter((s) => s.source === 'custom');
  const skills = scanConnectorCacheSkills();
  const byId = {};
  skills.forEach((s) => { byId[s.id] = s; });
  // Merge built-in skills (override cache with Hesi-native ones if same id)。
  // scanBuiltinSkills 递归识别目录形态（<dir>/SKILL.md）与扁平 .md。
  for (const s of scanBuiltinSkills(BUILTIN_DIR)) {
    byId[s.id] = s;
  }
  // 自定义 skill 后塞入 → 同 id 时覆盖官方（与 addSkill 语义一致）
  prevCustom.forEach((s) => { byId[s.id] = s; });
  const catalog = { skills: Object.values(byId), ingestedAt: Date.now() };
  saveCatalog(catalog);
  return catalog;
}

class SkillRegistry {
  constructor() {
    this._catalog = null;
    this._overrides = null;
  }

  _ensure() {
    if (!this._catalog) {
      this._catalog = loadCatalog();
      // Auto-ingest on first use if empty (best-effort; never crash).
      if (!this._catalog.skills || this._catalog.skills.length === 0) {
        try { this._catalog = ingestFromCache(); } catch (e) { /* ignore */ }
      }
      this._overrides = loadOverrides();
      this._applyOverrides();
    }
    return this._catalog;
  }

  // 把用户覆盖（停用/删除）落到内存 catalog；每次覆盖变更后调用。
  _applyOverrides() {
    if (!this._catalog || !this._overrides) return;
    this._catalog.skills = applyOverrides(this._catalog.skills, this._overrides);
    this._searchIndex = null; // invalidate M4 search index
  }

  list() {
    return this._ensure().skills;
  }

  get(id) {
    return this._ensure().skills.find((s) => s.id === id) || null;
  }

  getBody(id) {
    const s = this.get(id);
    return s ? s.body : null;
  }

  categories() {
    const set = new Set();
    this.list().forEach((s) => set.add(s.category || '技能'));
    return [...set];
  }

  reingest() {
    this._catalog = ingestFromCache();
    if (!this._overrides) this._overrides = loadOverrides();
    this._applyOverrides();
    return this._catalog;
  }

  // ── 用户覆盖操作（2026-08-04）：停用 / 恢复 / 删除 ──
  toggleSkill(id, enabled) {
    this._ensure();
    if (!this.get(id)) return { ok: false, error: 'skill not found' };
    if (enabled) delete this._overrides.disabled[id];
    else this._overrides.disabled[id] = true;
    saveOverrides(this._overrides);
    this._applyOverrides();
    return { ok: true, skill: this.get(id) };
  }

  removeSkill(id) {
    this._ensure();
    if (!this.get(id)) return { ok: false, error: 'skill not found' };
    this._overrides.deleted[id] = true;
    delete this._overrides.disabled[id];
    saveOverrides(this._overrides);
    this._applyOverrides();
    return { ok: true };
  }

  // v0.3.1 B1：embed 启用时对 BM25 top-10 做余弦重排。
  // index docs carry optional `vec` (set at buildDoc time when embedding enabled)。
  async rerankHits(hits, query, topK) {
    if (!embed.enabled() || !hits.length) return hits.slice(0, topK);
    const qv = await embed.embed(query);
    if (!qv) return hits.slice(0, topK);
    const candidates = hits.slice(0, 10);
    const scored = candidates.map((d) => ({
      doc: d,
      score: d.vec ? embed.cosine(qv, d.vec) : -1,
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((s) => s.doc);
  }

  async search(query, topK = 3, opts = {}) {
    if (!query || typeof query !== 'string') return [];
    // 只检索启用中的 skill（用户停用的不注入 AI，2026-08-04）
    const skills = this.list().filter((s) => s.enabled !== false);
    if (!skills.length) return [];
    if (!this._searchIndex || this._searchIndexSize !== skills.length) {
      this._searchIndex = {
        docs: skills.map((s) => indexStore.buildDoc({
          ref: s.id,
          type: 'skill',
          title: `${s.name || s.id} ${s.category || ''}`,
          text: `${s.description || ''}\n${Array.isArray(s.keywords) ? s.keywords.join(' ') : ''}\n${String(s.body || '').slice(0, 200)}`,
        })),
      };
      this._searchIndexSize = skills.length;
    }
    const hits = indexStore.query(this._searchIndex, query, { topK });
    // v0.3.1 B1：embed 启用时对 BM25 top-10 做余弦重排取 topK
    const reranked = await this.rerankHits(hits, query, topK);
    let scored = reranked
      .map((d, i) => ({ s: this.get(d.ref), rank: i }))
      .filter((x) => x.s);
    // 分类 Chips：命中当前对话模式的 Skill 优先置顶（稳定排序，不动 BM25 相对序）
    // 兼容 "main::sub" 格式——仅取主分类部分匹配（skill.category 为单级 id）。
    if (opts && opts.category) {
      const cat = String(opts.category).split('::')[0];
      scored = scored
        .map((x) => ({ s: x.s, rank: (x.s.category || '') === cat ? x.rank - 1000 : x.rank }))
        .sort((a, b) => a.rank - b.rank)
        .map((x) => x.s);
    }
    // 统一解包为 skill 对象（有 category 时已是对象；无 category 时仍是 {s,rank}）
    return scored.map((x) => (x && x.s ? x.s : x)).slice(0, topK);
  }

  addSkill(skill) {
    const cat = this._ensure();
    const idx = cat.skills.findIndex((s) => s.id === skill.id);
    if (idx >= 0) cat.skills[idx] = skill;
    else cat.skills.push(skill);
    saveCatalog(cat);
    this._searchIndex = null; // invalidate M4 search index
    return skill;
  }
}

module.exports = new SkillRegistry();
