/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 多维表格（Bitable）存储层
//
// 纯逻辑模块：数据表落盘 data/tables/<id>.json（路径从 HESI_DATA_DIR 读，
// 缺省回退 lib/config 的 DATA_DIR）。不依赖路由/前端/LLM。
//
// 搜索复用 lib/memory/index-store.js 的中文分词 tokenizer，并在本模块内
// 做 BM25 打分（record 当 doc），零新增依赖。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const storage = require('./memory/storage');
const { tokenize } = require('./memory/index-store');
const { dataPath } = require('./config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
function tablesDir() {
  const base = dataPath('tables');
  storage.ensureDir(base);
  return base;
}

function tablePath(id) {
  // 仅取 basename，防路径穿越
  const safe = path.basename(String(id));
  return path.join(tablesDir(), `${safe}.json`);
}

// ── 字段类型 ──
const FIELD_TYPES = ['text', 'longText', 'number', 'singleSelect', 'multiSelect', 'date', 'checkbox', 'attachment'];

function normalizeField(f) {
  if (!f || typeof f !== 'object') return null;
  const name = String(f.name || '').trim();
  if (!name) return null;
  const type = FIELD_TYPES.includes(f.type) ? f.type : 'text';
  const field = { id: f.id || uuidv4(), name, type };
  if (type === 'singleSelect' || type === 'multiSelect') {
    field.options = Array.isArray(f.options)
      ? f.options.map((o) => String(o)).filter(Boolean)
      : [];
  }
  return field;
}

function validateValue(field, value) {
  switch (field.type) {
    case 'number': {
      const n = typeof value === 'number' ? value : parseFloat(value);
      return Number.isFinite(n) ? n : 0;
    }
    case 'checkbox':
      return Boolean(value);
    case 'multiSelect': {
      const arr = Array.isArray(value) ? value : [value];
      return arr.map((v) => String(v)).filter(Boolean);
    }
    case 'singleSelect': {
      const s = String(value || '');
      if (field.options && field.options.length && !field.options.includes(s)) return field.options[0];
      return s;
    }
    case 'date': {
      const s = String(value || '');
      // 接受 YYYY-MM-DD 或 ISO 时间串
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
    }
    case 'attachment': {
      if (value && typeof value === 'object') return { url: String(value.url || ''), name: String(value.name || '') };
      return { url: String(value || ''), name: '' };
    }
    case 'longText':
      return String(value || '');
    case 'text':
    default:
      return String(value == null ? '' : value);
  }
}

function normalizeRecordFields(fields, rawFields) {
  const out = {};
  if (!rawFields || typeof rawFields !== 'object') return out;
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(rawFields, f.name)) {
      out[f.id] = validateValue(f, rawFields[f.name]);
    } else if (Object.prototype.hasOwnProperty.call(rawFields, f.id)) {
      out[f.id] = validateValue(f, rawFields[f.id]);
    }
  }
  return out;
}

