/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Domain — 纯业务逻辑（可单测，无 I/O 依赖注入）
//
//   1. 单据类型声明式规则表（v1.2 R2 核心）：库存影响 / 往来影响 / 编号前缀
//   2. 编号生成（{前缀}{yyyyMMdd}-{4位}，跨日重置，锁内取号由调用方保证）
//   3. 校验规则（数量/金额/引用）
//   4. 金额以「分」整数运算（规避浮点误差）
// ============================================================

'use strict';

const path = require('path');
const fs = require('fs');
const store = require('./store');

// ── 单据类型声明式规则表（R2：加新单据类型只改这里）──
// stock: none|in|out|transfer|adjust|assembly|disassembly|opening
// arAp:  none|payable+|payable-|receivable+|receivable-|receipt|payment|opening
const DOC_RULES = {
  purchase_order:    { stock: 'none',      arAp: 'none',          prefix: 'PO', name: '采购订单' },
  purchase_receipt:  { stock: 'in',        arAp: 'payable+',      prefix: 'PR', name: '采购入库' },
  purchase_return:   { stock: 'out',       arAp: 'payable-',      prefix: 'PT', name: '采购退货' },
  sales_order:       { stock: 'none',      arAp: 'none',          prefix: 'SO', name: '销售订单' },
  sales_shipment:    { stock: 'out',       arAp: 'receivable+',   prefix: 'SS', name: '销售出库' },
  sales_return:      { stock: 'in',        arAp: 'receivable-',   prefix: 'SR', name: '销售退货' },
  transfer:          { stock: 'transfer',  arAp: 'none',          prefix: 'TF', name: '仓库调拨' },
  stocktake:         { stock: 'adjust',    arAp: 'none',          prefix: 'ST', name: '库存盘点' },
  adjustment:        { stock: 'adjust',    arAp: 'none',          prefix: 'AD', name: '报损报溢' },
  receipt:           { stock: 'none',      arAp: 'receipt',       prefix: 'RC', name: '收款单' },
  payment:           { stock: 'none',      arAp: 'payment',       prefix: 'PY', name: '付款单' },
  opening:           { stock: 'opening',   arAp: 'opening',       prefix: 'OP', name: '期初库存' },
  assembly:          { stock: 'assembly',  arAp: 'none',          prefix: 'AS', name: '组装单' },
  disassembly:       { stock: 'disassembly', arAp: 'none',        prefix: 'DS', name: '拆装单' },
};

const STOCK_IN = new Set(['in', 'opening']);
const STOCK_OUT = new Set(['out']);
const AR_AP_CREDIT = new Set(['payable+', 'receivable+']);
const AR_AP_DEBIT = new Set(['payable-', 'receivable-']);

function ruleOf(type) { return DOC_RULES[type] || null; }

// ── 编号生成（锁内取号：调用方 withLock('inv:seq')）──
function _seqPath() { return path.join(store.inventoryDataDir(), 'seq.json'); }
function readSeq() {
  try { return JSON.parse(fs.readFileSync(_seqPath(), 'utf8')); } catch { return { date: '', counts: {} }; }
}
function writeSeq(seq) {
  const f = _seqPath();
  if (!fs.existsSync(path.dirname(f))) fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(seq), 'utf8');
}
function nextDocNo(type, dateStr) {
  const rule = ruleOf(type);
  if (!rule) throw new Error(`未知单据类型: ${type}`);
  const day = (dateStr || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
  const seq = readSeq();
  if (seq.date !== day) { seq.date = day; seq.counts = {}; }
  const prefix = rule.prefix;
  const n = (seq.counts[prefix] || 0) + 1;
  seq.counts[prefix] = n;
  writeSeq(seq);
  return `${prefix}${day}-${String(n).padStart(4, '0')}`;
}

// ── 金额工具（分）──
function centsOfYuan(y) {
  const n = Number(y);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}
function lineAmountCents(qty, priceCents) {
  return Math.round(Number(qty) * Number(priceCents));
}

// ── 校验 ──
function assertPositiveQty(qty, label) {
  if (!(Number(qty) > 0)) throw new Error(`${label}数量必须大于 0`);
}
function assertNonNeg(amountCents, label) {
  if (!(Number(amountCents) >= 0)) throw new Error(`${label}金额不能为负`);
}
function validateDocBasics(doc) {
  if (!doc || !doc.type) throw new Error('单据缺少 type');
  const rule = ruleOf(doc.type);
  if (!rule) throw new Error(`未知单据类型: ${doc.type}`);
  if (!Array.isArray(doc.items) || doc.items.length === 0) throw new Error('单据至少需要 1 条明细');
  for (const it of doc.items) {
    if (rule.stock === 'adjust') {
      // 盘点/报损报溢：数量可为 ±（盘盈正、盘亏负），但不能为 0
      if (!(Number(it.qty) !== 0)) throw new Error(`${it.productId}盘点数量不能为 0`);
    } else {
      assertPositiveQty(it.qty, it.productId);
    }
    assertNonNeg(it.unitPriceCents, it.productId);
    it.amountCents = lineAmountCents(it.qty, it.unitPriceCents);
  }
  if (doc.type === 'transfer' && doc.warehouseId === doc.toWarehouseId) {
    throw new Error('调拨单出库仓与入库仓不能相同');
  }
  return doc;
}

// ── 移动加权平均 ──
function movingAvg(oldQty, oldAvg, inQty, inCost) {
  const total = Number(oldQty) * Number(oldAvg) + Number(inQty) * Number(inCost);
  const q = Number(oldQty) + Number(inQty);
  return q === 0 ? 0 : Math.round(total / q);
}

// ── 状态机 ──
const DRAFT = 'draft';
const POSTED = 'posted';
const VOID = 'void';

module.exports = {
  DOC_RULES, ruleOf, STOCK_IN, STOCK_OUT, AR_AP_CREDIT, AR_AP_DEBIT,
  DRAFT, POSTED, VOID,
  nextDocNo, centsOfYuan, lineAmountCents,
  assertPositiveQty, assertNonNeg, validateDocBasics, movingAvg,
};
