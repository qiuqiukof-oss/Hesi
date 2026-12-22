/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Import — CSV 批量导入（商品 / 往来单位 / 期初库存）
//
// 流程：preview 解析+逐行校验（返回成功/失败行+原因）→ 前端确认 → commit 入库。
//   - product：编码,名称,单位,类型,分类,进价(元),售价(元),最低库存,最高库存
//   - partner：类型,名称,联系人,电话,地址,期初应收(元),期初应付(元)
//   - opening：编码,数量,成本(元),仓库
// 零依赖 CSV 解析（支持引号包裹）；失败行跳过并报告；opening 走 opening 单据过账（留痕）。
// ============================================================

'use strict';

const crypto = require('crypto');
const store = require('./store');
const domain = require('./domain');
const ledger = require('./ledger');

function uid(prefix) { return `${prefix}_${crypto.randomBytes(6).toString('hex')}`; }

// ── 零依赖 CSV 解析（支持引号包裹字段、字段内逗号/换行）──
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === ',') {
      row.push(field.trim()); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field.trim()); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field.trim()); if (row.some((x) => x !== '')) rows.push(row); }
  return rows;
}

// ── 模板定义 ──
const KIND_COLUMNS = {
  product: ['编码', '名称', '单位', '类型', '分类', '进价(元)', '售价(元)', '最低库存', '最高库存'],
  partner: ['类型', '名称', '联系人', '电话', '地址', '期初应收(元)', '期初应付(元)'],
  opening: ['编码', '数量', '成本(元)', '仓库'],
};
const TYPE_MAP = { '普通': 'normal', '组合件': 'assembly', '配件': 'component', 'normal': 'normal', 'assembly': 'assembly', 'component': 'component' };

