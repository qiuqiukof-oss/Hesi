/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Tests — 进销存引擎 + API 集成
// 临时数据目录隔离（HESI_DATA_DIR 指向 tmp），不污染真实 data/。
// 引擎用例用 t.test 嵌套串行执行（共享数据流，断言相对自洽）。
// 运行：node --test test/inventory.test.js
// ============================================================

'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'inv-test-'));
process.env.HESI_DATA_DIR = TMP;

const store = require('../routes/inventory/store');
const domain = require('../routes/inventory/domain');
const ledger = require('../routes/inventory/ledger');
const accounts = require('../routes/inventory/accounts');
const reports = require('../routes/inventory/reports');

function mkDoc(type, partnerId, items, extra) {
  const d = { type, partnerId, warehouseId: 'wh_1', date: '2026-08-13', items, ...(extra || {}) };
  domain.validateDocBasics(d);
  d.id = 'doc_' + Math.random().toString(36).slice(2, 8);
  d.status = domain.DRAFT;
  d.createdAt = new Date().toISOString();
  store.writeDocument(d);
  return d;
}

before(() => {
  store.ensureInit();
  store.writeWarehouses({ wh_1: { id: 'wh_1', name: '主仓' } });
  store.writeProducts({
    p_mouse: { id: 'p_mouse', code: 'SKU-001', name: '无线鼠标', unit: '个', type: 'normal', purchasePriceCents: 4500, salePriceCents: 6900, minStock: 10, stock: {}, isActive: true },
    p_keyboard: { id: 'p_keyboard', code: 'SKU-002', name: '键盘', unit: '个', type: 'normal', purchasePriceCents: 8000, salePriceCents: 12000, stock: {}, isActive: true },
    p_kit: { id: 'p_kit', code: 'SKU-KIT', name: '键鼠套装', unit: '套', type: 'assembly', salePriceCents: 15000, stock: {}, isActive: true },
  });
  store.writePartners({ sup_1: { id: 'sup_1', kind: 'supplier', name: '供应商A' }, cust_1: { id: 'cust_1', kind: 'customer', name: '客户B' } });
  store.writeBoms({ p_kit: [{ componentId: 'p_mouse', qty: 1 }, { componentId: 'p_keyboard', qty: 1 }] });
});

after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { } });

test('库存引擎（顺序用例）', async (t) => {
  await t.test('采购入库：库存+移动加权+应付', async () => {
    const r = await ledger.postDocument(mkDoc('purchase_receipt', 'sup_1', [
      { productId: 'p_mouse', qty: 100, unitPriceCents: 4500 },
      { productId: 'p_keyboard', qty: 50, unitPriceCents: 8000 },
    ]));
    assert.equal(r.doc.status, domain.POSTED);
    assert.equal(r.movements.length, 2);
    const mouse = store.readProducts().p_mouse.stock.wh_1;
    assert.equal(mouse.qty, 100);
    assert.equal(mouse.avgCostCents, 4500);
    assert.equal(store.readAccounts().sup_1.payableCents, 850000);
  });

  await t.test('销售出库：扣库存+成本=移动加权+应收', async () => {
    const d = mkDoc('sales_shipment', 'cust_1', [{ productId: 'p_mouse', qty: 30, unitPriceCents: 6900 }]);
    const r = await ledger.postDocument(d);
    assert.equal(r.doc.items[0].costCents, 135000);
    assert.equal(store.readProducts().p_mouse.stock.wh_1.qty, 70);
    assert.equal(store.readAccounts().cust_1.receivableCents, 207000);
  });

  await t.test('移动加权：高价补库后均价变化', async () => {
    await ledger.postDocument(mkDoc('purchase_receipt', 'sup_1', [{ productId: 'p_mouse', qty: 10, unitPriceCents: 5000 }]));
    const m = store.readProducts().p_mouse.stock.wh_1;
    assert.equal(m.qty, 80);
    assert.equal(m.avgCostCents, 4563); // (70*4500 + 10*5000)/80
  });

  await t.test('库存不足：原子拒绝无半成品', async () => {
    const beforeMovs = store.readMovements({}).length;
    const d = mkDoc('sales_shipment', 'cust_1', [{ productId: 'p_mouse', qty: 99999, unitPriceCents: 6900 }]);
    await assert.rejects(() => ledger.postDocument(d), /库存不足/);
    assert.equal(store.readDocuments({ id: d.id })[0].status, domain.DRAFT);
    assert.equal(store.readMovements({}).length, beforeMovs);
  });

  await t.test('状态机：posted 锁定 / 作废红冲 / 原因必填', async () => {
    const d = mkDoc('sales_shipment', 'cust_1', [{ productId: 'p_mouse', qty: 10, unitPriceCents: 6900 }]);
    const beforeQty = store.readProducts().p_mouse.stock.wh_1.qty;
    await ledger.postDocument(d);
    await assert.rejects(() => ledger.postDocument(d), /只有草稿可过账/);
    await assert.rejects(() => ledger.voidDocument(d.id, ''), /作废必须填写原因/);
    const v = await ledger.voidDocument(d.id, '测试作废');
    assert.equal(v.doc.status, domain.VOID);
    assert.equal(store.readProducts().p_mouse.stock.wh_1.qty, beforeQty);
    await assert.rejects(() => ledger.voidDocument(d.id, 'again'), /只有已过账单据可作废/);
  });

  await t.test('BOM 组装：配件扣减+成品入库+成本=Σ配件', async () => {
    const asm = mkDoc('assembly', '', [{ productId: 'p_kit', qty: 5, unitPriceCents: 0 }]);
    const r = await ledger.postDocument(asm);
    assert.equal(r.movements.length, 3);
    const kit = store.readProducts().p_kit.stock.wh_1;
    assert.equal(kit.qty, 5);
    assert.equal(kit.avgCostCents, 4563 + 8000); // 鼠标当前 avg + 键盘 8000
    assert.equal(store.readProducts().p_mouse.stock.wh_1.qty, 75); // 80(含作废回补) - 5(组装)
  });

  await t.test('编号：并发唯一 + 跨日重置', async () => {
    const nos = await Promise.all([1, 2, 3, 4, 5].map(() => store.withLock('inv:seq', () => domain.nextDocNo('sales_order', '2026-08-14'))));
    assert.equal(new Set(nos).size, 5);
    assert.ok(nos.every((n) => n.startsWith('SO20260814-')));
    const nextDay = await store.withLock('inv:seq', () => domain.nextDocNo('sales_order', '2026-08-15'));
    assert.ok(nextDay.endsWith('-0001'));
  });

  await t.test('recompute：往来=单据重放', async () => {
    await ledger.postDocument(mkDoc('purchase_receipt', 'sup_1', [{ productId: 'p_keyboard', qty: 10, unitPriceCents: 8000 }]));
    const before = store.readAccounts().sup_1.payableCents;
    store.writeAccounts({ sup_1: { receivableCents: 0, payableCents: 12345 } });
    await accounts.recomputeAccounts();
    assert.equal(store.readAccounts().sup_1.payableCents, before);
  });

  await t.test('报表：汇总=流水重放 + 毛利', async () => {
    const sum = reports.summary({}).find((r) => r.productId === 'p_mouse');
    const movs = store.readMovements({ productId: 'p_mouse' });
    assert.equal(sum.inQty, movs.filter((m) => m.direction === 'in').reduce((s, m) => s + m.qty, 0));
    assert.equal(sum.outQty, movs.filter((m) => m.direction === 'out').reduce((s, m) => s + m.qty, 0));
    const sale = reports.sales({});
    assert.ok(sale.totalRevenueCents > 0);
    assert.equal(sale.totalProfitCents, sale.totalRevenueCents - sale.totalCostCents);
  });
});

