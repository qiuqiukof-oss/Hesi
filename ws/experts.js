/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Experts Registry — 把 WorkBuddy 的「专家」变为 Hesi 原生、可选用的角色。
//
// 专家 = 一套可复用的人设（persona）+ 可选声明的「可用技能 / 可接入连接器」。
// 编排时任务通过 expertId 引用某专家，运行时后端把其人设前置进 prompt，
// 并附上其声明的技能/连接器提示，使编排成为一支有身份、有工具边界的专家团。
//
// 存储（方案 §2.1）：
//   - data/experts/catalog.json      builtin + custom（既有，不动）
//   - vendor/experts/imported/*.json 随包分发的 wb-import 专家静态库（每包一文件）
//   - data/experts/imported/*.json   运行时导入的 wb-import 专家（导入脚本写入）
//   - vendor/experts/avatars/{id}.png 随包分发的头像；data/experts/avatars/ 为运行时导入头像
// list()/get() 合并读取以上来源（vendor 静态库 + data 运行时，均只读合并）；
// 进程内缓存 + 2s TTL 失效（导入后 invalidateImported 立即刷新）。
// ============================================================
const fs = require('fs');
const path = require('path');
const { ROLE_CONFIG, ROLES } = require('./digital-employee');
const storage = require('../lib/memory/storage');
const schema = require('./expert-schema');
const { dataPath } = require('../lib/config');

// 静态专家库随包分发在 vendor/experts/（避免放 data/ 下被 Runtime data 忽略、不随 Release 分发）。
// 运行时导入/自定义仍写 data/experts/；读取时两处合并。
const VENDOR_DIR = path.join(__dirname, '..', 'vendor', 'experts');
const DATA_DIR = dataPath('experts');
const CATALOG_PATH = path.join(DATA_DIR, 'catalog.json');
const IMPORTED_DIRS = [
  path.join(VENDOR_DIR, 'imported'),
  path.join(DATA_DIR, 'imported'),
];
const AVATARS_DIRS = [
  path.join(VENDOR_DIR, 'avatars'),
  path.join(DATA_DIR, 'avatars'),
];

// imported 目录缓存 TTL（毫秒）：避免每次请求都全量重读，导入后调用 invalidateImported 强制刷新
const IMPORTED_TTL_MS = 2000;

function loadCatalog() {
  // P1-1: 原子读（损坏回退 .bak）
  const d = storage.readJSON(CATALOG_PATH, null);
  if (!d || !Array.isArray(d.experts)) return { experts: [], ingestedAt: 0 };
  return d;
}

function saveCatalog(catalog) {
  // P1-1: 原子写（temp + rename + .bak 兜底）
  storage.writeJSON(CATALOG_PATH, catalog);
}

// 以 ROLE_CONFIG 为内置专家种子（专家团与数字员工体系同源）。
function builtinExperts() {
  const out = [];
  for (const role of Object.values(ROLES)) {
    const cfg = ROLE_CONFIG[role];
    if (!cfg) continue;
    out.push({
      id: role,
      name: cfg.name || role,
      nameEn: cfg.nameEn || '',
      icon: cfg.icon || '🧑‍💼',
      description: cfg.description || '',
      persona: cfg.persona || '',
      color: cfg.color || '',
      allowedSkills: [],
      allowedConnectors: [],
      source: 'builtin',
    });
  }
  return out;
}

function ingestBuiltin() {
  const byId = {};
  builtinExperts().forEach((e) => { byId[e.id] = e; });
  // 保留已有的自定义专家（source 非 builtin），按 id 合并
  const prev = loadCatalog().experts.filter((e) => e.source && e.source !== 'builtin');
  prev.forEach((e) => { byId[e.id] = e; });
  const catalog = { experts: Object.values(byId), ingestedAt: Date.now() };
  saveCatalog(catalog);
  return catalog;
}

/**
 * 全量读取 vendor/experts/imported + data/experts/imported 下的 *.json，
 * 返回专家记录 + 真专家包短 id 别名。
 * @returns {{experts: object[], aliases: Record<string, string>}}
 */
function loadImported() {
  const experts = [];
  const aliases = {};
  const seenIds = new Set();
  for (const dir of IMPORTED_DIRS) {
    if (!fs.existsSync(dir)) continue;
    const files = storage.listJSON(dir);
    for (const f of files) {
      const d = storage.readJSON(f, null);
      if (!d || !Array.isArray(d.experts)) continue;
      for (const e of d.experts) {
        const norm = schema.normalizeExpertRecord(e);
        if (!norm || !norm.id || seenIds.has(norm.id)) continue;
        seenIds.add(norm.id);
        experts.push(norm);
      }
    }
  }
  // 真专家包短 id 别名：wb:{market}:{package} → 唯一 agent 的完整 id（便于模板 expertId 短写）
  const pkgAgentCount = {};
  experts.forEach((e) => {
    const wb = e.wb || {};
    if (wb.expertType === 'agent' && wb.market && wb.packageName) {
      const key = `${wb.market}|${wb.packageName}`;
      pkgAgentCount[key] = (pkgAgentCount[key] || 0) + 1;
    }
  });
  experts.forEach((e) => {
    const wb = e.wb || {};
    if (wb.expertType === 'agent' && wb.market && wb.packageName) {
      const key = `${wb.market}|${wb.packageName}`;
      if (pkgAgentCount[key] === 1) {
        const shortId = schema.makeShortExpertId(wb.market, wb.packageName);
        if (shortId !== e.id && !aliases[shortId]) aliases[shortId] = e.id;
      }
    }
  });
  return { experts, aliases };
}

