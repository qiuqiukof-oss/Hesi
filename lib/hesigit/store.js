/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * Hesigit 存储层（零原生依赖）。
 *
 * 设计要点（对应方案 v1 第四节）：
 *  - 事件 = JSONL append-only，每 taskId 一个文件，天然分片、易 grep/备份/清理。
 *  - 元数据 = 普通 JSON（与 Hesi data/*.json 范式一致）。
 *  - 大文本字段（stdout/stderr/prompt/...）落盘为 side-file，事件体仅存 ref，避免膨胀。
 *  - 所有写操作 fail-closed：异常一律吞掉，绝不影响宿主（Hesi）运行。
 *  - 受 HESIGIT_ENABLED 开关控制（默认开；设 0/false/off 关闭）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const DATA_DIR = path.join(__dirname, '..', '..', 'data', 'hesigit');
const ARCHIVE_DIR = path.join(DATA_DIR, 'archive');
const KEEP_DAYS = Number(process.env.HESIGIT_KEEP_DAYS) || 10;
const KEEP_MAX = Number(process.env.HESIGIT_KEEP_MAX) || 3000;
const EVENTS_DIR = path.join(DATA_DIR, 'events');
const INDEX_PATH = path.join(DATA_DIR, 'index.json');
const ISSUES_PATH = path.join(DATA_DIR, 'issues.json');
const LABELS_PATH = path.join(DATA_DIR, 'labels.json');
const MILESTONES_PATH = path.join(DATA_DIR, 'milestones.json');
const LESSONS_PATH = path.join(DATA_DIR, 'lessons.json');
const IMPORT_LOG_PATH = path.join(DATA_DIR, 'import-log.json');

function enabled() {
  const v = process.env.HESIGIT_ENABLED;
  if (v === '0' || v === 'false' || v === 'off' || v === 'no') return false;
  return true; // 默认开
}

function safeName(name) {
  // 仅允许安全字符，杜绝路径穿越；超长截断。
  return String(name == null ? 'unknown' : name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160);
}

function ensureDirs() {
  fs.mkdirSync(EVENTS_DIR, { recursive: true });
  if (!fs.existsSync(INDEX_PATH)) {
    try {
      fs.writeFileSync(INDEX_PATH, JSON.stringify({ createdAt: new Date().toISOString(), tasks: {} }, null, 2));
    } catch { /* 占位文件非关键 */ }
  }
  [ISSUES_PATH, LABELS_PATH, MILESTONES_PATH, LESSONS_PATH].forEach((fp) => {
    if (!fs.existsSync(fp)) {
      try {
        fs.writeFileSync(fp, JSON.stringify({ items: [], seq: 0, createdAt: new Date().toISOString() }, null, 2));
      } catch { /* 占位文件非关键 */ }
    }
  });
}

// ---------- 索引缓存（任务元数据，避免列表全目录扫描 + 支持归档标记） ----------
let indexCache = null;
let indexDirty = false;
let flushTimer = null;
let pruneTimer = null;

function loadIndex() {
  if (indexCache) return indexCache;
  try {
    if (fs.existsSync(INDEX_PATH)) {
      const o = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
      if (o.taskMap && !o.tasks) {
        o.tasks = {};
        for (const k of Object.keys(o.taskMap)) o.tasks[k] = o.taskMap[k];
        delete o.taskMap;
      }
      if (!o.tasks) o.tasks = {};
      indexCache = o;
    } else {
      indexCache = { createdAt: new Date().toISOString(), tasks: {} };
    }
  } catch {
    indexCache = { createdAt: new Date().toISOString(), tasks: {} };
  }
  // 历史回补：索引为空但磁盘有事件文件时，扫一次补全（仅首次）
  if (Object.keys(indexCache.tasks).length === 0 && fs.existsSync(EVENTS_DIR)) {
    try {
      for (const f of fs.readdirSync(EVENTS_DIR)) {
        if (!f.endsWith('.jsonl')) continue;
        const taskId = f.slice(0, -'.jsonl'.length);
        const evs = readEvents(taskId, {});
        if (evs.length) indexCache.tasks[taskId] = taskMetaFrom(evs, taskId, false);
      }
      indexDirty = true;
    } catch { /* 回补失败忽略 */ }
  }
  return indexCache;
}

