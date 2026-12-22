/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Expert Schema — WorkBuddy 专家/插件包导入的 id 规则、schema 常量与校验工具。
//
// 幂等关键：稳定 id `wb:{market}:{package}:{agent}`，重跑只增不改。
// 存储布局（方案 §2.1）：
//   data/experts/catalog.json                      既有：builtin + custom（不动）
//   data/experts/imported/{market}__{package}.json 新增：wb-import 专家，每包一文件
//   data/experts/avatars/{sanitizedId}.png         新增：导入时复制的头像
//
// 安全边界：本模块只做纯数据规则，不触达文件系统；persona 始终作为文本字符串
// 传递，绝不 eval/require/exec。
// ============================================================
'use strict';

// ── id 规则 ──
// 完整 id 形如 `wb:{market}:{package}:{agent}`；ID_PREFIX 不带尾冒号，
// 由 join(ID_SEPARATOR) 统一拼接，避免产生 `wb::` 双冒号。
const ID_PREFIX = 'wb';
const ID_SEPARATOR = ':';
const SOURCE_WB_IMPORT = 'wb-import';

// ── 支持的市场目录名（与包清单 index.csv 对齐）──
const MARKET_EXPERTS = 'experts';
const MARKET_CB_TEAMS = 'cb_teams_marketplace';
const MARKET_OFFICIAL = 'codebuddy-plugins-official';
const KNOWN_MARKETS = [MARKET_EXPERTS, MARKET_CB_TEAMS, MARKET_OFFICIAL];

// Windows 非法文件名字符（与 lib/memory/storage.js 同一套规则，保证读写一致）
const ILLEGAL_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;

// 技能包 category → emoji 图标（前端卡片兜底；真专家包统一用 🧑‍💼）
const CATEGORY_ICONS = {
  finance: '📈',
  'a-share': '📈',
  engineering: '💻',
  '02-Engineering': '💻',
  '12-IndustryConsultant': '🧑‍🏫',
  design: '🎨',
  productivity: '⚡',
  education: '📚',
  health: '🩺',
  life: '🌿',
  fun: '🎮',
  info: '📰',
  work: '💼',
  study: '📖',
  other: '🧠',
};

/**
 * 把任意 id 规范化为合法文件名（冒号等非法字符替换为下划线）。
 * Windows 上 `wb:{market}:{package}:{agent}` 含冒号，不能直接作文件名。
 * 导入写头像与 ExpertRegistry.avatarPath() 走同一规则，保证可逆一致。
 * @param {string} id
 * @returns {string}
 */
function sanitizeFileId(id) {
  return String(id == null ? '' : id).replace(ILLEGAL_FILE_CHARS, '_');
}

/**
 * 生成稳定专家 id：wb:{market}:{package}:{agentBase}。
 * @param {string} market
 * @param {string} packageName
 * @param {string} agentBase  — agents 文件名去 .md 后缀
 * @returns {string}
 */
function makeExpertId(market, packageName, agentBase) {
  return [ID_PREFIX, market, packageName, agentBase].join(ID_SEPARATOR);
}

/**
 * 生成真专家包短 id 别名：wb:{market}:{package}（仅在其唯一 agent 时使用）。
 * @param {string} market
 * @param {string} packageName
 * @returns {string}
 */
function makeShortExpertId(market, packageName) {
  return [ID_PREFIX, market, packageName].join(ID_SEPARATOR);
}

/**
 * 判断 id 是否属于 wb 导入命名空间（须以 `wb:` 开头）。
 * @param {*} id
 * @returns {boolean}
 */
function isWbExpertId(id) {
  return typeof id === 'string' && id.startsWith(`${ID_PREFIX}${ID_SEPARATOR}`);
}

/**
 * 按 category 选择兜底 emoji 图标（未知分类回退 🧠）。
 * @param {string|null|undefined} category
 * @returns {string}
 */
function iconForCategory(category) {
  if (!category) return '🧠';
  const key = String(category).toLowerCase();
  if (CATEGORY_ICONS[key]) return CATEGORY_ICONS[key];
  // 前缀匹配（如 categoryId "02-Engineering" → 💻）
  for (const k of Object.keys(CATEGORY_ICONS)) {
    if (key.startsWith(k) || k.startsWith(key)) return CATEGORY_ICONS[k];
  }
  return '🧠';
}

