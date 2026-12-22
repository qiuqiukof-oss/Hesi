/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Workspace file index — lets the AI "know" the files in the
// current global workspace after the user switches directories.
//
// Design notes (see .workbuddy/workspace-reingest-plan.md):
//   - Default OFF. Enable with HESI_WORKSPACE_INDEX=1.
//   - Reuses the zero-dependency BM25 scorer from
//     lib/memory/index-store (tokenize / buildDoc / query) — no
//     reimplementation.
//   - Index is persisted to data/workspace-index.json (data/ is
//     gitignored, never committed).
//   - All limits / ignore rules come from process.env — no hardcoded
//     paths or directory names.
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { buildDoc, query } = require('./memory/index-store');
const { getWorkspace } = require('./workspace');
const { dataPath } = require('./config');

const INDEX_FILE = dataPath('workspace-index.json');

// ── env-driven config (no hardcoded defaults beyond safe fallbacks) ──
const isEnabled = () => process.env.HESI_WORKSPACE_INDEX === '1';
const maxFiles = () => parseInt(process.env.HESI_WORKSPACE_INDEX_MAX_FILES || '2000', 10) || 2000;
const maxBytes = () => parseInt(process.env.HESI_WORKSPACE_INDEX_MAX_BYTES || '524288', 10) || 524288;

// How many chars of a file we keep in the index (retrieval text) and
// how many we inject into the AI context per hit.
const INDEX_TEXT_CHARS = 2000;
const INJECT_TEXT_CHARS = 600;

// Baseline directories to skip (mirrors existing ignore conventions:
// node_modules / .git / .workbuddy / data). These are base names so
// nested occurrences are also skipped.
const BASE_IGNORE = new Set(['node_modules', '.git', '.workbuddy', 'data']);

function ignoreSet() {
  const extra = (process.env.HESI_WORKSPACE_INDEX_IGNORE || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...BASE_IGNORE, ...extra]);
}

// Text-file extension whitelist. Binary formats are skipped entirely.
// Dotfiles are matched only when explicitly whitelisted (e.g. .env, .gitignore).
const TEXT_EXT = new Set([
  '.md', '.txt', '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.py', '.go', '.java', '.c', '.cpp', '.cc', '.h', '.hpp',
  '.cs', '.rb', '.php', '.rs', '.swift', '.kt', '.kts',
  '.csv', '.yml', '.yaml', '.html', '.htm', '.css', '.scss', '.less',
  '.log', '.sh', '.bash', '.zsh', '.bat', '.ps1', '.xml', '.toml', '.ini', '.cfg',
  '.sql', '.r', '.scala', '.lua', '.vim', '.gitignore', '.dockerignore',
  '.env', '.conf', '.properties', '.gradle', '.tf', '.lock',
]);

function isTextFile(name) {
  const lower = name.toLowerCase();
  if (lower.startsWith('.')) return TEXT_EXT.has(lower); // dotfile
  return TEXT_EXT.has(path.extname(lower));
}

function walk(dir, ignore, out, cap, byteCap) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return; // unreadable directory — skip
  }
  for (const e of entries) {
    if (out.length >= cap) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (ignore.has(e.name)) continue;
      walk(full, ignore, out, cap, byteCap);
    } else if (e.isFile()) {
      if (!isTextFile(e.name)) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.size === 0) continue;
        const buf = fs.readFileSync(full);
        const slice = buf.slice(0, byteCap).toString('utf-8');
        const rel = path.relative(getWorkspace(), full) || e.name;
        const doc = buildDoc({
          ref: full,
          type: 'workspace-file',
          title: rel,
          text: slice.slice(0, INDEX_TEXT_CHARS),
        });
        doc.rel = rel;
        doc.truncated = stat.size > byteCap;
        out.push(doc);
      } catch (e) {
        /* unreadable file — skip */
      }
    }
  }
}

function persist(idx) {
  try {
    const dir = path.dirname(INDEX_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(INDEX_FILE, JSON.stringify(idx), 'utf-8');
    _updateCache(idx);
  } catch (e) {
    console.warn('[workspace-index] persist failed (non-fatal):', e && e.message);
  }
}

// In-memory cache keyed by file mtime — avoids re-parsing a multi-MB index
// JSON (2000 files → several MB of tf maps) on every chat request.
let _cache = { mtimeMs: 0, idx: null, exists: false };

function _updateCache(idx) {
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(INDEX_FILE).mtimeMs; } catch (e) { /* ignore */ }
  _cache = { mtimeMs, idx, exists: !!idx };
}