function taskMetaFrom(evs, taskId, archived) {
  const types = [...new Set(evs.map((e) => e.type))];
  let errs = 0;
  for (const e of evs) {
    if (e.type === 'error' || (e.payload && (e.payload.isError || e.payload.ok === false))) errs++;
  }
  return {
    taskId,
    count: evs.length,
    types,
    firstTs: evs[0] && evs[0].ts,
    lastTs: evs[evs.length - 1] && evs[evs.length - 1].ts,
    archived: !!archived,
    errorCount: errs,
  };
}

function touchTask(taskId, evt) {
  const idx = loadIndex();
  const t = idx.tasks[taskId] || {
    taskId, count: 0, types: [], firstTs: evt.ts, lastTs: evt.ts, archived: false, errorCount: 0,
  };
  t.count += 1;
  if (!t.types.includes(evt.type)) t.types.push(evt.type);
  t.lastTs = evt.ts;
  if (!t.firstTs) t.firstTs = evt.ts;
  const isErr = evt.type === 'error' || (evt.payload && (evt.payload.isError || evt.payload.ok === false));
  if (isErr) t.errorCount = (t.errorCount || 0) + 1;
  t.archived = false;
  idx.tasks[taskId] = t;
  indexDirty = true;
}

function flushIndex() {
  if (!indexCache || !indexDirty) return;
  try {
    ensureDirs();
    fs.writeFileSync(INDEX_PATH, JSON.stringify(indexCache, null, 2));
    indexDirty = false;
  } catch { /* 索引非关键 */ }
}

/**
 * 保留策略：热窗口 KEEP_DAYS 天，超期 gzip 归档到 archive/；
 * 并受 KEEP_MAX 安全闸约束（活跃任务数超限时优先归档最旧者）。
 * Lessons/Issues/Milestones/Labels 永不裁剪。
 */
function prune({ keepDays = KEEP_DAYS, keepMax = KEEP_MAX } = {}) {
  if (!enabled()) return { pruned: 0, kept: 0, archivedTotal: 0 };
  const idx = loadIndex();
  const now = Date.now();
  const dayMs = 86400000;
  let pruned = 0;
  const archiveOne = (t) => {
    const safe = safeName(t.taskId);
    const fp = path.join(EVENTS_DIR, `${safe}.jsonl`);
    const gz = path.join(ARCHIVE_DIR, `${safe}.jsonl.gz`);
    if (!fs.existsSync(fp)) return;
    try {
      fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
      fs.writeFileSync(gz, zlib.gzipSync(fs.readFileSync(fp)));
      fs.unlinkSync(fp);
      t.archived = true;
      pruned++;
    } catch { /* 归档失败保留原文件 */ }
  };
  for (const t of Object.values(idx.tasks).sort((a, b) => Date.parse(a.lastTs) - Date.parse(b.lastTs))) {
    if (t.archived) continue;
    const ageDays = (now - Date.parse(t.lastTs)) / dayMs;
    if (ageDays > keepDays) archiveOne(t);
  }
  const active = Object.values(idx.tasks).filter((t) => !t.archived).sort((a, b) => Date.parse(a.lastTs) - Date.parse(b.lastTs));
  if (active.length > keepMax) {
    for (let i = 0; i < active.length - keepMax; i++) archiveOne(active[i]);
  }
  indexDirty = true;
  flushIndex();
  return { pruned, kept: active.length, archivedTotal: Object.values(idx.tasks).filter((t) => t.archived).length };
}

/** 启动后台计时器：定期刷盘索引 + 每日自动归档（HESIGIT_AUTO_PRUNE=0 可关）。 */
function initStore() {
  loadIndex();
  if (!flushTimer) {
    flushTimer = setInterval(flushIndex, 5000);
    if (flushTimer.unref) flushTimer.unref();
  }
  if (process.env.HESIGIT_AUTO_PRUNE !== '0' && enabled() && !pruneTimer) {
    pruneTimer = setInterval(() => { try { prune(); } catch {} }, 24 * 3600 * 1000);
    if (pruneTimer.unref) pruneTimer.unref();
  }
  process.once('exit', flushIndex);
}