/**
 * 规范化一条 wb-import 专家记录：为缺失字段填默认值，保证前端渲染安全。
 * 非法输入返回 null。
 * @param {any} raw
 * @returns {object|null}
 */
function normalizeExpertRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const wb = raw.wb && typeof raw.wb === 'object' ? raw.wb : {};
  const wbNorm = {
    market: wb.market || '',
    packageName: wb.packageName || '',
    packageVersion: wb.packageVersion || '',
    agentFile: wb.agentFile || '',
    agentTools: Array.isArray(wb.agentTools) ? wb.agentTools : [],
    expertType: wb.expertType || 'agent-skill',
    displayNameZh: wb.displayNameZh || '',
    displayNameEn: wb.displayNameEn || '',
    professionZh: wb.professionZh || '',
    professionEn: wb.professionEn || '',
    categoryId: wb.categoryId || '',
    defaultInitPromptZh: wb.defaultInitPromptZh || '',
    defaultInitPromptEn: wb.defaultInitPromptEn || '',
    tagsZh: Array.isArray(wb.tagsZh) ? wb.tagsZh : [],
    tagsEn: Array.isArray(wb.tagsEn) ? wb.tagsEn : [],
    quickPromptsZh: Array.isArray(wb.quickPromptsZh) ? wb.quickPromptsZh : [],
    quickPromptsEn: Array.isArray(wb.quickPromptsEn) ? wb.quickPromptsEn : [],
    packageDesc: wb.packageDesc || '',
    avatarFile: wb.avatarFile || '',
    importedAt: wb.importedAt || 0,
  };
  return {
    id: String(raw.id || ''),
    name: raw.name || raw.id || '',
    nameEn: raw.nameEn || '',
    icon: raw.icon || iconForCategory(wbNorm.categoryId || wbNorm.packageName) || '🧠',
    description: raw.description || '',
    persona: raw.persona || '',
    color: raw.color || '',
    allowedSkills: Array.isArray(raw.allowedSkills) ? raw.allowedSkills : [],
    allowedConnectors: Array.isArray(raw.allowedConnectors) ? raw.allowedConnectors : [],
    source: raw.source || SOURCE_WB_IMPORT,
    wb: wbNorm,
    createdBy: raw.createdBy || 'admin',
    updatedAt: raw.updatedAt || 0,
  };
}

/**
 * 校验一个 imported/*.json 文件的结构（{experts:[...]}）。
 * @param {any} obj
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateImportedExpertFile(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['文件内容不是对象'] };
  if (!Array.isArray(obj.experts)) return { ok: false, errors: ['缺少 experts 数组'] };
  const ids = new Set();
  obj.experts.forEach((e, i) => {
    if (!e || typeof e !== 'object') { errors.push(`experts[${i}] 不是对象`); return; }
    if (!e.id || !e.name) errors.push(`experts[${i}] 缺少 id/name`);
    if (ids.has(e.id)) errors.push(`experts[${i}] id 重复: ${e.id}`);
    ids.add(e.id);
    if (!isWbExpertId(e.id)) errors.push(`experts[${i}] id 非 wb: 前缀: ${e.id}`);
  });
  return { ok: errors.length === 0, errors };
}

/**
 * imported 文件名（含 .json 后缀）。
 * @param {string} market
 * @param {string} packageName
 * @returns {string}
 */
function importedFileName(market, packageName) {
  return `${market}__${packageName}.json`;
}

module.exports = {
  ID_PREFIX,
  ID_SEPARATOR,
  SOURCE_WB_IMPORT,
  MARKET_EXPERTS,
  MARKET_CB_TEAMS,
  MARKET_OFFICIAL,
  KNOWN_MARKETS,
  CATEGORY_ICONS,
  sanitizeFileId,
  makeExpertId,
  makeShortExpertId,
  isWbExpertId,
  iconForCategory,
  normalizeExpertRecord,
  validateImportedExpertFile,
  importedFileName,
};