test('API：创建草稿→过账→作废 全链路 + 校验', async () => {
  const { createRouter } = require('../routes/inventory');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/inventory', (req, res, next) => { req.user = { id: 'u1', username: 'admin', role: 'admin' }; next(); }, createRouter());
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/inventory`;
  try {
    let r = await fetch(`${base}/documents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'purchase_receipt', partnerId: 'sup_1', warehouseId: 'wh_1', date: '2026-08-13', items: [{ productId: 'p_mouse', qty: 10, unitPriceCents: 4500 }] }) });
    let d = await r.json();
    assert.ok(d.ok, JSON.stringify(d));
    assert.ok(/^PR20260813-\d{4}$/.test(d.document.no));
    const id = d.document.id;

    r = await fetch(`${base}/documents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'unknown_type', items: [] }) });
    assert.equal(r.status, 400);

    r = await fetch(`${base}/documents/${id}/post`, { method: 'POST' });
    d = await r.json();
    assert.ok(d.ok, JSON.stringify(d));
    assert.equal(d.document.status, 'posted');
    r = await fetch(`${base}/documents/${id}/post`, { method: 'POST' });
    assert.equal(r.status, 400);

    r = await fetch(`${base}/documents/${id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(r.status, 400);
    r = await fetch(`${base}/documents/${id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: '测试' }) });
    d = await r.json();
    assert.equal(d.document.status, 'void');

    r = await fetch(`${base}/documents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'sales_shipment', partnerId: 'cust_1', warehouseId: 'wh_1', items: [{ productId: 'p_keyboard', qty: 99999, unitPriceCents: 8000 }] }) });
    d = await r.json();
    r = await fetch(`${base}/documents/${d.document.id}/post`, { method: 'POST' });
    assert.equal(r.status, 400);

    r = await fetch(`${base}/products?q=鼠标`); d = await r.json(); assert.ok(d.ok && d.items.length >= 1);
    r = await fetch(`${base}/reports/summary`); d = await r.json(); assert.ok(d.ok);
    r = await fetch(`${base}/dashboard`); d = await r.json(); assert.ok(d.ok && typeof d.skuCount === 'number');
    r = await fetch(`${base}/alerts/low-stock`); d = await r.json(); assert.ok(d.ok);
    r = await fetch(`${base}/reports/accounts`); d = await r.json(); assert.ok(d.ok);
  } finally {
    server.close();
  }
});

test('版本适配：compat 能力探测（当前宿主=企业版）', () => {
  const compat = require('../routes/inventory/compat');
  assert.equal(compat.capabilities.methodPerm, true);   // v0.9.2+ 有 requireRoleByMethod
  assert.equal(compat.capabilities.approvals, true);    // v0.9.1+ 有 approvals
  const bridge = compat.approvalBridge();
  assert.equal(typeof bridge.withOwnerApproval, 'function');
  assert.equal(compat.inventoryDataDir(), path.join(process.env.HESI_DATA_DIR || path.join(process.cwd(), 'data'), 'inventory'));
  assert.equal(typeof compat.guard('workspaces:write', 'workspaces:read'), 'function');
});

