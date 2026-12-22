/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Accounts — 往来账（应收/应付 + recompute 重放）
//
// 余额快照存 data/inventory/accounts.json（性能优化）；真相源是单据流水。
// recomputeAccounts() 从 posted 单据按声明式规则重放全部往来余额，
// 供对账修复（崩溃/手工改库自愈，v1.2 R3）。
// ============================================================

'use strict';

const store = require('./store');
const domain = require('./domain');

function _applyRule(accounts, partnerId, arAp, total) {
  const a = accounts[partnerId] = accounts[partnerId] || { receivableCents: 0, payableCents: 0 };
  if (arAp === 'payable+') a.payableCents += total;
  else if (arAp === 'payable-') a.payableCents -= total;
  else if (arAp === 'receivable+') a.receivableCents += total;
  else if (arAp === 'receivable-') a.receivableCents -= total;
  else if (arAp === 'receipt') a.receivableCents -= total;
  else if (arAp === 'payment') a.payableCents -= total;
}

/**
 * 从 posted 单据重放往来余额（void 单据不参与——红冲流水已抵消）。
 */
function recomputeAccounts() {
  return store.withLock('inv:ledger', () => {
    const accounts = {};
    const docs = store.readDocuments({ status: domain.POSTED });
    const seenOpening = new Set(); // partnerId：期初往来每 partner 只计一次（首张 opening 单）
    for (const d of docs) {
      const rule = domain.ruleOf(d.type);
      const arAp = rule.arAp;
      if (arAp === 'none' || !d.partnerId) continue;
      const total = d.items.reduce((s, it) => s + Number(it.amountCents || 0), 0);
      if (arAp === 'opening') {
        if (seenOpening.has(d.partnerId)) continue;
        seenOpening.add(d.partnerId);
        const pt = store.readPartners()[d.partnerId];
        const a = accounts[d.partnerId] = accounts[d.partnerId] || { receivableCents: 0, payableCents: 0 };
        if (pt) { a.receivableCents += Number(pt.openingReceivableCents || 0); a.payableCents += Number(pt.openingPayableCents || 0); }
      } else {
        _applyRule(accounts, d.partnerId, arAp, total);
      }
    }
    store.writeAccounts(accounts);
    return accounts;
  });
}

/**
 * 账龄（应收）：按业务单据日期分桶。返回 partnerId -> { buckets: [{bucket, amountCents}] }
 * 简化模型：应收余额 = sales_shipment(+)/sales_return(-)/receipt(-) 按日期累计分桶。
 * @param {string} [asOf] 截至日期 YYYY-MM-DD（默认今天）
 */
function agingByPartner(asOf) {
  const asOfDate = asOf || new Date().toISOString().slice(0, 10);
  const asOfMs = Date.parse(asOfDate);
  const buckets = ['0-30', '31-60', '61-90', '90+'];
  const out = {};
  const docs = store.readDocuments({ status: domain.POSTED });
  for (const d of docs) {
    const rule = domain.ruleOf(d.type);
    const arAp = rule.arAp;
    if (!d.partnerId) continue;
    if (arAp !== 'receivable+' && arAp !== 'receivable-' && arAp !== 'receipt') continue;
    const total = d.items.reduce((s, it) => s + Number(it.amountCents || 0), 0);
    const days = Math.max(0, Math.floor((asOfMs - Date.parse(d.date)) / 86400000));
    const bucket = days <= 30 ? '0-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+';
    const o = out[d.partnerId] = out[d.partnerId] || { buckets: buckets.map((b) => ({ bucket: b, amountCents: 0 })) };
    const target = o.buckets.find((b) => b.bucket === bucket);
    if (target) target.amountCents += arAp === 'receivable+' ? total : -total;
  }
  return out;
}

module.exports = { recomputeAccounts, agingByPartner };
