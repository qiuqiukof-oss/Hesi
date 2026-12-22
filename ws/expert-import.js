/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Expert Importer — 扫描 WorkBuddy 专家/插件包市场，解析 plugin.json + agents/*.md，
// 生成 Hesi 原生专家记录，幂等写入 data/experts/imported/ 并复制头像。
//
// 安全边界（方案 §6）：
//   - agents/*.md 只作文本 persona 存字符串，永不 eval/require/exec；
//   - skills 不自动挂载为工具，allowedSkills 仅作展示性提示；
//   - 只读市场目录、写 data/experts/，不触碰 kb-bridge/、vendor/。
//
// 幂等：id = wb:{market}:{package}:{agent}，重跑只增不改；--force 覆盖变更记录。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const storage = require('../lib/memory/storage');
const schema = require('./expert-schema');
const { dataPath } = require('../lib/config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const DATA_DIR = dataPath('experts');
const IMPORTED_DIR = path.join(DATA_DIR, 'imported');
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const MARKET_DIR_FILE = path.join(DATA_DIR, '.market-dir.json');

// 随包分发的静态专家库（vendor/experts/，只读）：市场摘要统计「已导入」时一并计入。
const VENDOR_IMPORTED_DIR = path.join(__dirname, '..', 'vendor', 'experts', 'imported');

// 已导入包文件名的并集（vendor 静态库 + data 运行时导入），供摘要统计。
function importedFileNames() {
  const names = new Set();
  for (const dir of [VENDOR_IMPORTED_DIR, IMPORTED_DIR]) {
    if (!fs.existsSync(dir)) continue;
    try {
      storage.listJSON(dir).forEach((f) => names.add(path.basename(f, '.json')));
    } catch { /* ignore */ }
  }
  return names;
}

// 导入者身份（写入 createdBy；可被环境变量覆盖，默认 admin）
const IMPORTER_USER = process.env.HESI_IMPORT_USER || 'admin';

// ──────────────────────────────────────────────
// 目录扫描
// ──────────────────────────────────────────────

function shouldSkipDir(name) {
  if (name === 'node_modules' || name === 'vendor') return true;
  // 跳过其它隐藏目录，但保留 .codebuddy-plugin（市场包的清单目录）
  if (name.startsWith('.') && name !== '.codebuddy-plugin') return true;
  return false;
}

function walkForPluginJson(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (shouldSkipDir(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkForPluginJson(full, out);
    } else if (ent.name === 'plugin.json' && path.basename(path.dirname(full)) === '.codebuddy-plugin') {
      out.push(full);
    }
  }
}

/**
 * 扫描市场根目录下所有包。
 * @param {string} rootDir — 市场根（如 .../cb_teams_marketplace 的上级）
 * @returns {Array<{market:string, packageName:string, packageDir:string, pluginPath:string}>}
 */
function scanPackages(rootDir) {
  if (!rootDir) throw new Error('缺少市场目录');
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`市场目录不存在或不是目录: ${root}`);
  }
  const pluginJsonPaths = [];
  walkForPluginJson(root, pluginJsonPaths);
  const pkgs = [];
  for (const p of pluginJsonPaths.sort()) {
    // .../{pkg}/.codebuddy-plugin/plugin.json → 包目录在上一级
    const pkgDir = path.dirname(path.dirname(p));
    const rel = path.relative(root, pkgDir);
    const segs = rel.split(path.sep);
    const market = segs[0] || '';
    const packageName = path.basename(pkgDir);
    pkgs.push({ market, packageName, packageDir: pkgDir, pluginPath: p });
  }
  return pkgs;
}

// ──────────────────────────────────────────────
// plugin.json 解析
// ──────────────────────────────────────────────

const str = (v, dflt) => (v == null ? dflt : String(v));
const zh = (o) => (o && typeof o === 'object' && o.zh ? String(o.zh) : '');
const en = (o) => (o && typeof o === 'object' && o.en ? String(o.en) : '');

