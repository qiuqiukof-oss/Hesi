/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Store — 数据层（v1.2：分文件存储 + 原子写 + 进程锁）
//
// 文件布局（<dataRoot>/inventory/，dataRoot = HESI_DATA_DIR || cwd/data）：
//   settings.json / categories.json / products.json / warehouses.json
//   partners.json / boms.json / accounts.json          —— 单文件（小体量）
//   documents/YYYY-MM.json                              —— 单据按月分文件
//   movements/YYYY-MM.json                              —— 库存流水按月分文件（append-only）
//
// 读写全部走宿主 lib/memory/storage 的 readJSON/writeJSON（原子写 + .bak 兜底）；
// 跨文件事务由调用方 withLock('inv:ledger') 串行化（见 ledger.js）。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');
const storage = require('../../lib/memory/storage');
const { inventoryDataDir } = require('./compat');

const MONTH_FILES = ['documents', 'movements'];

function _dir() { return inventoryDataDir(); }
function _ensure(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }

function _singleFile(name) { return path.join(_dir(), `${name}.json`); }
function _monthFile(kind, dateStr) {
  const yyyyMM = String(dateStr || new Date().toISOString().slice(0, 7));
  return path.join(_dir(), kind, `${yyyyMM}.json`);
}

// ── 单文件读写（带内存缓存：mtime 失效，大数据量下高频读不吃满磁盘 IO）──
const _cache = {}; // name -> { mtime, data }
function readSingle(name, fallback) {
  const f = _singleFile(name);
  let stat = null;
  try { stat = fs.statSync(f); } catch { /* 文件不存在 */ }
  const c = _cache[name];
  if (c && stat && c.mtime === stat.mtimeMs) return c.data;
  const data = storage.readJSON(f, fallback);
  _cache[name] = { mtime: stat ? stat.mtimeMs : 0, data };
  return data;
}
function writeSingle(name, data) {
  _ensure(_dir());
  storage.writeJSON(_singleFile(name), data);
  // 写后立即置新缓存（避免下一读 stat 相同 mtime 却返回旧值）；mtime 可能同毫秒
  let stat = null;
  try { stat = fs.statSync(_singleFile(name)); } catch { }
  _cache[name] = { mtime: stat ? stat.mtimeMs : 0, data };
}

// ── 按月读写（documents / movements）──
function readMonth(kind, dateStr) {
  return storage.readJSON(_monthFile(kind, dateStr), []) || [];
}
function writeMonth(kind, dateStr, list) {
  const f = _monthFile(kind, dateStr);
  _ensure(path.dirname(f));
  storage.writeJSON(f, list);
}
function appendMonth(kind, dateStr, rec) {
  const list = readMonth(kind, dateStr);
  list.push(rec);
  writeMonth(kind, dateStr, list);
}

// ── 按月范围扫描（跨月查询）──
function scanMonths(kind, fromDate, toDate) {
  const dir = path.join(_dir(), kind);
  if (!fs.existsSync(dir)) return [];
  const from = (fromDate || '0000-00').slice(0, 7);
  const to = (toDate || '9999-99').slice(0, 7);
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f.slice(0, 7) >= from && f.slice(0, 7) <= to)
    .sort();
  const out = [];
  for (const f of files) {
    const list = storage.readJSON(path.join(dir, f), []) || [];
    for (const rec of list) out.push(rec);
  }
  return out;
}