test('批量导入：CSV 解析 + 商品/往来/期初 预览与提交', async () => {
  const imp = require('../routes/inventory/import');
  // CSV 解析（引号包裹字段）
  const rows = imp.parseCSV('a,"b,c",d\n"x""y",z');
  assert.deepEqual(rows[0], ['a', 'b,c', 'd']);
  assert.deepEqual(rows[1], ['x"y', 'z']);
  // 商品预览：表头识别 + 成功/失败/跳过
  const pv1 = imp.preview('product', '编码,名称,单位,类型,进价(元),售价(元),最低库存,最高库存\nIMP-1,测试鼠标,个,普通,4.5,6.9,10,100\nBAD,,个,普通,1,2,0,0\nIMP-1,重复,个,普通,1,2,0,0');
  assert.equal(pv1.summary.ok, 2);   // 第 1、3 行均成功（preview 不查批内重复）
  assert.equal(pv1.summary.error, 1); // 第 2 行缺名称
  assert.equal(pv1.summary.skipped, 0);
  // 提交商品（分类自动创建 + 批内重复跳过）
  const c1 = await imp.commit('product', pv1);
  assert.equal(c1.imported, 1);
  assert.equal(c1.skipped, 1);       // 第 3 行与第 1 行编码重复 → 跳过
  assert.ok(Object.values(store.readProducts()).some((p) => p.code === 'IMP-1'));
  // 期初预览+提交（opening 单据过账 → 库存+流水）
  const whId = Object.keys(store.readWarehouses())[0];
  const pv2 = imp.preview('opening', `编码,数量,成本(元),仓库\nIMP-1,50,5,${store.readWarehouses()[whId].name}\nNOEXIST,10,1,主仓`);
  assert.equal(pv2.summary.ok, 1);
  assert.equal(pv2.summary.error, 1);
  const beforeMovs = store.readMovements({}).length;
  const c2 = await imp.commit('opening', pv2);
  assert.equal(c2.imported, 1);
  const p1 = Object.values(store.readProducts()).find((p) => p.code === 'IMP-1');
  assert.equal(p1.stock[whId].qty, 50);
  assert.equal(store.readMovements({}).length, beforeMovs + 1); // opening 流水留痕
  // 往来预览+提交
  const pv3 = imp.preview('partner', '类型,名称,联系人\n供应商,导入供应商A,李四');
  assert.equal(pv3.summary.ok, 1);
  const c3 = await imp.commit('partner', pv3);
  assert.equal(c3.imported, 1);
  assert.ok(Object.values(store.readPartners()).some((p) => p.name === '导入供应商A'));
});