/**
 * 解析包 plugin.json 为规范化元数据（解析失败返回 {_parseError}）。
 * @param {{market:string, packageName:string, packageDir:string, pluginPath:string}} pkg
 * @returns {object}
 */
function parsePluginJson(pkg) {
  const raw = storage.readFile(pkg.pluginPath, '');
  if (!raw.trim()) {
    return { name: pkg.packageName, version: '', description: '', author: '', keywords: [], category: '', agents: [], expertType: null, agentName: '', displayName: { zh: '', en: '' }, profession: { zh: '', en: '' }, displayDescription: { zh: '', en: '' }, avatar: '', categoryId: '', defaultInitPrompt: { zh: '', en: '' }, tagsZh: [], tagsEn: [], quickPromptsZh: [], quickPromptsEn: [], skills: [] };
  }
  let data;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (e) {
    return { _parseError: `plugin.json 解析失败: ${e.message}` };
  }
  if (!data || typeof data !== 'object') return { _parseError: 'plugin.json 不是对象' };
  const arrStr = (v) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : []);
  const tagsZh = Array.isArray(data.tags) ? data.tags.map((t) => (t && typeof t === 'object' ? zh(t) : String(t))).filter(Boolean) : [];
  const tagsEn = Array.isArray(data.tags) ? data.tags.map((t) => (t && typeof t === 'object' ? en(t) : '')).filter(Boolean) : [];
  const quickPromptsZh = Array.isArray(data.quickPrompts) ? data.quickPrompts.map(zh).filter(Boolean) : [];
  const quickPromptsEn = Array.isArray(data.quickPrompts) ? data.quickPrompts.map(en).filter(Boolean) : [];
  return {
    name: str(data.name, pkg.packageName),
    version: str(data.version, ''),
    description: str(data.description, ''),
    author: typeof data.author === 'string' ? data.author : (data.author && data.author.name ? str(data.author.name) : ''),
    keywords: arrStr(data.keywords),
    category: str(data.category, ''),
    agents: Array.isArray(data.agents) ? data.agents.map(String) : [],
    expertType: data.expertType ? String(data.expertType) : null,
    agentName: str(data.agentName, ''),
    displayName: { zh: zh(data.displayName), en: en(data.displayName) },
    profession: { zh: zh(data.profession), en: en(data.profession) },
    displayDescription: { zh: zh(data.displayDescription), en: en(data.displayDescription) },
    avatar: str(data.avatar, ''),
    categoryId: str(data.categoryId, ''),
    defaultInitPrompt: { zh: zh(data.defaultInitPrompt), en: en(data.defaultInitPrompt) },
    tagsZh,
    tagsEn,
    quickPromptsZh,
    quickPromptsEn,
    skills: Array.isArray(data.skills) ? data.skills.map(String) : [],
  };
}

// ──────────────────────────────────────────────
// agents/*.md 解析（frontmatter + 正文 = persona）
// ──────────────────────────────────────────────

function splitFrontmatter(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') return { frontmatter: '', body: text };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end === -1) return { frontmatter: '', body: text };
  const body = lines.slice(end + 1).join('\n').replace(/^\s*\n/, '');
  return { frontmatter: lines.slice(1, end).join('\n'), body };
}

/**
 * 极简 YAML frontmatter 解析（零依赖）。
 * 支持：key: value、引号字符串、`>-`/`|` 块标量、`[a, b]` 数组、逗号分隔。
 * @param {string} fm
 * @returns {Record<string, any>}
 */
function parseFrontmatter(fm) {
  const meta = {};
  const lines = fm.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) {
      i += 1;
      continue;
    }
    const key = m[1];
    let val = m[2].trim();
    if (val === '' || val === '|' || val === '|-' || val === '>' || val === '>-') {
      // 块标量：收集后续缩进行（直到非缩进或空）
      const block = [];
      i += 1;
      while (i < lines.length && /^\s+/.test(lines[i]) && lines[i].trim() !== '') {
        block.push(lines[i].replace(/^\s+/, ''));
        i += 1;
      }
      meta[key] = (val.startsWith('|') ? block.join('\n') : block.join(' ')).trim();
      continue;
    }
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1).replace(/\\"/g, '"');
    } else if (val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1).replace(/''/g, "'");
    } else if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    }
    meta[key] = val;
    i += 1;
  }
  return meta;
}

