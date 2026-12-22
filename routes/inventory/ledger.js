/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Ledger — 库存引擎（v1.2 R2：声明式规则 + 统一执行）
//
// postDocument / voidDocument 全部在 withLock('inv:ledger') 内串行执行：
//   校验 → 按 DOC_RULES 生成库存/往来增量 → 写 movements（append-only）
//   → 更新 products.stock 快照 + 移动加权 → 更新单据状态 → 更新往来账
// 锁内全同步 I/O，Node 单线程保证原子性；movements 为真相源，快照可 recompute 重建。
// ============================================================

'use strict';

const crypto = require('crypto');
const store = require('./store');
const domain = require('./domain');
const { broadcaster } = require('./compat');

function uid(prefix) {
  return `${prefix || 'mov'}_${crypto.randomBytes(6).toString('hex')}`;
}

function mkMov(doc, item, whId, direction, wh, costCents) {
  const qty = Number(item.qty);
  const amount = costCents != null ? costCents : (item.amountCents || 0);
  return {
    id: uid('mov'),
    docId: doc.id,
    docNo: doc.no,
    docType: doc.type,
    productId: item.productId,
    warehouseId: whId,
    direction, // in | out
    qty,
    unitCostCents: amount !== 0 ? Math.round(amount / qty) : item.unitPriceCents || 0,
    amountCents: amount,
    balanceAfter: wh ? wh.qty : 0,
    avgCostAfterCents: wh ? wh.avgCostCents : 0,
    date: doc.date,
    createdAt: new Date().toISOString(),
  };
}

function _whOf(product, whId) {
  product.stock = product.stock || {};
  if (!product.stock[whId]) product.stock[whId] = { qty: 0, avgCostCents: 0 };
  return product.stock[whId];
}

function _checkStock(wh, needQty, settings, label) {
  if (!settings.allowNegativeStock && wh.qty < needQty) {
    throw new Error(`库存不足: ${label}（需 ${needQty}，现有 ${wh.qty}）`);
  }
}

// 组装单：成品行按 BOM 展开 → 配件出库、成品入库（成品成本 = Σ 配件成本 + 组装费用）
function _applyAssembly(doc, item, products, settings, movements) {
  const boms = store.readBoms();
  const recipe = boms[item.productId];
  if (!Array.isArray(recipe) || recipe.length === 0) throw new Error(`成品 ${item.productId} 未配置 BOM 配方`);
  const units = Number(item.qty); // 成品件数
  const wh = _whOf(products[item.productId], doc.warehouseId);
  const totalCost = { v: 0 };
  const fees = Number(doc.assemblyFeeCents || 0);
  for (const comp of recipe) {
    const cp = products[comp.componentId];
    if (!cp || cp.isActive === false) throw new Error(`配件不存在或已停用: ${comp.componentId}`);
    const need = Number(comp.qty) * units;
    const cwh = _whOf(cp, doc.warehouseId);
    _checkStock(cwh, need, settings, `${cp.name || cp.code}`);
    const cost = cwh.avgCostCents * need;
    cwh.qty -= need;
    totalCost.v += cost;
    movements.push(mkMov(doc, { productId: comp.componentId, qty: need, unitPriceCents: cwh.avgCostCents }, doc.warehouseId, 'out', cwh, cost));
  }
  // 成品入库：成本 = Σ 配件成本 + 组装费用（分摊到每件）
  const inCost = totalCost.v + fees;
  const unitInCost = units ? Math.round(inCost / units) : 0;
  // 用同一单位成本同时驱动均价与流水金额，避免快照价值(单价×数量)与流水金额出现 1 分漂移
  const newAvg = domain.movingAvg(wh.qty, wh.avgCostCents, units, unitInCost);
  wh.qty += units;
  wh.avgCostCents = newAvg;
  item.costCents = unitInCost * units;
  movements.push(mkMov(doc, item, doc.warehouseId, 'in', wh, item.costCents));
}