function loadIndex() {
  try {
    const st = fs.statSync(INDEX_FILE);
    if (_cache.exists && st.mtimeMs === _cache.mtimeMs) return _cache.idx;
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf-8'));
    _cache = { mtimeMs: st.mtimeMs, idx, exists: true };
    return idx;
  } catch (e) {
    _cache = { mtimeMs: 0, idx: null, exists: false };
    return null;
  }
}

function isStale(idx) {
  if (!idx || typeof idx.workspace !== 'string') return true;
  // 归一化比较，避免 Windows 下 `H:/Hesi` 与 `H:\Hesi` 被判为不一致。
  try {
    return path.resolve(idx.workspace) !== path.resolve(getWorkspace());
  } catch (e) {
    return true;
  }
}

/**
 * Build (or rebuild) the workspace file index.
 * @param {string} [workspaceDir] - defaults to current getWorkspace()
 * @returns {{workspace:string, builtAt:number, files:number, docs:Array}} index
 */
function buildIndex(workspaceDir) {
  const ws = workspaceDir || getWorkspace();
  const ignore = ignoreSet();
  const docs = [];
  walk(ws, ignore, docs, maxFiles(), maxBytes());
  const idx = { workspace: ws, builtAt: Date.now(), files: docs.length, docs };
  persist(idx);
  return idx;
}

/**
 * Retrieve top-K relevant files for a query string.
 * Returns [] when disabled, no index, or index is stale for current workspace.
 * @param {string} q
 * @param {number} [topK]
 * @returns {Array<{rel:string, ref:string, text:string, truncated?:boolean}>}
 */
function queryWorkspaceFiles(q, topK = 3) {
  if (!isEnabled()) return [];
  const idx = loadIndex();
  if (!idx || !Array.isArray(idx.docs) || idx.docs.length === 0) {
    // 索引缺失（首次启用 / 启动未预热）→ 异步自愈，下次请求即生效。
    rebuildAsync();
    return [];
  }
  if (isStale(idx)) {
    // 工作区已变更但索引未跟上 → 异步重建，自愈。
    rebuildAsync();
    return [];
  }
  const hits = query({ docs: idx.docs }, q, { topK });
  return hits.map((d) => ({
    rel: d.rel || d.title || d.ref,
    ref: d.ref,
    text: (d.text || '').slice(0, INJECT_TEXT_CHARS),
    truncated: !!d.truncated,
  }));
}

function getStatus() {
  const idx = loadIndex();
  return {
    enabled: isEnabled(),
    workspace: getWorkspace(),
    indexWorkspace: idx ? idx.workspace : null,
    builtAt: idx ? idx.builtAt : null,
    files: idx ? idx.files : 0,
    stale: idx ? isStale(idx) : null,
  };
}

let _rebuilding = false;
/**
 * Rebuild synchronously (returns a promise resolving to the new index or null).
 * Best-effort: failures are logged, never thrown to the caller.
 */
function rebuild(workspaceDir) {
  if (!isEnabled()) return Promise.resolve(null);
  if (_rebuilding) return Promise.resolve(null);
  _rebuilding = true;
  try {
    const idx = buildIndex(workspaceDir || getWorkspace());
    console.log(`[workspace-index] rebuilt: ${idx.files} files @ ${idx.workspace}`);
    return Promise.resolve(idx);
  } catch (e) {
    console.warn('[workspace-index] rebuild failed (non-fatal):', e && e.message);
    return Promise.resolve(null);
  } finally {
    _rebuilding = false;
  }
}

/** Fire-and-forget rebuild — never rejects. Safe to call from setWorkspace. */
function rebuildAsync(workspaceDir) {
  Promise.resolve()
    .then(() => rebuild(workspaceDir))
    .catch((e) => console.warn('[workspace-index] async rebuild error:', e && e.message));
}

module.exports = {
  isEnabled,
  buildIndex,
  loadIndex,
  queryWorkspaceFiles,
  getStatus,
  rebuild,
  rebuildAsync,
};