/**
 * 解析单个 agent md：frontmatter（name/description/tools/color）+ 正文 = persona。
 * @param {string} filePath
 * @returns {{name:string, description:string, tools:string[], color:string, persona:string}}
 */
function parseAgentMd(filePath) {
  const text = storage.readFile(filePath, '');
  const { frontmatter, body } = splitFrontmatter(text);
  const meta = parseFrontmatter(frontmatter);
  const tools = String(meta.tools || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    name: String(meta.name || path.basename(filePath, '.md')),
    description: String(meta.description || ''),
    tools,
    color: String(meta.color || ''),
    persona: body,
  };
}

// ──────────────────────────────────────────────
// 记录构建
// ──────────────────────────────────────────────

/**
 * 收集包声明的可用技能名（plugin.json skills 基名 + pkgDir/skills/* 目录名）。
 * 仅作展示性提示，不自动挂载。
 * @param {string} pkgDir
 * @param {string[]} pluginSkillPaths
 * @returns {string[]}
 */
function collectPackageSkillNames(pkgDir, pluginSkillPaths) {
  const names = new Set();
  (pluginSkillPaths || []).forEach((p) => {
    const base = path.basename(String(p));
    if (base && base !== 'skills') names.add(base);
  });
  const skillsDir = path.join(pkgDir, 'skills');
  if (fs.existsSync(skillsDir)) {
    try {
      fs.readdirSync(skillsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .forEach((d) => names.add(d.name));
    } catch { /* ignore */ }
  }
  return Array.from(names).sort();
}

/**
 * 解析包的 agent 文件列表。
 * 真专家包（expertType=agent）：按 plugin.json agents[] 引用展开；
 * 其余技能包：展开 agents/*.md。
 * @param {{market:string, packageName:string, packageDir:string, pluginPath:string}} pkg
 * @param {object} meta
 * @returns {string[]}
 */
function resolveAgentFiles(pkg, meta) {
  const out = [];
  if (meta.expertType === 'agent' && Array.isArray(meta.agents) && meta.agents.length > 0) {
    for (const rel of meta.agents) {
      const f = path.resolve(pkg.packageDir, String(rel));
      if (f.toLowerCase().endsWith('.md') && fs.existsSync(f) && fs.statSync(f).isFile()) out.push(f);
    }
  } else {
    const agentsDir = path.join(pkg.packageDir, 'agents');
    if (fs.existsSync(agentsDir)) {
      try {
        fs.readdirSync(agentsDir)
          .filter((f) => f.toLowerCase().endsWith('.md'))
          .sort()
          .forEach((f) => out.push(path.join(agentsDir, f)));
      } catch { /* ignore */ }
    }
  }
  return out.sort();
}

/**
 * 从包元数据 + agent 定义构建专家记录列表。
 * @param {{market:string, packageName:string, packageDir:string, pluginPath:string}} pkg
 * @param {object} meta
 * @param {Array<{name:string, description:string, tools:string[], color:string, persona:string, file:string, relFile:string}>} agentDefs
 * @returns {object[]}
 */
function buildExpertRecords(pkg, meta, agentDefs) {
  const isExpert = meta.expertType === 'agent';
  const pkgSkillNames = collectPackageSkillNames(pkg.packageDir, meta.skills);
  const now = Date.now();
  const records = [];
  for (const def of agentDefs) {
    const agentBase = path.basename(def.file).replace(/\.md$/i, '');
    const id = schema.makeExpertId(pkg.market, pkg.packageName, agentBase);
    let name = def.name;
    let nameEn = def.name;
    let description = meta.description || def.description;
    if (isExpert) {
      name = meta.displayName.zh || meta.displayName.en || def.name;
      nameEn = meta.displayName.en || meta.displayName.zh || def.name;
      description = meta.displayDescription.zh || meta.displayDescription.en || meta.description || def.description;
    } else {
      // 技能包 agent：优先从中文描述提取「名称短语」（如 "晨间策略简报：..." → "晨间策略简报"）
      const nameMatch = String(def.description || '').match(/^([\u4e00-\u9fa5A-Za-z0-9·\-（）()]{2,16})[:：]/);
      if (nameMatch) name = nameMatch[1];
      nameEn = def.name;
      if (!meta.description) description = def.description;
    }
    const wb = {
      market: pkg.market,
      packageName: pkg.packageName,
      packageVersion: meta.version,
      agentFile: def.relFile,
      agentTools: def.tools,
      expertType: isExpert ? 'agent' : 'agent-skill',
      displayNameZh: isExpert ? meta.displayName.zh : '',
      displayNameEn: isExpert ? meta.displayName.en : '',
      professionZh: isExpert ? meta.profession.zh : '',
      professionEn: isExpert ? meta.profession.en : '',
      categoryId: isExpert ? meta.categoryId : meta.category,
      defaultInitPromptZh: isExpert ? meta.defaultInitPrompt.zh : '',
      defaultInitPromptEn: isExpert ? meta.defaultInitPrompt.en : '',
      tagsZh: meta.tagsZh,
      tagsEn: meta.tagsEn,
      quickPromptsZh: isExpert ? meta.quickPromptsZh : [],
      quickPromptsEn: isExpert ? meta.quickPromptsEn : [],
      packageDesc: meta.description,
      avatarFile: meta.avatar,
      importedAt: now,
    };
    records.push({
      id,
      name,
      nameEn,
      icon: isExpert ? '🧑‍💼' : schema.iconForCategory(meta.category || meta.categoryId),
      description,
      persona: def.persona,
      color: def.color || '',
      allowedSkills: pkgSkillNames,
      allowedConnectors: [],
      source: schema.SOURCE_WB_IMPORT,
      wb,
      createdBy: IMPORTER_USER,
      updatedAt: now,
    });
  }
  return records;
}

// ──────────────────────────────────────────────
// 幂等写盘 + 头像复制
// ──────────────────────────────────────────────

function stripTime(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const r = { ...rec };
  delete r.updatedAt;
  if (r.wb && typeof r.wb === 'object') {
    r.wb = { ...r.wb };
    delete r.wb.importedAt;
  }
  return r;
}

function recordSignature(rec) {
  try {
    return JSON.stringify(stripTime(rec));
  } catch {
    return '';
  }
}

/**
 * 幂等写单包文件（data/experts/imported/{market}__{package}.json）。
 * @param {{market:string, packageName:string}} pkg
 * @param {object[]} records
 * @param {{dryRun?:boolean, force?:boolean}} opts
 * @returns {{added:number, updated:number, skipped:number}}
 */
function writePackageFile(pkg, records, opts = {}) {
  const target = path.join(IMPORTED_DIR, schema.importedFileName(pkg.market, pkg.packageName));
  const existing = storage.readJSON(target, null);
  const existingById = new Map();
  if (existing && Array.isArray(existing.experts)) {
    existing.experts.forEach((e) => {
      if (e && e.id) existingById.set(e.id, e);
    });
  }
  const nextRecords = [];
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const rec of records) {
    const prev = existingById.get(rec.id);
    if (!prev) {
      added += 1;
      nextRecords.push(rec);
    } else if (recordSignature(prev) === recordSignature(rec)) {
      skipped += 1;
      nextRecords.push(prev);
    } else if (opts.force) {
      updated += 1;
      nextRecords.push(rec);
    } else {
      skipped += 1;
      nextRecords.push(prev);
    }
  }
  // 保留历史已导入、但本次扫描不再出现的记录（防误删，符合「重跑只增不改」）
  for (const prev of existingById.values()) {
    if (!records.some((r) => r.id === prev.id)) nextRecords.push(prev);
  }
  if (!opts.dryRun) {
    storage.ensureDir(IMPORTED_DIR);
    storage.writeJSON(target, { experts: nextRecords, importedAt: Date.now() });
  }
  return { added, updated, skipped };
}