// 拆装单：成品出库、配件按 BOM 入库
function _applyDisassembly(doc, item, products, settings, movements) {
  const boms = store.readBoms();
  const recipe = boms[item.productId];
  if (!Array.isArray(recipe) || recipe.length === 0) throw new Error(`成品 ${item.productId} 未配置 BOM 配方`);
  const units = Number(item.qty);
  const wh = _whOf(products[item.productId], doc.warehouseId);
  _checkStock(wh, units, settings, `${products[item.productId].name || item.productId}`);
  const outCost = wh.avgCostCents * units;
  wh.qty -= units;
  item.costCents = outCost;
  movements.push(mkMov(doc, item, doc.warehouseId, 'out', wh, outCost));
  for (const comp of recipe) {
    const cp = products[comp.componentId];
    if (!cp) throw new Error(`配件不存在: ${comp.componentId}`);
    const q = Number(comp.qty) * units;
    const cwh = _whOf(cp, doc.warehouseId);
    // 拆回配件按成品成本摊分（简化：按成品 avg 摊到配件）
    const inCost = Math.round((outCost * Number(comp.qty)) / (recipe.reduce((s, c) => s + Number(c.qty), 0)));
    const newAvg = domain.movingAvg(cwh.qty, cwh.avgCostCents, q, q ? Math.round(inCost / q) : 0);
    cwh.qty += q;
    cwh.avgCostCents = newAvg;
    movements.push(mkMov(doc, { productId: comp.componentId, qty: q, unitPriceCents: 0 }, doc.warehouseId, 'in', cwh, inCost));
  }
}

/**
 * 过账（原子）：draft → posted。返回 { movements, doc }。
 * @param {object} doc 待过账单据（草稿）
 */
