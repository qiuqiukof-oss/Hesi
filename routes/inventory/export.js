/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Export — CSV 导出（商品 / 往来 / 期初库存 / 单据 / 流水）
//
// 与 import.js 互逆：
//   - product/partner/opening 表头与导入模板 KIND_COLUMNS 完全一致，
//     导出 → 修改 → 再导入可回读（互逆可回导，验证标准 2）。
//   - documents/movements 为数据交换用（网络互联 §3-④：对外数据交换）。
// 零依赖 CSV 序列化（引号包裹含逗号/引号/换行的字段）；UTF-8 BOM 兼容 Excel。
// ============================================================

'use strict';

const store = require('./store');
const domain = require('./domain');

const { KIND_COLUMNS } = require('./import');

const TYPE_CN = { normal: '普通', assembly: '组合件', component: '配件' };
const STATUS_CN = { draft: '草稿', posted: '已过账', void: '已作废' };
const DIR_CN = { in: '入', out: '出' };

function csvEscape(field) {
  const s = String(field == null ? '' : field);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvRow(cells) { return cells.map(csvEscape).join(','); }
function yuan(cents) { return ((Number(cents) || 0) / 100).toFixed(2); }
function stamp() { return new Date().toISOString().slice(0, 10).replace(/-/g, ''); }

function docTypeName(type) {
  const rule = domain.ruleOf(type);
  return (rule && rule.name) || type || '';
}
function partnerName(id) { return (store.readPartners()[id] || {}).name || ''; }
function whName(id) {
  const w = store.readWarehouses()[id];
  return w ? w.name : (id || '');
}
function categoryName(id) {
  if (!id) return '';
  const c = store.readCategories().find((x) => x.id === id);
  return c ? c.name : '';
}

// ── 各 kind 的行生成器 ──
function productRows() {
  const rows = [KIND_COLUMNS.product];
  for (const p of Object.values(store.readProducts())) {
    rows.push(csvRow([
      p.code, p.name, p.unit, TYPE_CN[p.type] || p.type, categoryName(p.categoryId),
      yuan(p.purchasePriceCents), yuan(p.salePriceCents), p.minStock || 0, p.maxStock || 0,
    ]));
  }
  return rows;
}

function partnerRows() {
  const rows = [KIND_COLUMNS.partner];
  for (const p of Object.values(store.readPartners())) {
    rows.push(csvRow([
      p.kind === 'supplier' ? '供应商' : '客户', p.name, p.contact || '', p.phone || '', p.address || '',
      yuan(p.openingReceivableCents), yuan(p.openingPayableCents),
    ]));
  }
  return rows;
}

function openingRows() {
  const rows = [KIND_COLUMNS.opening];
  for (const p of Object.values(store.readProducts())) {
    for (const [whId, st] of Object.entries(p.stock || {})) {
      if (Number(st.qty) > 0) {
        rows.push(csvRow([p.code, st.qty, yuan(st.avgCostCents), whName(whId)]));
      }
    }
  }
  return rows;
}

function documentRows() {
  const rows = [['单据号', '类型', '日期', '往来', '出库仓', '入库仓', '商品编码', '商品名称', '数量', '单价(元)', '金额(元)', '状态', '备注']];
  const products = store.readProducts();
  for (const d of store.readDocuments({})) {
    for (const it of d.items || []) {
      const p = products[it.productId] || {};
      rows.push(csvRow([
        d.no, docTypeName(d.type), d.date, partnerName(d.partnerId),
        whName(d.warehouseId), whName(d.toWarehouseId),
        p.code || it.productId, p.name || '', it.qty,
        yuan(it.unitPriceCents), yuan(it.amountCents),
        STATUS_CN[d.status] || d.status, d.remark || '',
      ]));
    }
  }
  return rows;
}

function movementRows() {
  const rows = [['时间', '日期', '单据号', '类型', '商品编码', '商品名称', '仓库', '方向', '数量', '单价(元)', '金额(元)', '结存', '成本(元)']];
  const products = store.readProducts();
  const mvs = store.readMovements({}).slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  for (const m of mvs) {
    const p = products[m.productId] || {};
    rows.push(csvRow([
      m.createdAt || '', m.date || '', m.docNo || '', docTypeName(m.docType),
      p.code || m.productId, p.name || '', whName(m.warehouseId),
      DIR_CN[m.direction] || m.direction, m.qty,
      yuan(m.unitCostCents), yuan(m.amountCents),
      m.balanceAfter, yuan(m.avgCostAfterCents),
    ]));
  }
  return rows;
}

const GENERATORS = {
  product: { filename: `inventory-products-${stamp()}.csv`, rows: productRows },
  partner: { filename: `inventory-partners-${stamp()}.csv`, rows: partnerRows },
  opening: { filename: `inventory-opening-${stamp()}.csv`, rows: openingRows },
  documents: { filename: `inventory-documents-${stamp()}.csv`, rows: documentRows },
  movements: { filename: `inventory-movements-${stamp()}.csv`, rows: movementRows },
};

/**
 * 导出 CSV。
 * @param {string} kind product | partner | opening | documents | movements
 * @returns {{ filename: string, csv: string }}
 */
function exportCsv(kind) {
  const g = GENERATORS[kind];
  if (!g) throw new Error(`未知导出类型: ${kind}（可选 ${Object.keys(GENERATORS).join('/')}）`);
  const rows = g.rows();
  return { filename: g.filename, csv: `${rows.map((r) => (Array.isArray(r) ? r.join(',') : r)).join('\r\n')  }\r\n` };
}

module.exports = { exportCsv, GENERATORS };