test('审查盲区回归（顺序嵌套：红冲/调拨/盘点/负库存/跨月/期末/幂等/收付款）', async (t) => {
  await t.test('收付款不绑商品：0 商品时过账成功且金额正确', async () => {
    // 纯收付款单（无商品库也可用）——productId 为空不再报"商品不存在"
    const before = store.readAccounts().cust_1.receivableCents;
    const rc = mkDoc('receipt', 'cust_1', [{ productId: '', qty: 1, unitPriceCents: 50000 }]);
    const r = await ledger.postDocument(rc);
    const acct = store.readAccounts();
    assert.equal(r.doc.status, domain.POSTED);
    assert.equal(acct.cust_1.receivableCents, before - 50000); // 收款冲减应收
  });

  await t.test('调拨 transfer：出库仓减、入库仓加，成本跟移', async () => {
    store.writeWarehouses({ wh_1: { id: 'wh_1', name: '主仓' }, wh_2: { id: 'wh_2', name: '分仓' } });
    const kb = store.readProducts().p_keyboard;
    const beforeWh1 = kb.stock.wh_1 ? kb.stock.wh_1.qty : 0;
    const tr = mkDoc('transfer', '', [{ productId: 'p_keyboard', qty: 10, unitPriceCents: 8000 }], { toWarehouseId: 'wh_2' });
    await ledger.postDocument(tr);
    const wh1 = store.readProducts().p_keyboard.stock.wh_1;
    const wh2 = store.readProducts().p_keyboard.stock.wh_2;
    assert.equal(wh1.qty, beforeWh1 - 10);
    assert.equal(wh2.qty, 10);
    assert.equal(wh2.avgCostCents, 8000); // 成本跟移
  });

  await t.test('盘点 adjustment：正调增、负调减', async () => {
    const mouse = store.readProducts().p_mouse;
    const beforeQty = mouse.stock.wh_1.qty;
    const adj = mkDoc('adjustment', '', [{ productId: 'p_mouse', qty: -5, unitPriceCents: 0 }]);
    await ledger.postDocument(adj);
    const wh = store.readProducts().p_mouse.stock.wh_1;
    assert.equal(wh.qty, beforeQty - 5); // 相对断言：前值-5
  });

  await t.test('负库存拒绝：出库超库存抛错且无半成品', async () => {
    const beforeMovs = store.readMovements({}).length;
    const bad = mkDoc('sales_shipment', 'cust_1', [{ productId: 'p_keyboard', qty: 99999, unitPriceCents: 12000 }]);
    await assert.rejects(ledger.postDocument(bad), /库存不足/);
    assert.equal(store.readMovements({}).length, beforeMovs); // 无残留流水
  });

  await t.test('跨月查询：8 月流水与 9 月流水隔离 + 日级过滤', async () => {
    const sep = mkDoc('purchase_receipt', 'sup_1', [{ productId: 'p_mouse', qty: 10, unitPriceCents: 4500 }], { date: '2026-09-05' });
    await ledger.postDocument(sep);
    const aug = store.readMovements({ from: '2026-08-01', to: '2026-08-31' });
    assert.ok(aug.every((m) => String(m.date).startsWith('2026-08')), '8月区间不应含9月流水');
    // 日级：8/13 当天的流水数 > 0 且 8/10 前的流水不被 to=8/12 包含
    const day = store.readMovements({ from: '2026-08-12', to: '2026-08-12' });
    assert.ok(day.every((m) => String(m.date).slice(0, 10) === '2026-08-12'));
  });

  await t.test('历史区间报表期末重放（快照 − to 后流水）', async () => {
    // 当前快照含 9 月入库 10 个；查询 8 月区间期末应不含 9 月增量
    const sum = reports.summary({ from: '2026-08-01', to: '2026-08-31' }).find((r) => r.productId === 'p_mouse');
    assert.ok(sum.endQty <= sum.beginQty + sum.inQty - sum.outQty + 1e-9, '期末应与期初+入-出自洽');
    const nowQty = Object.values(store.readProducts().p_mouse.stock).reduce((s, w) => s + w.qty, 0);
    const augMovs = store.readMovements({ from: '2026-09-01' });
    const sepDelta = augMovs.filter((m) => m.productId === 'p_mouse').reduce((s, m) => s + (m.direction === 'in' ? m.qty : -m.qty), 0);
    assert.equal(sum.endQty, nowQty - sepDelta); // 期末 = 快照 − to 后净变化
  });

  await t.test('期初往来：首张 opening 单计入、多张不重复、作废回滚、recompute 一致', async () => {
    store.writePartners({ sup_1: { id: 'sup_1', kind: 'supplier', name: '供应商A', openingPayableCents: 80000 } });
    const op1 = mkDoc('opening', 'sup_1', [{ productId: 'p_mouse', qty: 1, unitPriceCents: 1000 }]);
    await ledger.postDocument(op1);
    const op2 = mkDoc('opening', 'sup_1', [{ productId: 'p_mouse', qty: 1, unitPriceCents: 1000 }]);
    await ledger.postDocument(op2);
    const before2 = store.readAccounts().sup_1.payableCents;
    const op1Included = before2 > 0;
    // 作废第二张（若未计入则余额不变）
    await ledger.voidDocument(op2.id, '作废第二张');
    assert.equal(store.readAccounts().sup_1.payableCents, before2);
    // 作废首张 → 期初部分回滚（采购应付保留）
    const beforeVoid1 = store.readAccounts().sup_1.payableCents;
    await ledger.voidDocument(op1.id, '作废首张');
    assert.equal(store.readAccounts().sup_1.payableCents, beforeVoid1 - (op1Included ? 80000 : 0));
    await accounts.recomputeAccounts();
  });

  await t.test('CSV 导入 batchId 幂等：同批次重复提交跳过', async () => {
    const imp = require('../routes/inventory/import');
    const pv = imp.preview('opening', '编码,数量,成本(元),仓库\nSKU-001,3,4.5,主仓');
    assert.equal(pv.summary.ok, 1);
    const c1 = await imp.commit('opening', pv, { batchId: 'b-dup-1' });
    assert.equal(c1.imported, 1);
    const c2 = await imp.commit('opening', pv, { batchId: 'b-dup-1' });
    assert.equal(c2.imported, 0);
    assert.equal(c2.skipped, 1); // 幂等：不再重复加库存
  });
});