/**
 * 复制包头像到 data/experts/avatars/{sanitizedId}.png（每 agent 一份）。
 * @param {{market:string, packageName:string, packageDir:string}} pkg
 * @param {object} meta
 * @param {object[]} records
 * @param {{dryRun?:boolean}} opts
 * @returns {{copied:number, skipped:number}}
 */
function copyPackageAvatar(pkg, meta, records, opts = {}) {
  if (!meta.avatar) return { copied: 0, skipped: 0 };
  const src = path.join(pkg.packageDir, meta.avatar);
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return { copied: 0, skipped: 1 };
  let copied = 0;
  const seenDst = new Set();
  for (const rec of records) {
    const dst = path.join(AVATARS_DIR, `${schema.sanitizeFileId(rec.id)}.png`);
    if (seenDst.has(dst)) continue;
    seenDst.add(dst);
    if (storage.exists(dst)) continue;
    if (opts.dryRun) {
      copied += 1;
      continue;
    }
    try {
      storage.ensureDir(AVATARS_DIR);
      fs.copyFileSync(src, dst);
      copied += 1;
    } catch { /* 单个头像失败不阻断导入 */ }
  }
  return { copied, skipped: 0 };
}

// ──────────────────────────────────────────────
// 市场目录解析 / 持久化（路由 summary/import 用）
// ──────────────────────────────────────────────