// ── BM25（复用 index-store 的 tokenizer）──
function bm25Search(records, q, topK = 20) {
  const qTokens = tokenize(q);
  if (!qTokens.length || !records.length) return [];
  const N = records.length;
  const docs = records.map((r) => {
    const text = recordToText(r);
    const toks = tokenize(text);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    return { r, tokens: toks.length, tf };
  });
  const df = new Map();
  for (const d of docs) {
    for (const t of d.tf.keys()) {
      if (qTokens.includes(t)) df.set(t, (df.get(t) || 0) + 1);
    }
  }
  const avgdl = docs.reduce((s, d) => s + d.tokens, 0) / N;
  const k1 = 1.5;
  const b = 0.75;
  const scored = docs.map((d) => {
    let score = 0;
    const dl = d.tokens;
    for (const t of qTokens) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n_t = df.get(t) || 0;
      const idf = Math.log(1 + (N - n_t + 0.5) / (n_t + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl)));
    }
    return { r: d.r, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
  return scored.map((x) => ({ record: x.r, score: x.score }));
}

function recordToText(r) {
  const parts = [];
  if (r.fields) {
    for (const v of Object.values(r.fields)) {
      if (v == null) continue;
      if (Array.isArray(v)) parts.push(v.join(' '));
      else if (typeof v === 'object') parts.push(v.url || v.name || '');
      else parts.push(String(v));
    }
  }
  return parts.join(' ');
}

// ── 读写 ──
function readTable(id) {
  return storage.readJSON(tablePath(id), null);
}

function writeTable(table) {
  storage.writeJSON(tablePath(table.id), table);
  return table;
}

// ── 公共 API ──
function listTables() {
  const dir = tablesDir();
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.bak'))
    .map((f) => {
      const t = storage.readJSON(path.join(dir, f), null);
      if (!t) return null;
      // 列表只返回元数据，避免大记录集
      return { id: t.id, name: t.name, createdAt: t.createdAt, fieldCount: (t.fields || []).length, recordCount: (t.records || []).length };
    })
    .filter(Boolean);
}

function getTable(id) {
  return readTable(id);
}

function createTable({ name, fields = [], views = [] } = {}) {
  const id = uuidv4();
  const normFields = (fields.map(normalizeField).filter(Boolean));
  const table = {
    id,
    name: String(name || '未命名表格').trim() || '未命名表格',
    createdAt: Date.now(),
    fields: normFields.length ? normFields : [],
    records: [],
    views: views.length ? views : [{ id: uuidv4(), type: 'grid', config: {} }],
  };
  return writeTable(table);
}

function updateTableMeta(id, patch = {}) {
  // 同一表的写操作按 tableId 串行执行（per-id promise chain），
  // 避免两个并发请求各自 read-modify-write 时互相覆盖。
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    if (patch.name != null) t.name = String(patch.name).trim() || t.name;
    if (Array.isArray(patch.fields)) {
      const seen = new Set();
      const norm = [];
      for (const f of patch.fields) {
        const nf = normalizeField(f);
        if (!nf) continue;
        if (seen.has(nf.id)) continue;
        seen.add(nf.id);
        norm.push(nf);
      }
      t.fields = norm;
    }
    if (Array.isArray(patch.views)) {
      t.views = patch.views.map((v) => ({
        id: v.id || uuidv4(),
        type: ['grid', 'kanban', 'calendar'].includes(v.type) ? v.type : 'grid',
        config: v.config || {},
      }));
    }
    return writeTable(t);
  });
}

function deleteTable(id) {
  try { storage.removeFile(tablePath(id)); return true; } catch { return false; }
}

// ── 字段变更（AI Agent / 前端共用；均在 per-table 锁内执行）──

// 追加字段：返回新表；字段已存在同名（id 或 name）时不重复添加
function addField(id, fieldDef) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const nf = normalizeField(fieldDef);
    if (!nf) return t;
    const dup = (t.fields || []).some((f) => f.id === nf.id || f.name === nf.name);
    if (dup) return t;
    t.fields.push(nf);
    writeTable(t);
    return t;
  });
}

// 改字段：按 id 或原 name 匹配；patch 支持 name/type/options，type 变更后
// 不强制清洗既有值（下次写入时由 validateValue 归一化）
function alterField(id, match, patch = {}) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const key = String(match && (match.id || match.fieldId) || '').trim() || null;
    const name = String(match && (match.name || match.fieldName) || '').trim() || null;
    const target = (t.fields || []).find((f) => (key && f.id === key) || (name && f.name === name));
    if (!target) return null;
    const next = Object.assign({}, target, {
      name: patch.name != null ? String(patch.name).trim() || target.name : target.name,
      type: FIELD_TYPES.includes(patch.type) ? patch.type : target.type,
    });
    if (next.type === 'singleSelect' || next.type === 'multiSelect') {
      next.options = Array.isArray(patch.options)
        ? patch.options.map((o) => String(o)).filter(Boolean)
        : target.options || [];
    }
    t.fields = t.fields.map((f) => (f.id === target.id ? next : f));
    writeTable(t);
    return t;
  });
}

