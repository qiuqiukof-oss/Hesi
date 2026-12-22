/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：低库存预警修复回归——minStock=0（未设预警线）的无货商品必须报。
// 历史误报：「仓库无货却回复库存充足」根因 = `p.minStock && qty <= p.minStock`
// 在 minStock=0 时恒 false → 无货商品漏报 → AI 断言「库存充足」。
// 修复：`qty <= (p.minStock || 0)`——无货（0≤0）与低于预警线都进清单。

'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_MODE = 'enterprise';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-lowstock-'));
process.env.HESI_DATA_DIR = tmp;

const store = require('../routes/inventory/store');
const { lowStockAlerts } = require('../routes/inventory/reports');
const aiTools = require('../routes/inventory/ai-tools');
const { ToolRegistry } = require('../routes/ai-tools/registry');
const toolRegistry = new ToolRegistry();
aiTools.register(toolRegistry);
const runLowStock = () => toolRegistry.execute('inventory_low_stock', {});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('lowStockAlerts: minStock=0 无货商品必须报（误报根因回归）', () => {
  store.ensureInit && store.ensureInit();
  store.writeProducts({
    p1: { id: 'p1', name: '无货未设预警线', code: 'A1', minStock: 0, stock: { w1: { qty: 0 } }, isActive: true },
    p2: { id: 'p2', name: '低于预警线', code: 'A2', minStock: 5, stock: { w1: { qty: 3 } }, isActive: true },
    p3: { id: 'p3', name: '充足', code: 'A3', minStock: 5, stock: { w1: { qty: 8 } }, isActive: true },
    p4: { id: 'p4', name: '停用商品', code: 'A4', minStock: 0, stock: { w1: { qty: 0 } }, isActive: false },
  });
  const low = lowStockAlerts();
  const codes = low.map((l) => l.code);
  assert.ok(codes.includes('A1'), 'minStock=0 的无货商品必须报（修复前漏报）');
  assert.ok(codes.includes('A2'), '低于预警线应报');
  assert.ok(!codes.includes('A3'), '库存充足不报');
  assert.ok(!codes.includes('A4'), '停用商品不报');
  // 语义标记：无货商品 minStock 传 0，供 AI 区分「无货」与「低于预警线」
  const a1 = low.find((l) => l.code === 'A1');
  assert.strictEqual(a1.qty, 0);
  assert.strictEqual(a1.minStock, 0);
});

test('无商品数据：工具如实报告，禁止断言库存充足（误报另一根因）', async () => {
  store.writeProducts({});
  const r1 = await runLowStock();
  assert.ok(r1.includes('暂无商品数据'), '无数据应如实报告（实际: ' + r1 + '）');
  assert.ok(!/充足|无需处理/i.test(r1), '禁止断言库存充足');
  const r2 = await toolRegistry.execute('inventory_query', { question: '查库存' });
  assert.ok(r2.includes('暂无商品数据'), 'query 无数据也应如实报告');
  assert.ok(!/充足/i.test(r2), 'query 禁止断言充足');
});

test('inventoryLowStock 工具：区分无货/低于预警线，空结果如实报告', async () => {
  // 自建数据（前序用例可能清空了商品）→ 回复应含「无货」标记
  store.writeProducts({
    p1: { id: 'p1', name: '无货未设预警线', code: 'A1', minStock: 0, stock: { w1: { qty: 0 } }, isActive: true },
  });
  const r1 = await runLowStock();
  assert.ok(r1.includes('无货'), '无货商品应标记（实际: ' + r1.slice(0, 80) + '）');
  assert.ok(r1.includes('A1'), '应含无货商品编码');
  // 清空商品 → 无数据如实报告（不编造「库存充足」）
  store.writeProducts({});
  const r2 = await runLowStock();
  assert.ok(/暂无商品数据|无任何需要补货/.test(r2), '无数据/空结果应如实报告（实际: ' + r2 + '）');
  assert.ok(!/充足|无需处理/i.test(r2), '禁止断言库存充足/无需处理');
});