/**
 * 解析市场根目录：优先环境变量 HESI_EXPERT_MARKET_DIR，其次上次成功导入的目录。
 * @returns {string|null}
 */
function resolveMarketDir() {
  const envDir = (process.env.HESI_EXPERT_MARKET_DIR || '').trim();
  if (envDir && fs.existsSync(envDir)) return path.resolve(envDir);
  const saved = storage.readJSON(MARKET_DIR_FILE, null);
  if (saved && saved.dir && fs.existsSync(saved.dir)) return path.resolve(saved.dir);
  return null;
}

/**
 * 持久化最近一次成功导入的市场目录（供路由 summary/import 复用）。
 * @param {string} dir
 */
function persistMarketDir(dir) {
  try {
    storage.ensureDir(DATA_DIR);
    storage.writeJSON(MARKET_DIR_FILE, { dir: path.resolve(dir), updatedAt: Date.now() });
  } catch { /* ignore */ }
}

// ──────────────────────────────────────────────
// 市场摘要（GET /api/expert-market/summary 用）
// ──────────────────────────────────────────────

/**
 * 构建市场摘要：包/agent/导入状态统计。
 * @param {string} dir
 * @returns {object}
 */
function buildMarketSummary(dir) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`市场目录不存在或不是目录: ${root}`);
  }
  const pkgs = scanPackages(root);
  const importedSet = importedFileNames();
  const markets = {};
  const noAgentPackages = [];
  const expertPackages = [];
  let totalAgents = 0;
  for (const pkg of pkgs) {
    const meta = parsePluginJson(pkg);
    const agentCount = meta._parseError ? 0 : resolveAgentFiles(pkg, meta).length;
    totalAgents += agentCount;
    const fileKey = schema.importedFileName(pkg.market, pkg.packageName).replace(/\.json$/, '');
    const imported = importedSet.has(fileKey);
    if (!markets[pkg.market]) markets[pkg.market] = { market: pkg.market, packages: 0, imported: 0, agents: 0 };
    markets[pkg.market].packages += 1;
    markets[pkg.market].agents += agentCount;
    if (imported) markets[pkg.market].imported += 1;
    if (agentCount === 0) noAgentPackages.push({ market: pkg.market, packageName: pkg.packageName });
    if (meta.expertType === 'agent') {
      expertPackages.push({ market: pkg.market, packageName: pkg.packageName, name: meta.displayName.zh || meta.name });
    }
  }
  let importedExperts = 0;
  for (const dir of [VENDOR_IMPORTED_DIR, IMPORTED_DIR]) {
    if (!fs.existsSync(dir)) continue;
    try {
      storage.listJSON(dir).forEach((f) => {
        const d = storage.readJSON(f, null);
        if (d && Array.isArray(d.experts)) importedExperts += d.experts.length;
      });
    } catch { /* ignore */ }
  }
  return {
    dir: root,
    totalPackages: pkgs.length,
    totalAgents,
    importedExperts,
    markets: Object.values(markets),
    expertPackages,
    noAgentPackages,
  };
}