// 删字段：按 id 或 name 匹配；同时清理所有记录里该字段的残留值
function deleteField(id, match) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const key = String(match && (match.id || match.fieldId) || '').trim() || null;
    const name = String(match && (match.name || match.fieldName) || '').trim() || null;
    const target = (t.fields || []).find((f) => (key && f.id === key) || (name && f.name === name));
    if (!target) return null;
    t.fields = t.fields.filter((f) => f.id !== target.id);
    for (const r of t.records || []) {
      if (r.fields && Object.prototype.hasOwnProperty.call(r.fields, target.id)) delete r.fields[target.id];
    }
    writeTable(t);
    return t;
  });
}

function getRecords(id) {
  const t = readTable(id);
  return t ? t.records : null;
}

function addRecord(id, rawFields) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const fields = normalizeRecordFields(t.fields, rawFields);
    const now = Date.now();
    const rec = { id: uuidv4(), fields, createdAt: now, updatedAt: now, version: 1 };
    t.records.push(rec);
    writeTable(t);
    return rec;
  });
}

function updateRecord(id, rid, rawFields, baseVersion) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const rec = t.records.find((r) => r.id === rid);
    if (!rec) return null;
    // 乐观锁：调用方传了 baseVersion 且不匹配当前版本 → 有人已先改，拒绝静默覆盖（返回冲突）
    if (baseVersion != null && rec.version !== baseVersion) {
      return { conflict: true, current: rec };
    }
    const fields = normalizeRecordFields(t.fields, rawFields);
    rec.fields = Object.assign({}, rec.fields, fields);
    rec.updatedAt = Date.now();
    rec.version = (rec.version || 1) + 1;
    writeTable(t);
    return rec;
  });
}

function deleteRecord(id, rid) {
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return false;
    const before = t.records.length;
    t.records = t.records.filter((r) => r.id !== rid);
    if (t.records.length === before) return false;
    writeTable(t);
    return true;
  });
}

// 批量删除：单次锁 + 单次写盘（比前端循环 N 次单删更省锁/IO/广播）
function deleteRecords(id, ids) {
  const idSet = new Set((ids || []).map(String));
  if (!idSet.size) return 0;
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const before = t.records.length;
    t.records = t.records.filter((r) => !idSet.has(r.id));
    const deleted = before - t.records.length;
    if (!deleted) return 0;
    writeTable(t);
    return deleted;
  });
}

// 批量更新同一组字段：仅当字段存在且被选中行数 >0 才写盘
function batchUpdateRecords(id, ids, rawFields) {
  const idSet = new Set((ids || []).map(String));
  if (!idSet.size) return 0;
  return storage.withLock(`table:${  id}`, () => {
    const t = readTable(id);
    if (!t) return null;
    const fields = normalizeRecordFields(t.fields, rawFields);
    if (!Object.keys(fields).length) return 0;
    const now = Date.now();
    let n = 0;
    for (const r of t.records) {
      if (!idSet.has(r.id)) continue;
      r.fields = Object.assign({}, r.fields, fields);
      r.updatedAt = now;
      r.version = (r.version || 1) + 1;
      n++;
    }
    if (!n) return 0;
    writeTable(t);
    return n;
  });
}

function searchRecords(id, q) {
  const t = readTable(id);
  if (!t) return null;
  return bm25Search(t.records, q);
}

module.exports = {
  FIELD_TYPES,
  tablesDir,
  listTables,
  getTable,
  createTable,
  updateTableMeta,
  deleteTable,
  addField,
  alterField,
  deleteField,
  getRecords,
  addRecord,
  updateRecord,
  deleteRecord,
  deleteRecords,
  batchUpdateRecords,
  searchRecords,
  // 导出供单测
  _internal: { normalizeField, validateValue, bm25Search, recordToText },
};