// ── 领域便捷读取 ──
function readProducts() { return readSingle('products', {}); }      // id -> product
function writeProducts(map) { writeSingle('products', map); }
function readPartners() { return readSingle('partners', {}); }      // id -> partner
function writePartners(map) { writeSingle('partners', map); }
function readWarehouses() { return readSingle('warehouses', {}); }  // id -> warehouse
function writeWarehouses(map) { writeSingle('warehouses', map); }
function readCategories() { return readSingle('categories', []); }
function writeCategories(list) { writeSingle('categories', list); }
function readBoms() { return readSingle('boms', {}); }              // productId -> [{componentId, qty}]
function writeBoms(map) { writeSingle('boms', map); }
function readAccounts() { return readSingle('accounts', {}); }      // partnerId -> {receivableCents, payableCents}
function writeAccounts(map) { writeSingle('accounts', map); }
function readSettings() {
  const s = readSingle('settings', null);
  if (s) return s;
  const def = {
    defaultWarehouseId: '',
    allowNegativeStock: false,
    prefixes: {},
    units: [],
  };
  writeSingle('settings', def);
  return def;
}
function writeSettings(s) { writeSingle('settings', s); }

// ── 单据/流水 ──
// scanMonths 只按"月份文件"粗筛，单月内须再按日期（YYYY-MM-DD）行级过滤，
// 否则 { to: '2026-08-15' } 会把 8 月整月流水算进区间（跨月查询正确性）。
function readDocuments(opts = {}) {
  let list = scanMonths('documents', opts.from, opts.to);
  if (opts.from) list = list.filter((d) => String(d.date || '').slice(0, 10) >= opts.from);
  if (opts.to) list = list.filter((d) => String(d.date || '').slice(0, 10) <= opts.to);
  if (opts.type) list = list.filter((d) => d.type === opts.type);
  if (opts.status) list = list.filter((d) => d.status === opts.status);
  if (opts.id) list = list.filter((d) => d.id === opts.id);
  return list;
}
function readMovements(opts = {}) {
  let list = scanMonths('movements', opts.from, opts.to);
  if (opts.from) list = list.filter((m) => String(m.date || '').slice(0, 10) >= opts.from);
  if (opts.to) list = list.filter((m) => String(m.date || '').slice(0, 10) <= opts.to);
  if (opts.productId) list = list.filter((m) => m.productId === opts.productId);
  if (opts.warehouseId) list = list.filter((m) => m.warehouseId === opts.warehouseId);
  return list;
}
function writeDocument(doc) { writeMonth('documents', doc.date, readMonth('documents', doc.date).filter((d) => d.id !== doc.id).concat(doc)); }
function appendMovement(mov) { appendMonth('movements', mov.date || new Date().toISOString().slice(0, 10), mov); }
function monthFile(kind, dateStr) { return _monthFile(kind, dateStr); }

// ── 商品图片（v0.8.0 增量：持久目录 + images[] 读写辅助）──
// 图片文件存 <dataRoot>/inventory/product-images/（随 data/ 一起备份，无 TTL 清理）；
// 元数据（images[]）写进 products.json，随 writeProducts 原子写 + .bak 兜底。
function readProductImages(productId) {
  const p = readProducts()[productId];
  return p ? (p.images || []) : [];
}
function writeProductImages(productId, images) {
  const map = readProducts();
  const p = map[productId];
  if (!p) return false;
  p.images = Array.isArray(images) ? images : [];
  p.updatedAt = new Date().toISOString();
  writeProducts(map);
  return true;
}

// ── 初始化 ──
function ensureInit() {
  _ensure(path.join(_dir(), 'documents'));
  _ensure(path.join(_dir(), 'movements'));
  _ensure(path.join(_dir(), 'product-images')); // 商品图片持久目录（启动即建）
  readSettings(); // 触发默认 settings 落盘
}

module.exports = {
  inventoryDataDir: _dir,
  ensureInit,
  readSingle, writeSingle,
  readMonth, writeMonth, appendMonth, scanMonths,
  readProducts, writeProducts,
  readProductImages, writeProductImages,
  readPartners, writePartners,
  readWarehouses, writeWarehouses,
  readCategories, writeCategories,
  readBoms, writeBoms,
  readAccounts, writeAccounts,
  readSettings, writeSettings,
  readDocuments, readMovements, writeDocument, appendMovement,
  monthFile, MONTH_FILES,
  withLock: (key, fn) => storage.withLock(key, fn),
};