/**
 * 追加一条事件（已序列化为对象的 evt）到对应 taskId 的 JSONL 文件。
 * 不抛异常；失败静默。
 */
function appendEvent(taskId, evt) {
  if (!enabled()) return;
  try {
    ensureDirs();
    const safe = safeName(taskId);
    const fp = path.join(EVENTS_DIR, `${safe}.jsonl`);
    // 超期归档的任务若又活跃，自动复活为热数据（解压回 jsonl）
    const gz = path.join(ARCHIVE_DIR, `${safe}.jsonl.gz`);
    if (!fs.existsSync(fp) && fs.existsSync(gz)) {
      try {
        fs.mkdirSync(EVENTS_DIR, { recursive: true });
        fs.writeFileSync(fp, zlib.gunzipSync(fs.readFileSync(gz)));
        fs.unlinkSync(gz);
        const idx = loadIndex();
        if (idx.tasks[safe]) idx.tasks[safe].archived = false;
      } catch { /* 解压失败则直接 append 新建 */ }
    }
    fs.appendFileSync(fp, JSON.stringify(evt) + '\n', 'utf8');
    touchTask(safe, evt);
  } catch { /* flight recorder must never break host */ }
}

/**
 * 将大段文本写入 side-file，返回相对 ref 字符串（供事件体引用）。
 * ref 形如：<taskId>/<filename>
 */
function writeSideFile(taskId, filename, content) {
  if (!enabled()) return null;
  try {
    const dir = path.join(EVENTS_DIR, safeName(taskId));
    fs.mkdirSync(dir, { recursive: true });
    const fn = safeName(filename);
    const fp = path.join(dir, fn);
    fs.writeFileSync(fp, typeof content === 'string' ? content : String(content), 'utf8');
    return `${safeName(taskId)}/${fn}`;
  } catch {
    return null;
  }
}