class ExpertRegistry {
  constructor() {
    this._catalog = null;
    this._imported = null;
    this._importedLoadedAt = 0;
  }

  _ensure() {
    if (!this._catalog) {
      this._catalog = loadCatalog();
      // 首次使用且为空时自动播种内置专家（best-effort，不抛错）
      if (!this._catalog.experts || this._catalog.experts.length === 0) {
        try { this._catalog = ingestBuiltin(); } catch (e) { /* ignore */ }
      }
    }
    return this._catalog;
  }

  _importedState() {
    const now = Date.now();
    if (this._imported && this._importedLoadedAt && now - this._importedLoadedAt < IMPORTED_TTL_MS) {
      return this._imported;
    }
    this._imported = loadImported();
    this._importedLoadedAt = now;
    return this._imported;
  }

  _importedExperts() {
    return this._importedState().experts;
  }

  _importedAliases() {
    return this._importedState().aliases;
  }

  /**
   * 强制刷新 imported 缓存（导入完成后由路由调用，避免 2s TTL 造成的过期读）。
   */
  invalidateImported() {
    this._imported = null;
    this._importedLoadedAt = 0;
  }

  /**
   * 列出全部专家（catalog + imported 合并）。
   * @param {{source?: string, q?: string}} [filter]
   *   source — 精确匹配 e.source（builtin/custom/wb-import）或 e.wb.market（如 cb_teams_marketplace）
   *   q      — 名称/描述/标签/技能/人设 模糊搜索（人设仅 q 长度 ≥3 时参与，避免噪音）
   * @returns {object[]}
   */
  list(filter = {}) {
    const all = this._ensure().experts.concat(this._importedExperts());
    const { source, q } = filter || {};
    let out = all;
    if (source) {
      const s = String(source).trim();
      if (s) out = out.filter((e) => e.source === s || (e.wb && e.wb.market === s));
    }
    if (q) {
      const query = String(q).toLowerCase().trim();
      if (query) {
        out = out.filter((e) => {
          const hayParts = [e.name, e.nameEn, e.description]
            .concat(Array.isArray(e.allowedSkills) ? e.allowedSkills : [])
            .concat((e.wb && e.wb.tagsZh) || [])
            .concat((e.wb && e.wb.tagsEn) || [])
            .concat((e.wb && e.wb.quickPromptsZh) || []);
          if (query.length >= 3) hayParts.push(e.persona || '');
          const hay = hayParts.filter(Boolean).join(' ').toLowerCase();
          return hay.indexOf(query) !== -1;
        });
      }
    }
    return out;
  }

  /**
   * 获取单个专家（支持真专家包短 id 别名）。
   * @param {string} id
   * @returns {object|null}
   */
  get(id) {
    if (!id) return null;
    const catalogHit = this._ensure().experts.find((e) => e.id === id);
    if (catalogHit) return catalogHit;
    const imported = this._importedExperts();
    const hit = imported.find((e) => e.id === id);
    if (hit) return hit;
    const aliasTarget = this._importedAliases()[id];
    if (aliasTarget) return imported.find((e) => e.id === aliasTarget) || null;
    return null;
  }

  getPersona(id) {
    const e = this.get(id);
    return e ? e.persona : null;
  }

  reingest() {
    this._catalog = ingestBuiltin();
    return this._catalog;
  }

  addExpert(expert) {
    if (!expert || !expert.id || !expert.name) throw new Error('id and name required');
    const cat = this._ensure();
    // 规范化允许的技能/连接器为数组
    const norm = {
      id: String(expert.id),
      name: expert.name,
      nameEn: expert.nameEn || '',
      icon: expert.icon || '🧑‍💼',
      description: expert.description || '',
      persona: expert.persona || '',
      color: expert.color || '',
      allowedSkills: Array.isArray(expert.allowedSkills) ? expert.allowedSkills : [],
      allowedConnectors: Array.isArray(expert.allowedConnectors) ? expert.allowedConnectors : [],
      source: 'custom',
    };
    const idx = cat.experts.findIndex((e) => e.id === norm.id);
    if (idx >= 0) cat.experts[idx] = norm;
    else cat.experts.push(norm);
    saveCatalog(cat);
    return norm;
  }

  /**
   * 返回专家头像文件的绝对路径；无头像返回 null。
   * @param {string} id
   * @returns {string|null}
   */
  avatarPath(id) {
    if (!id) return null;
    for (const dir of AVATARS_DIRS) {
      const file = path.join(dir, `${schema.sanitizeFileId(id)}.png`);
      if (storage.exists(file)) return file;
    }
    return null;
  }
}

module.exports = new ExpertRegistry();