function postDocument(doc) {
  return store.withLock('inv:ledger', () => {
    const saved = store.readDocuments({ id: doc.id })[0];
    if (!saved) throw new Error('单据不存在');
    if (saved.status !== domain.DRAFT) throw new Error('只有草稿可过账');

    const rule = domain.ruleOf(saved.type);
    const products = store.readProducts();
    const settings = store.readSettings();
    const movements = [];
    const acctDelta = {}; // partnerId -> { rec, pay }

    const apply = (item) => {
      const stock = rule.stock;
      // stock === 'none'（收付款等）：不涉及库存/商品，跳过商品校验与库存操作
      if (stock === 'none') return;
      const p = products[item.productId];
      if (!p || p.isActive === false) throw new Error(`商品不存在或已停用: ${item.productId}`);
      if (stock === 'in' || stock === 'opening') {
        const wh = _whOf(p, saved.warehouseId);
        const newAvg = domain.movingAvg(wh.qty, wh.avgCostCents, item.qty, item.unitPriceCents);
        wh.qty += Number(item.qty);
        wh.avgCostCents = newAvg;
        item.costCents = item.amountCents;
        movements.push(mkMov(saved, item, saved.warehouseId, 'in', wh));
      } else if (stock === 'out') {
        const wh = _whOf(p, saved.warehouseId);
        _checkStock(wh, Number(item.qty), settings, `${p.name || p.code}`);
        const cost = wh.avgCostCents * Number(item.qty);
        wh.qty -= Number(item.qty);
        item.costCents = cost;
        movements.push(mkMov(saved, item, saved.warehouseId, 'out', wh, cost));
      } else if (stock === 'transfer') {
        const wh = _whOf(p, saved.warehouseId);
        _checkStock(wh, Number(item.qty), settings, `${p.name || p.code}`);
        const toWh = _whOf(p, saved.toWarehouseId);
        const qty = Number(item.qty);
        const inUnitCost = wh.avgCostCents;
        const cost = inUnitCost * qty;
        wh.qty -= qty;
        // 入仓均价应与原仓成本做移动加权混合，不能覆盖（否则入仓原有库存成本被错误抹掉）
        const newToAvg = domain.movingAvg(toWh.qty, toWh.avgCostCents, qty, inUnitCost);
        toWh.qty += qty;
        toWh.avgCostCents = newToAvg;
        item.costCents = cost;
        movements.push(mkMov(saved, item, saved.warehouseId, 'out', wh, cost));
        movements.push(mkMov(saved, item, saved.toWarehouseId, 'in', toWh, cost));
      } else if (stock === 'adjust') {
        const wh = _whOf(p, saved.warehouseId);
        const q = Number(item.qty);
        if (q >= 0) {
          const inCost = item.unitPriceCents || wh.avgCostCents;
          const newAvg = domain.movingAvg(wh.qty, wh.avgCostCents, q, inCost);
          wh.qty += q;
          wh.avgCostCents = newAvg;
          item.costCents = Math.round(q * inCost);
          item.amountCents = Math.round(q * inCost);
          movements.push(mkMov(saved, item, saved.warehouseId, 'in', wh, item.costCents));
        } else {
          _checkStock(wh, -q, settings, `${p.name || p.code}`);
          const lossCost = Math.round(-q * wh.avgCostCents);
          item.costCents = lossCost;
          item.amountCents = lossCost; // 损失金额（正），与导出/对账一致
          wh.qty += q; // q 为负 → 减
          // 流水以正数记录（方向=out 表示减少），保持 unitCost/方向语义一致，确保红冲可正确反向回滚
          movements.push(mkMov(saved, { ...item, qty: -q }, saved.warehouseId, 'out', wh, lossCost));
        }
      } else if (stock === 'assembly') {
        _applyAssembly(saved, item, products, settings, movements);
      } else if (stock === 'disassembly') {
        _applyDisassembly(saved, item, products, settings, movements);
      }
    };

    for (const it of saved.items) apply(it);

    // 往来影响（声明式）
    const arAp = rule.arAp;
    if (arAp !== 'none') {
      const pId = saved.partnerId;
      // opening（期初库存）允许无往来单位：纯库存初始化，无应收应付
      if (arAp === 'opening' && !pId) { /* 跳过往来累计 */ }
      else {
        if (!pId) throw new Error('单据缺少往来单位');
        const total = saved.items.reduce((s, it) => s + Number(it.amountCents || 0), 0);
        const d = acctDelta[pId] = acctDelta[pId] || { rec: 0, pay: 0 };
        if (arAp === 'payable+') d.pay += total;
        else if (arAp === 'payable-') d.pay -= total;
        else if (arAp === 'receivable+') d.rec += total;
        else if (arAp === 'receivable-') d.rec -= total;
        else if (arAp === 'receipt') d.rec -= total;
        else if (arAp === 'payment') d.pay -= total;
        else if (arAp === 'opening') {
          // 期初往来：仅由该 partner 的"首张已过账 opening 单"承担其期初字段值，多张不重复累加
          const pt = store.readPartners()[pId];
          if (pt) {
            const hasOther = store.readDocuments({ type: 'opening', status: domain.POSTED }).some((x) => x.id !== saved.id && x.partnerId === pId);
            if (!hasOther) { d.rec += Number(pt.openingReceivableCents || 0); d.pay += Number(pt.openingPayableCents || 0); }
          }
        }
      }
    }

    // 落库
    const accounts = store.readAccounts();
    for (const [pid, d] of Object.entries(acctDelta)) {
      const a = accounts[pid] = accounts[pid] || { receivableCents: 0, payableCents: 0 };
      a.receivableCents += d.rec;
      a.payableCents += d.pay;
    }
    store.writeProducts(products);
    store.writeAccounts(accounts);
    for (const m of movements) store.appendMovement(m);
    saved.status = domain.POSTED;
    saved.postedAt = new Date().toISOString();
    saved.items = saved.items.map((it) => ({ ...it }));
    store.writeDocument(saved);

    const b = broadcaster();
    b('inventory:stock', { docId: saved.id, docNo: saved.no, type: saved.type });
    return { movements, doc: saved };
  });
}