// ──────────────────────────────────────────────
// 导入入口
// ──────────────────────────────────────────────

/**
 * 执行导入。
 * @param {{dir:string, dryRun?:boolean, force?:boolean, limit?:number}} opts
 * @returns {Promise<object>}
 */
async function importPackages(opts = {}) {
  const dir = opts.dir;
  const dryRun = !!opts.dryRun;
  const force = !!opts.force;
  const limit = opts.limit && Number(opts.limit) > 0 ? Number(opts.limit) : Infinity;
  if (!dir) throw new Error('缺少市场目录（--dir）');
  const root = path.resolve(dir);
  const pkgs = scanPackages(root);
  const report = {
    ok: true,
    dryRun,
    dir: root,
    totalPackages: pkgs.length,
    scannedPackages: 0,
    expertPackages: 0,
    noAgentPackages: 0,
    agentFiles: 0,
    experts: { added: 0, updated: 0, skipped: 0 },
    avatarCopied: 0,
    avatarSkipped: 0,
    parseErrors: [],
    packages: [],
  };
  const scanned = pkgs.slice(0, limit);
  for (const pkg of scanned) {
    const meta = parsePluginJson(pkg);
    if (meta._parseError) {
      report.parseErrors.push(`${pkg.market}/${pkg.packageName}: ${meta._parseError}`);
      continue;
    }
    report.scannedPackages += 1;
    if (meta.expertType === 'agent') report.expertPackages += 1;
    const agentFiles = resolveAgentFiles(pkg, meta);
    if (agentFiles.length === 0) {
      report.noAgentPackages += 1;
      continue;
    }
    const agentDefs = [];
    for (const f of agentFiles) {
      try {
        const def = parseAgentMd(f);
        agentDefs.push({
          ...def,
          file: f,
          relFile: path.relative(pkg.packageDir, f).split(path.sep).join('/'),
        });
      } catch (e) {
        report.parseErrors.push(`${pkg.market}/${pkg.packageName} ${path.basename(f)}: ${e.message}`);
      }
    }
    if (agentDefs.length === 0) {
      report.noAgentPackages += 1;
      continue;
    }
    report.agentFiles += agentDefs.length;
    const records = buildExpertRecords(pkg, meta, agentDefs);
    const written = writePackageFile(pkg, records, { dryRun, force });
    report.experts.added += written.added;
    report.experts.updated += written.updated;
    report.experts.skipped += written.skipped;
    const avatar = copyPackageAvatar(pkg, meta, records, { dryRun });
    report.avatarCopied += avatar.copied;
    report.avatarSkipped += avatar.skipped;
    report.packages.push({
      market: pkg.market,
      packageName: pkg.packageName,
      expertType: meta.expertType || 'skill',
      experts: records.length,
      added: written.added,
      updated: written.updated,
      skipped: written.skipped,
    });
  }
  if (!dryRun) persistMarketDir(root);
  return report;
}

module.exports = {
  DATA_DIR,
  IMPORTED_DIR,
  AVATARS_DIR,
  scanPackages,
  parsePluginJson,
  parseAgentMd,
  resolveAgentFiles,
  collectPackageSkillNames,
  buildExpertRecords,
  importPackages,
  resolveMarketDir,
  persistMarketDir,
  buildMarketSummary,
};
