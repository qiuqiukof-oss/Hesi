/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Reports — 报表聚合（进销存汇总 / 销售毛利 / 采购 / 看板）
// 全部从真相源（movements + posted 单据）聚合，支持 recompute 对账。
// ============================================================

'use strict';

const store = require('./store');
const domain = require('./domain');

// to 的次日（YYYY-MM-DD），用于取"期末之后"的流水做快照反推
function _nextDay(dateStr) {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ── 进销存汇总（按商品×仓库）──
function summary(opts = {}) {
  const { from, to } = opts;
  const products = store.readProducts();
  const movs = store.readMovements({ from, to });
  const acc = {}; // productId -> { inQty, outQty, inAmount, outAmount }
  for (const m of movs) {
    const a = acc[m.productId] = acc[m.productId] || { inQty: 0, outQty: 0, inAmount: 0, outAmount: 0 };
    if (m.direction === 'in') { a.inQty += m.qty; a.inAmount += m.amountCents; }
    else { a.outQty += m.qty; a.outAmount += m.amountCents; }
  }
  // 历史区间（to 早于当前）：期末 = 当前快照 − to 之后全部流水（in 为正、out 为负的净变化）
  const afterDate = _nextDay(to);
  const after = {};
  if (afterDate) {
    for (const m of store.readMovements({ from: afterDate })) {
      after[m.productId] = (after[m.productId] || 0) + (m.direction === 'in' ? m.qty : -m.qty);
    }
  }
  const rows = [];
  for (const [pid, p] of Object.entries(products)) {
    const a = acc[pid] || { inQty: 0, outQty: 0, inAmount: 0, outAmount: 0 };
    // 期末 = 当前快照（全仓合计）− to 后净变化（无 to 时 after 为空，退化为快照）
    let endQty = 0, endValue = 0;
    for (const wh of Object.values(p.stock || {})) { endQty += wh.qty; endValue += wh.qty * wh.avgCostCents; }
    endQty -= (after[pid] || 0);
    const beginQty = endQty - a.inQty + a.outQty;
    rows.push({
      productId: pid,
      name: p.name, code: p.code, unit: p.unit,
      beginQty: Math.round(beginQty * 100) / 100,
      inQty: Math.round(a.inQty * 100) / 100,
      outQty: Math.round(a.outQty * 100) / 100,
      endQty: Math.round(endQty * 100) / 100,
      inAmountCents: a.inAmount,
      outAmountCents: a.outAmount,
      endValueCents: Math.round(endValue),
    });
  }
  return rows;
}

// ── 销售分析（排行 + 毛利）──
function sales(opts = {}) {
  const { from, to } = opts;
  const docs = store.readDocuments({ type: 'sales_shipment', status: domain.POSTED, from, to });
  const acc = {}; // productId -> { qty, revenue, cost }
  let totalRevenue = 0, totalCost = 0;
  for (const d of docs) {
    for (const it of d.items) {
      const a = acc[it.productId] = acc[it.productId] || { qty: 0, revenue: 0, cost: 0 };
      a.qty += Number(it.qty);
      a.revenue += Number(it.amountCents || 0);
      a.cost += Number(it.costCents || 0);
      totalRevenue += Number(it.amountCents || 0);
      totalCost += Number(it.costCents || 0);
    }
  }
  const products = store.readProducts();
  const rows = Object.entries(acc).map(([pid, a]) => {
    const p = products[pid] || {};
    return {
      productId: pid, name: p.name || pid, code: p.code || '',
      qty: Math.round(a.qty * 100) / 100,
      revenueCents: a.revenue, costCents: a.cost,
      profitCents: a.revenue - a.cost,
    };
  }).sort((x, y) => y.revenueCents - x.revenueCents);
  return { rows, totalRevenueCents: totalRevenue, totalCostCents: totalCost, totalProfitCents: totalRevenue - totalCost };
}

// ── 采购分析 ──
function purchase(opts = {}) {
  const { from, to } = opts;
  const docs = store.readDocuments({ type: 'purchase_receipt', status: domain.POSTED, from, to });
  const acc = {};
  let total = 0;
  for (const d of docs) {
    for (const it of d.items) {
      const a = acc[it.productId] = acc[it.productId] || { qty: 0, amount: 0 };
      a.qty += Number(it.qty);
      a.amount += Number(it.amountCents || 0);
      total += Number(it.amountCents || 0);
    }
  }
  const products = store.readProducts();
  const rows = Object.entries(acc).map(([pid, a]) => {
    const p = products[pid] || {};
    return { productId: pid, name: p.name || pid, code: p.code || '', qty: Math.round(a.qty * 100) / 100, amountCents: a.amount };
  }).sort((x, y) => y.amountCents - x.amountCents);
  return { rows, totalAmountCents: total };
}

// ── 经营看板 ──
function dashboard() {
  const products = store.readProducts();
  const accounts = store.readAccounts();
  const today = new Date().toISOString().slice(0, 10);
  let stockValue = 0, lowStock = 0, highStock = 0, skuCount = 0;
  for (const p of Object.values(products)) {
    if (p.isActive === false) continue;
    skuCount++;
    let qty = 0;
    for (const wh of Object.values(p.stock || {})) qty += wh.qty;
    for (const wh of Object.values(p.stock || {})) stockValue += wh.qty * wh.avgCostCents;
    if (p.minStock && qty <= p.minStock) lowStock++;
    if (p.maxStock && qty >= p.maxStock) highStock++;
  }
  const todaySales = sales({ from: today, to: today });
  const totalReceivable = Object.values(accounts).reduce((s, a) => s + (a.receivableCents || 0), 0);
  const totalPayable = Object.values(accounts).reduce((s, a) => s + (a.payableCents || 0), 0);
  return {
    todaySalesAmountCents: todaySales.totalRevenueCents,
    todayOrders: sales({ from: today, to: today }).rows.length,
    stockValueCents: Math.round(stockValue),
    skuCount,
    lowStock,
    highStock,
    totalReceivableCents: totalReceivable,
    totalPayableCents: totalPayable,
  };
}

// ── 低库存预警清单 ──
// 2026-08-14 修复：原 `p.minStock && qty <= p.minStock` 在 minStock=0（未设预警线）
// 时商品即使库存为 0（无货）也不会进清单 → AI 误报「库存充足」。改为
// `qty <= (p.minStock || 0)`：无货（0≤0）与低于预警线都报，语义=「需要补货」。
function lowStockAlerts() {
  const products = store.readProducts();
  const out = [];
  for (const p of Object.values(products)) {
    if (p.isActive === false) continue;
    let qty = 0;
    for (const wh of Object.values(p.stock || {})) qty += (wh && wh.qty) || 0;
    if (qty <= (p.minStock || 0)) {
      out.push({ productId: p.id, name: p.name, code: p.code, qty: Math.round(qty * 100) / 100, minStock: p.minStock || 0 });
    }
  }
  return out;
}

module.exports = { summary, sales, purchase, dashboard, lowStockAlerts };
