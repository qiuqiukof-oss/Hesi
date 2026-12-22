/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Skill Loader — parse WorkBuddy SKILL.md into a normalized
// skill record. Also scans the local connector cache for
// bundled SKILL.md files so Hesi can ingest them natively.
//
// SKILL.md format (observed in WorkBuddy connector cache):
//   ---
//   name: agentkey
//   description_zh: ...
//   description_en: "..."   (values may be quoted)
//   version: "1.11.0"
//   author: "Chainbase Labs"
//   ---
//   # AgentKey
//   ... body (instructions) ...
// ============================================================
const fs = require('fs');
const path = require('path');
const os = require('os');

const WB_CACHE = path.join(os.homedir(), '.workbuddy', 'connectors-marketplace', 'connectors');
// Vendored connector-bundled skills live INSIDE the Hesi project tree
// (vendor/connectors/<id>/skills/), so they are available without WorkBuddy.
const VENDOR_CONNECTORS = path.join(__dirname, '..', 'vendor', 'connectors');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'bin', '.git', '__pycache__']);

// Minimal frontmatter parser — handles `key: value` with optional
// double/single quotes, plus `tools:` list items (`- name` lines).
function parseFrontmatter(raw) {
  const meta = {};
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!m) return meta;
  let listKey = null;
  for (const line of m[1].split('\n')) {
    const trimmed = line.trim();
    if (/^-\s+/.test(trimmed) && listKey) {
      // 列表项追加到当前 list key
      let item = trimmed.replace(/^-\s+/, '').trim();
      if ((item.startsWith('"') && item.endsWith('"')) || (item.startsWith("'") && item.endsWith("'"))) item = item.slice(1, -1);
      meta[listKey].push(item);
      continue;
    }
    listKey = null;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) {
      meta[key] = val;
      // 空值视为列表开始（下一行 `- item` 归入）
      if (val === '' || val === '[]') { meta[key] = []; listKey = key; }
    }
  }
  return meta;
}

/**
 * skill 可声明的工具护栏：场景包（SKILL）通过 frontmatter `tools:` 声明
 * 需要解锁的工具集。仅允许声明「业务只读/建草稿」类前缀；危险工具
 * （命令执行/文件系统/终端等）一律拒绝（fail-closed），防恶意 SKILL
 * 借白名单机制解锁敏感能力。
 */
const ALLOWED_SKILL_TOOL_PREFIXES = ['inventory_', 'kb_'];
const DENIED_SKILL_TOOL_PREFIXES = ['exec_', 'terminal', 'shell', 'fs_', 'file_', 'git_', 'npm_', 'browser_', 'workspace_', 'download_'];

/** 过滤 skill 声明的工具集：仅保留可声明池内的名称。 */
function sanitizeSkillTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools
    .map((t) => String(t).trim())
    .filter((t) => {
      if (!t) return false;
      if (DENIED_SKILL_TOOL_PREFIXES.some((p) => t.startsWith(p))) return false;
      return ALLOWED_SKILL_TOOL_PREFIXES.some((p) => t.startsWith(p));
    });
}

function parseSkillMd(content, fallbackId, fallbackCategory) {
  const meta = parseFrontmatter(content);
  const body = content.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '').trim();
  const id = (meta.name || fallbackId || 'skill').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  const description = meta.description_zh || meta.description || meta.description_en || '';
  return {
    id,
    name: meta.name || fallbackId || id,
    description,
    descriptionEn: meta.description_en || meta.description || '',
    version: meta.version || '',
    author: meta.author || '',
    category: fallbackCategory || '技能',
    body,
    // 场景包工具白名单声明：经护栏过滤（仅业务前缀可声明），随 catalog 持久化，
    // chat 命中该 skill 时解锁对应 AI 工具（feature-flags 关闭的入口也可用）。
    tools: sanitizeSkillTools(meta.tools),
    // 触发词（检索增强）：场景包声明高频业务词（补货/缺货等），registry 纳入
    // BM25 索引 text，提高中文检索命中率。
    keywords: Array.isArray(meta.keywords) ? meta.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
    source: 'workbuddy-cache',
  };
}

// Scan vendored + WB-cached connectors for bundled SKILL.md files.
// Vendor wins on skill-id collision so the in-project copy is authoritative.
function scanConnectorCacheSkills() {  const out = [];
  const seen = new Set();
  const bases = [VENDOR_CONNECTORS, WB_CACHE].filter((b) => fs.existsSync(b));
  for (const base of bases) {
    let dirs = [];
    try { dirs = fs.readdirSync(base); } catch (e) { continue; }
    for (const dir of dirs) {
      const skillsDir = path.join(base, dir, 'skills');
      if (!fs.existsSync(skillsDir)) continue;
      // connector category (for grouping)
      let category = dir;
      const metaPath = path.join(base, dir, 'connector-meta.json');
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
          category = meta.category || dir;
        } catch (e) { /* ignore */ }
      }
      // Recursively collect every .md under skills/ (vendored connectors may
      // nest skills in sub-directories, e.g. feishu/lark-*/ or notion/.../reference/).
      const mdFiles = [];
      (function walk(d, depth) {
        if (depth > 6) return;
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
        for (const e of entries) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, depth + 1); }
          else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) mdFiles.push(p);
        }
      })(skillsDir, 0);
      for (const fpath of mdFiles) {
        const content = fs.readFileSync(fpath, 'utf-8');
        const rel = path.relative(skillsDir, fpath).replace(/\\/g, '/').replace(/\.md$/i, '');
        const skill = parseSkillMd(content, `${dir}-${rel}`, category);
        if (seen.has(skill.id)) continue; // vendor wins
        seen.add(skill.id);
        skill.connectorId = dir;
        out.push(skill);
      }
    }
  }
  return out;
}

// ──────────────────────────────────────────────
// Scan builtin skills directory (Hesi 原生技能，skills/builtin/)。
// 识别两种形态（2026-08-05）：
//   1. 扁平 .md（历史形态）：builtin/code-review.md → id=code-review
//   2. 目录形态（WorkBuddy 约定）：builtin/<dir>/SKILL.md → id=<dir>，
//      子目录递归（深度 ≤6，跳过 SKIP_DIRS），目录内非 SKILL.md 忽略
//      （references/ scripts/ 等附件不单独成 skill）。
// 顶层 .md 先入 seen，与目录 SKILL.md 撞 id 时顶层优先（显式优先）。
// ──────────────────────────────────────────────
function scanBuiltinSkills(builtinDir) {
  const out = [];
  if (!fs.existsSync(builtinDir)) return out;
  const seen = new Set();

  function push(content, fallbackId) {
    const s = parseSkillMd(content, fallbackId, '内置');
    s.source = 'builtin';
    if (!s.id || seen.has(s.id)) return;
    seen.add(s.id);
    out.push(s);
  }

  // 1. 扁平 .md（顶层）
  for (const f of fs.readdirSync(builtinDir)) {
    if (!f.endsWith('.md')) continue;
    const full = path.join(builtinDir, f);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isFile()) continue;
    push(fs.readFileSync(full, 'utf-8'), path.basename(f, '.md'));
  }

  // 2. 目录形态：递归找 SKILL.md（大小写宽容），id=父目录名
  (function walk(d, depth) {
    if (depth > 6) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase() === 'skill.md') {
        push(fs.readFileSync(p, 'utf-8'), path.basename(d));
      }
    }
  })(builtinDir, 0);

  return out;
}

module.exports = { parseFrontmatter, parseSkillMd, scanConnectorCacheSkills, scanBuiltinSkills, sanitizeSkillTools };