/**
 * 作废/红冲（原子）：posted → void。自动生成反向流水并回滚库存/往来。
 */
function voidDocument(id, reason) {
  return store.withLock('inv:ledger', () => {
    const saved = store.readDocuments({ id })[0];
    if (!saved) throw new Error('单据不存在');
    if (saved.status !== domain.POSTED) throw new Error('只有已过账单据可作废');
    if (!reason || !String(reason).trim()) throw new Error('作废必须填写原因');

    // 读取该单据原始流水，逐条反向
    const origMovs = store.readMovements({}).filter((m) => m.docId === id);
    const products = store.readProducts();
    const accounts = store.readAccounts();
    const revMovs = [];
    const acctDelta = {};

    for (const m of origMovs) {
      const p = products[m.productId];
      if (!p) continue;
      const wh = _whOf(p, m.warehouseId);
      const absQty = Math.abs(m.qty); // 以绝对值反向，兼容负盘点等 qty 为负的历史流水
      const revDir = m.direction === 'in' ? 'out' : 'in';
      if (revDir === 'out') {
        // 原入库 → 反冲：按绝对值移除数量（不改均价）
        wh.qty -= absQty;
      } else {
        // 原出库 → 反冲：按原出库单价回补库存（绝对值）
        const newAvg = domain.movingAvg(wh.qty, wh.avgCostCents, absQty, m.unitCostCents);
        wh.qty += absQty;
        wh.avgCostCents = newAvg;
      }
      revMovs.push({ ...mkMov(saved, { productId: m.productId, qty: absQty, unitPriceCents: m.unitCostCents }, m.warehouseId, revDir, wh, m.amountCents), docNo: saved.no, docType: saved.type, id: uid('mov') });
    }

    // 往来反向（依据原始单据的往来类型）
    const rule = domain.ruleOf(saved.type);
    const arAp = rule.arAp;
    if (arAp !== 'none' && saved.partnerId) {
      const total = saved.items.reduce((s, it) => s + Number(it.amountCents || 0), 0);
      const d = acctDelta[saved.partnerId] = acctDelta[saved.partnerId] || { rec: 0, pay: 0 };
      if (arAp === 'payable+') d.pay -= total;
      else if (arAp === 'payable-') d.pay += total;
      else if (arAp === 'receivable+') d.rec -= total;
      else if (arAp === 'receivable-') d.rec += total;
      else if (arAp === 'receipt') d.rec += total;
      else if (arAp === 'payment') d.pay += total;
      else if (arAp === 'opening') {
        // 红冲期初往来：当该 partner 无其他已过账 opening 单时，移除其期初字段值（与 postDocument 对称）
        const pt = store.readPartners()[saved.partnerId];
        if (pt) {
          const hasOther = store.readDocuments({ type: 'opening', status: domain.POSTED }).some((x) => x.id !== saved.id && x.partnerId === saved.partnerId);
          if (!hasOther) { d.rec -= Number(pt.openingReceivableCents || 0); d.pay -= Number(pt.openingPayableCents || 0); }
        }
      }
    }

    store.writeProducts(products);
    for (const [pid, d] of Object.entries(acctDelta)) {
      const a = accounts[pid] = accounts[pid] || { receivableCents: 0, payableCents: 0 };
      a.receivableCents += d.rec;
      a.payableCents += d.pay;
    }
    store.writeAccounts(accounts);
    for (const m of revMovs) store.appendMovement(m);

    saved.status = domain.VOID;
    saved.voidedAt = new Date().toISOString();
    saved.voidReason = String(reason).trim();
    store.writeDocument(saved);

    const b = broadcaster();
    b('inventory:stock', { docId: saved.id, docNo: saved.no, type: saved.type, void: true });
    return { movements: revMovs, doc: saved };
  });
}

module.exports = { postDocument, voidDocument, uid };