function _num(v) { const n = Number(String(v || '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : NaN; }

// ── 预览（逐行校验，不写库）──
function preview(kind, csvText) {
  const rows = parseCSV(csvText);
  const out = { summary: { ok: 0, error: 0, skipped: 0 }, rows: [] };
  if (!rows.length) return out;
  // 跳过表头行（首个字段与模板列名匹配）
  const col0 = String(rows[0][0] || '').trim();
  if (KIND_COLUMNS[kind].some((c) => c === col0)) rows.shift();

  const products = store.readProducts();
  const partners = store.readPartners();
  const warehouses = store.readWarehouses();

  rows.forEach((row, idx) => {
    const line = idx + 2; // 含表头
    const rec = { line, ok: true, error: '', data: null };
    try {
      if (kind === 'product') {
        const [code, name, unit, type, category, buy, sale, min, max] = row;
        if (!code || !name) throw new Error('编码/名称必填');
        if (Object.values(products).some((p) => p.code === code)) { rec.ok = false; rec.error = `编码已存在: ${code}`; out.summary.skipped++; return; }
        const t = TYPE_MAP[String(type || '普通').trim()] || 'normal';
        const b = _num(buy), s = _num(sale);
        if (Number.isNaN(b) || b < 0) throw new Error('进价非法');
        if (Number.isNaN(s) || s < 0) throw new Error('售价非法');
        rec.data = { code, name, unit: unit || '个', type: t, category: category || '', purchasePriceCents: Math.round(b * 100), salePriceCents: Math.round(s * 100), minStock: Math.max(0, _num(min) || 0), maxStock: Math.max(0, _num(max) || 0) };
      } else if (kind === 'partner') {
        const [k, name, contact, phone, address, recv, pay] = row;
        if (!name) throw new Error('名称必填');
        const kind2 = String(k || '').includes('供应商') ? 'supplier' : String(k || '').includes('客户') ? 'customer' : 'customer';
        if (Object.values(partners).some((p) => p.name === name && p.kind === kind2)) { rec.ok = false; rec.error = `往来单位已存在: ${name}`; out.summary.skipped++; return; }
        rec.data = { kind: kind2, name, contact: contact || '', phone: phone || '', address: address || '', openingReceivableCents: Math.round((_num(recv) || 0) * 100), openingPayableCents: Math.round((_num(pay) || 0) * 100) };
      } else if (kind === 'opening') {
        const [code, qty, cost, whName] = row;
        const p = Object.values(products).find((x) => x.code === code);
        if (!p) throw new Error(`商品编码不存在: ${code}`);
        const q = _num(qty);
        if (!(q > 0)) throw new Error('数量必须大于 0');
        const c = _num(cost);
        if (Number.isNaN(c) || c < 0) throw new Error('成本非法');
        const wh = Object.values(warehouses).find((w) => w.name === (whName || '').trim()) || Object.values(warehouses).find((w) => w.id === store.readSettings().defaultWarehouseId);
        if (!wh) throw new Error(`仓库不存在: ${whName || '(默认)'}`);
        rec.data = { productId: p.id, qty: q, costCents: Math.round(c * 100), warehouseId: wh.id };
      } else {
        throw new Error(`未知导入类型: ${kind}`);
      }
      out.summary.ok++;
    } catch (e) {
      rec.ok = false;
      rec.error = e.message;
      out.summary.error++;
    }
    out.rows.push(rec);
  });
  return out;
}

// ── 提交（对预览成功行入库；失败行跳过）──
// opts.batchId：前端生成的本次导入批次号（opening 幂等键，存单据 refNo；同批次重复提交直接跳过）
async function commit(kind, previewResult, opts = {}) {
  const okRows = previewResult.rows.filter((r) => r.ok);
  const report = { imported: 0, skipped: 0, failed: 0, details: [] };
  const batchId = String(opts.batchId || '').trim();
  try {
    if (kind === 'product') {
      const products = store.readProducts();
      const categories = store.readCategories();
      for (const r of okRows) {
        const d = r.data;
        if (Object.values(products).some((p) => p.code === d.code)) { report.skipped++; continue; }
        if (d.category) {
          let c = categories.find((x) => x.name === d.category);
          if (!c) { c = { id: uid('c'), name: d.category, parentId: '', createdAt: new Date().toISOString() }; categories.push(c); }
          d.categoryId = c.id;
        }
        const p = { id: uid('p'), code: d.code, name: d.name, unit: d.unit, type: d.type, categoryId: d.categoryId || '', barcode: '', purchasePriceCents: d.purchasePriceCents, salePriceCents: d.salePriceCents, minStock: d.minStock, maxStock: d.maxStock, stock: {}, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        products[p.id] = p;
        report.imported++;
      }
      store.writeProducts(products);
      store.writeCategories(categories);
    } else if (kind === 'partner') {
      const partners = store.readPartners();
      for (const r of okRows) {
        const d = r.data;
        if (Object.values(partners).some((p) => p.name === d.name && p.kind === d.kind)) { report.skipped++; continue; }
        const pt = { id: uid('ptn'), kind: d.kind, name: d.name, contact: d.contact, phone: d.phone, address: d.address, openingReceivableCents: d.openingReceivableCents, openingPayableCents: d.openingPayableCents, creditLimitCents: 0, isActive: true, createdAt: new Date().toISOString() };
        partners[pt.id] = pt;
        report.imported++;
      }
      store.writePartners(partners);
    } else if (kind === 'opening') {
      // 幂等：同批次（batchId）已提交过 → 整批跳过（防双击/网络重试重复加库存）
      if (batchId && store.readDocuments({ type: 'opening' }).some((d) => d.refNo === batchId)) {
        report.skipped += okRows.length;
        return report;
      }
      // 聚合（商品×仓库）→ 每仓库生成一张 opening 单据 → 过账（原子、留痕）
      const agg = {};
      for (const r of okRows) {
        const d = r.data;
        const key = `${d.productId}|${d.warehouseId}`;
        if (!agg[key]) agg[key] = { qty: 0, costSum: 0 };
        agg[key].qty += d.qty;
        agg[key].costSum += d.qty * d.costCents;
      }
      const byWh = {};
      for (const [key, a] of Object.entries(agg)) {
        const [productId, warehouseId] = key.split('|');
        if (!byWh[warehouseId]) byWh[warehouseId] = [];
        byWh[warehouseId].push({ productId, qty: a.qty, unitPriceCents: a.qty ? Math.round(a.costSum / a.qty) : 0, amountCents: 0 });
      }
      const date = new Date().toISOString().slice(0, 10);
      let total = 0;
      for (const [whId, its] of Object.entries(byWh)) {
        for (const it of its) it.amountCents = domain.lineAmountCents(it.qty, it.unitPriceCents);
        // 2026-08-14 修复：withLock 返回 Promise，此前未 await → doc.no 被序列化成 {}，
        // 期初导入单据编号全丢（且编号未走锁内取号，多单并发同号风险）。
        const no = await store.withLock('inv:seq', () => domain.nextDocNo('opening', date));
        const doc = {
          id: uid('doc'), no, type: 'opening', status: domain.DRAFT,
          partnerId: '', warehouseId: whId,
          toWarehouseId: '', date, refNo: batchId, remark: '批量期初导入',
          items: its, totals: { amountCents: its.reduce((s, it) => s + it.amountCents, 0), taxCents: 0 },
          settleAmountCents: its.reduce((s, it) => s + it.amountCents, 0),
          createdBy: 'import', createdAt: new Date().toISOString(), postedAt: null, voidedAt: null, voidReason: '',
        };
        store.writeDocument(doc);
        await ledger.postDocument(doc);
        total += its.length;
      }
      report.imported = total;
    }
  } catch (e) {
    report.error = e.message;
  }
  return report;
}

module.exports = { parseCSV, preview, commit, KIND_COLUMNS };