/** 按 ref 读取 side-file 内容；不存在/异常返回 null。 */
function readSideFile(ref) {
  if (!ref || typeof ref !== 'string') return null;
  try {
    const fp = path.join(EVENTS_DIR, ref.replace(/^\/+/, ''));
    // 二次防穿越：解析后必须仍在 EVENTS_DIR 内
    const abs = path.resolve(fp);
    if (!abs.startsWith(path.resolve(EVENTS_DIR))) return null;
    if (!fs.existsSync(abs)) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function _parseLine(line) {
  if (!line) return null;
  try {
    const o = JSON.parse(line);
    return o && typeof o === 'object' ? o : null;
  } catch {
    return null;
  }
}

/**
 * 读取某 taskId 的事件，支持过滤。
 * @param {string} taskId
 * @param {object} [opts] {type, since(ms), until(ms), limit}
 * @returns {Array}
 */
function readEvents(taskId, opts = {}) {
  const out = [];
  try {
    const safe = safeName(taskId);
    const fp = path.join(EVENTS_DIR, `${safe}.jsonl`);
    let raw = null;
    if (fs.existsSync(fp)) {
      raw = fs.readFileSync(fp, 'utf8');
    } else {
      // 透明读取冷归档（gzip）
      const gz = path.join(ARCHIVE_DIR, `${safe}.jsonl.gz`);
      if (fs.existsSync(gz)) raw = zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8');
    }
    if (!raw) return out;
    for (const line of raw.split('\n')) {
      const e = _parseLine(line);
      if (!e) continue;
      if (opts.type && e.type !== opts.type) continue;
      if (opts.since != null) {
        const t = Date.parse(e.ts);
        if (Number.isNaN(t) || t < opts.since) continue;
      }
      if (opts.until != null) {
        const t = Date.parse(e.ts);
        if (Number.isNaN(t) || t > opts.until) continue;
      }
      out.push(e);
    }
  } catch { /* 读取失败返回已收集部分 */ }
  out.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  if (opts.limit && opts.limit > 0 && out.length > opts.limit) {
    return out.slice(out.length - opts.limit);
  }
  return out;
}

/**
 * 原子化读取一个 JSON 集合文件（items + seq）。
 * 不存在或解析失败返回 { items: [], seq: 0 }。
 */
function _readCollection(fp) {
  try {
    if (!fs.existsSync(fp)) return { items: [], seq: 0 };
    const raw = fs.readFileSync(fp, 'utf8');
    const o = JSON.parse(raw);
    if (o && Array.isArray(o.items)) return { items: o.items, seq: typeof o.seq === 'number' ? o.seq : 0 };
  } catch { /* ignore */ }
  return { items: [], seq: 0 };
}

/** 原子化写入集合文件；失败静默返回 false。 */
function _writeCollection(fp, data) {
  try {
    ensureDirs();
    fs.writeFileSync(fp, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function _nextSeq(data) {
  const n = (typeof data.seq === 'number' ? data.seq : 0) + 1;
  data.seq = n;
  return n;
}

function _now() {
  return new Date().toISOString();
}

/**
 * P1: Issues / Labels / Milestones（本地组织层，仿 GitHub 模式）。
 *
 * 说明：
 *  - 事件回放是「自动采集的黑匣子」；Issue 是「人工标注的问题单」。
 *  - 一个 issue 可以关联一个 taskId，从而从 issue 直接跳转到对应任务回放。
 *  - Labels/Milestones 用于分类和阶段管理。
 */

function listLabels() {
  return _readCollection(LABELS_PATH).items;
}

function createLabel(label) {
  const data = _readCollection(LABELS_PATH);
  const name = String(label && label.name || '').trim().slice(0, 50);
  if (!name) return null;
  if (data.items.some((l) => l.name === name)) return null;
  const item = {
    name,
    color: String(label && label.color || '').replace(/[^#a-fA-F0-9]/g, '').slice(0, 7) || '#4f7cff',
    description: String(label && label.description || '').slice(0, 200),
    createdAt: _now(),
  };
  data.items.push(item);
  return _writeCollection(LABELS_PATH, data) ? item : null;
}

function listMilestones({ state } = {}) {
  const items = _readCollection(MILESTONES_PATH).items;
  if (!state) return items;
  return items.filter((m) => m.state === state);
}

function createMilestone(ms) {
  const data = _readCollection(MILESTONES_PATH);
  const title = String(ms && ms.title || '').trim().slice(0, 120);
  if (!title) return null;
  const item = {
    number: _nextSeq(data),
    title,
    description: String(ms && ms.description || '').slice(0, 1000),
    state: 'open',
    dueOn: ms && ms.dueOn ? String(ms.dueOn).slice(0, 10) : null,
    createdAt: _now(),
    updatedAt: _now(),
  };
  data.items.push(item);
  return _writeCollection(MILESTONES_PATH, data) ? item : null;
}

function updateMilestone(number, patch) {
  const data = _readCollection(MILESTONES_PATH);
  const item = data.items.find((m) => m.number === number);
  if (!item) return null;
  if (patch && patch.title != null) item.title = String(patch.title).trim().slice(0, 120);
  if (patch && patch.description != null) item.description = String(patch.description).slice(0, 1000);
  if (patch && patch.state != null && (patch.state === 'open' || patch.state === 'closed')) item.state = patch.state;
  if (patch && patch.dueOn !== undefined) item.dueOn = patch.dueOn ? String(patch.dueOn).slice(0, 10) : null;
  item.updatedAt = _now();
  return _writeCollection(MILESTONES_PATH, data) ? item : null;
}

function listIssues({ state, label, milestone } = {}) {
  let items = _readCollection(ISSUES_PATH).items;
  if (state) items = items.filter((i) => i.state === state);
  if (label) items = items.filter((i) => Array.isArray(i.labels) && i.labels.includes(label));
  if (milestone != null) items = items.filter((i) => i.milestone === milestone);
  return items.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
}

function getIssue(number) {
  return _readCollection(ISSUES_PATH).items.find((i) => i.number === number) || null;
}

function createIssue(issue) {
  const data = _readCollection(ISSUES_PATH);
  const title = String(issue && issue.title || '').trim().slice(0, 200);
  if (!title) return null;
  const labels = Array.isArray(issue.labels)
    ? issue.labels.map((l) => String(l).trim()).filter(Boolean).slice(0, 10)
    : [];
  const item = {
    number: _nextSeq(data),
    title,
    body: String(issue && issue.body || '').slice(0, 5000),
    state: 'open',
    labels,
    milestone: issue && issue.milestone != null ? Number(issue.milestone) || null : null,
    eventsTaskId: (issue && issue.eventsTaskId) || null,
    createdAt: _now(),
    updatedAt: _now(),
  };
  data.items.push(item);
  return _writeCollection(ISSUES_PATH, data) ? item : null;
}

function updateIssue(number, patch) {
  const data = _readCollection(ISSUES_PATH);
  const item = data.items.find((i) => i.number === number);
  if (!item) return null;
  if (patch && patch.title != null) item.title = String(patch.title).trim().slice(0, 200);
  if (patch && patch.body != null) item.body = String(patch.body).slice(0, 5000);
  if (patch && patch.state != null && (patch.state === 'open' || patch.state === 'closed')) item.state = patch.state;
  if (patch && patch.labels) {
    item.labels = Array.isArray(patch.labels)
      ? patch.labels.map((l) => String(l).trim()).filter(Boolean).slice(0, 10)
      : item.labels;
  }
  if (patch && patch.milestone !== undefined) item.milestone = patch.milestone != null ? Number(patch.milestone) || null : null;
  if (patch && patch.eventsTaskId !== undefined) item.eventsTaskId = patch.eventsTaskId || null;
  item.updatedAt = _now();
  return _writeCollection(ISSUES_PATH, data) ? item : null;
}

/**
 * 列出任务（改为读索引，不再全目录扫描，避免任务多时卡顿）。
 * 首次加载且索引为空时，做一次历史回补（backfill）。
 * @returns {Array<{taskId,count,firstTs,lastTs,types:string[],errorCount:number,archived:boolean}>}
 */
function listTasks({ type, since, includeArchived = true } = {}) {
  const idx = loadIndex();
  let arr = Object.values(idx.tasks);
  if (!includeArchived) arr = arr.filter((t) => !t.archived);
  if (type) arr = arr.filter((t) => (t.types || []).includes(type));
  if (since != null) arr = arr.filter((t) => Date.parse(t.lastTs) >= since);
  return arr.sort((a, b) => Date.parse(b.lastTs) - Date.parse(a.lastTs));
}

function listLessons({ tag, state } = {}) {
  let items = _readCollection(LESSONS_PATH).items;
  if (state) items = items.filter((i) => i.state === state);
  if (tag) items = items.filter((i) => Array.isArray(i.tags) && i.tags.includes(tag));
  return items.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
}

function getLesson(number) {
  return _readCollection(LESSONS_PATH).items.find((i) => i.number === number) || null;
}

function createLesson(lesson) {
  const data = _readCollection(LESSONS_PATH);
  const title = String(lesson && lesson.title || '').trim().slice(0, 200);
  if (!title) return null;
  const item = {
    number: _nextSeq(data),
    title,
    cause: String(lesson && lesson.cause || '').slice(0, 2000),
    solution: String(lesson && lesson.solution || '').slice(0, 5000),
    prevention: String(lesson && lesson.prevention || '').slice(0, 2000),
    tags: Array.isArray(lesson && lesson.tags) ? lesson.tags.map(String).slice(0, 10) : [],
    source: lesson && lesson.source || 'manual',
    refTaskId: (lesson && lesson.refTaskId) || null,
    refIssue: lesson && lesson.refIssue != null ? Number(lesson.refIssue) || null : null,
    state: 'open',
    createdAt: _now(),
    updatedAt: _now(),
  };
  data.items.push(item);
  return _writeCollection(LESSONS_PATH, data) ? item : null;
}

function updateLesson(number, patch) {
  const data = _readCollection(LESSONS_PATH);
  const item = data.items.find((i) => i.number === number);
  if (!item) return null;
  if (patch && patch.title != null) item.title = String(patch.title).trim().slice(0, 200);
  if (patch && patch.cause != null) item.cause = String(patch.cause).slice(0, 2000);
  if (patch && patch.solution != null) item.solution = String(patch.solution).slice(0, 5000);
  if (patch && patch.prevention != null) item.prevention = String(patch.prevention).slice(0, 2000);
  if (patch && patch.tags) item.tags = Array.isArray(patch.tags) ? patch.tags.map(String).slice(0, 10) : item.tags;
  if (patch && patch.state != null && (patch.state === 'open' || patch.state === 'closed')) item.state = patch.state;
  if (patch && patch.refTaskId !== undefined) item.refTaskId = patch.refTaskId || null;
  if (patch && patch.refIssue !== undefined) item.refIssue = patch.refIssue != null ? Number(patch.refIssue) || null : null;
  item.updatedAt = _now();
  return _writeCollection(LESSONS_PATH, data) ? item : null;
}

// P3: 相似推荐（轻量级 token Jaccard，中英文混合）
function tokenize(text) {
  const s = String(text == null ? '' : text).toLowerCase();
  const tokens = new Set();
  const en = s.match(/[a-z0-9_]{2,}/g);
  if (en) en.forEach((w) => tokens.add(w));
  const zh = s.match(/[一-鿿]/g);
  if (zh) zh.forEach((c) => tokens.add('zh:' + c));
  return tokens;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * 基于 query 文本，在 lessons 中找出相似条目。
 * @param {string} query
 * @param {object} [opts] { limit=5 }
 * @returns {Array<{number,title,score}>}
 */
function suggestLessons(query, { limit = 5 } = {}) {
  const q = tokenize(query);
  if (!q.size) return [];
  return listLessons({})
    .map((l) => {
      const text = [l.title, l.cause, l.solution, (l.tags || []).join(' ')].join(' ');
      return { number: l.number, title: l.title, score: jaccard(q, tokenize(text)) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({ number: x.number, title: x.title, score: Math.round(x.score * 100) / 100 }));
}

/**
 * 一次性导入 .workbuddy/memory/*.md 为 lessons（source=import）。
 * 幂等：已在 import-log.json 记录的文件（按 hash）跳过，避免重复。
 * 不属于双写——旧 md 保持原样，仅复制内容。
 */
function importMemory() {
  const dir = path.join(__dirname, '..', '..', '.workbuddy', 'memory');
  if (!fs.existsSync(dir)) return { imported: 0, skipped: 0, dir };
  const log = _readCollection(IMPORT_LOG_PATH);
  log.items = log.items || [];
  const done = new Set(log.items.map((x) => x.file));
  let n = 0;
  let skip = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md') || done.has(f)) { skip++; continue; }
    const fp = path.join(dir, f);
    let content;
    try { content = fs.readFileSync(fp, 'utf8'); } catch { continue; }
    const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
    const firstHeading = content.split('\n').find((l) => l.startsWith('#'));
    const title = (firstHeading ? firstHeading.replace(/^#+\s*/, '') : f.replace(/\.md$/, '')).trim().slice(0, 200) || f;
    const created = createLesson({
      title,
      solution: content.slice(0, 5000),
      tags: ['import', f.replace(/\.md$/, '')],
      source: 'import',
    });
    if (!created) { skip++; continue; }
    log.items.push({ file: f, hash, at: _now() });
    n++;
  }
  _writeCollection(IMPORT_LOG_PATH, log);
  return { imported: n, skipped: skip, dir };
}

module.exports = {
  enabled,
  safeName,
  appendEvent,
  writeSideFile,
  readSideFile,
  readEvents,
  listTasks,
  prune,
  initStore,
  // P1: 组织层
  listLabels,
  createLabel,
  listMilestones,
  createMilestone,
  updateMilestone,
  listIssues,
  getIssue,
  createIssue,
  updateIssue,
  // P3: 失败库 + 相似推荐 + 导入
  listLessons,
  getLesson,
  createLesson,
  updateLesson,
  suggestLessons,
  importMemory,
  DATA_DIR,
  EVENTS_DIR,
};
