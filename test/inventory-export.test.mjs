/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// CSV 导出测试：三件套 + 单据/流水；与导入模板互逆可回导（验证标准 2）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-inv-export-'));
process.env.HESI_DATA_DIR = tmp;

const { createRouter } = await import('../routes/inventory/index.js');
const importer = await import('../routes/inventory/import.js');

let srv;
let base;
let productId;
let warehouseId;
let partnerId;
let docId;

before(async () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { req.user = { username: 'boss', role: 'admin' }; next(); });
  app.use('/api/inventory', createRouter());
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}/api/inventory`;

  const post = async (u, b) => (await fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  const wh = await post('/warehouses', { name: '主仓' });
  warehouseId = wh.warehouse.id;
  const p = await post('/products', { code: 'E001', name: '导出鼠标,无线', unit: '个', purchasePriceCents: 150, salePriceCents: 300, minStock: 5 });
  productId = p.product.id;
  const pt = await post('/partners', { name: '供应商B', kind: 'supplier' });
  partnerId = pt.partner.id;
  const d = await post('/documents', {
    type: 'purchase_receipt', partnerId, warehouseId,
    date: new Date().toISOString().slice(0, 10),
    items: [{ productId, qty: 10, unitPriceCents: 150 }],
  });
  docId = d.document.id;
  await post(`/documents/${docId}/post`); // 过账产生库存 + 流水
});

after(async () => { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function getCsv(kind) {
  const res = await fetch(`${base}/export?kind=${kind}`);
  assert.equal(res.status, 200, `导出 ${kind} 失败`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // UTF-8 BOM (EF BB BF)：text() 会自动剥离，这里直接验字节
  assert.deepEqual(Array.from(buf.slice(0, 3)), [0xEF, 0xBB, 0xBF], '应有 UTF-8 BOM');
  return new TextDecoder().decode(buf.slice(3));
}

test('product 导出：表头与导入模板一致且含数据', async () => {
  const csv = await getCsv('product');
  const lines = csv.trim().split('\r\n');
  assert.deepEqual(lines[0].split(','), importer.KIND_COLUMNS.product, '表头必须与导入模板一致');
  assert.ok(lines.some((l) => l.includes('E001') && l.includes('导出鼠标,无线') && l.includes('3.00')), '应含商品行（含逗号字段正确转义）');
});

test('partner 导出：表头与导入模板一致', async () => {
  const csv = await getCsv('partner');
  const lines = csv.trim().split('\r\n');
  assert.deepEqual(lines[0].split(','), importer.KIND_COLUMNS.partner);
  assert.ok(lines.some((l) => l.includes('供应商B')), '应含往来行');
});

test('opening 导出：反映当前库存（过账后）', async () => {
  const csv = await getCsv('opening');
  const lines = csv.trim().split('\r\n');
  assert.deepEqual(lines[0].split(','), importer.KIND_COLUMNS.opening);
  assert.ok(lines.some((l) => l.startsWith('E001,10,1.50,主仓')), '期初库存行：编码,数量,成本,仓库');
});

test('documents / movements 导出', async () => {
  const docs = await getCsv('documents');
  assert.ok(docs.includes('PR') && docs.includes('E001') && docs.includes('已过账'), '单据明细含过账行');
  const mvs = await getCsv('movements');
  assert.ok(mvs.includes('入') && mvs.includes('10') && mvs.includes('主仓'), '流水含入库行');
});

test('未知类型 400', async () => {
  const res = await fetch(`${base}/export?kind=unknown`);
  assert.equal(res.status, 400);
});

test('互逆回导：product 导出 → 导入 preview 零错误', async () => {
  const csv = await getCsv('product');
  const r = importer.preview('product', csv);
  // 已存在数据回导 = ok(新增) + skipped(幂等跳过)，不得有 error
  assert.equal(r.summary.error, 0, '导出数据回导不得有错误行');
  assert.equal(r.summary.ok + r.summary.skipped, 1, '全部行被接受（新增或幂等跳过）');
  // partner 同样可回导
  const pcsv = await getCsv('partner');
  const pr = importer.preview('partner', pcsv);
  assert.equal(pr.summary.error, 0);
  assert.equal(pr.summary.ok + pr.summary.skipped, 1);
});
