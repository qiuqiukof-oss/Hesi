/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// 审批闸闭环测试：超阈值过账挂起 → 批准续跑；作废强制审批 → 驳回；
// 未超阈值直接执行；非管理员批准被拒。全程隔离数据目录（HESI_DATA_DIR）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.AUTH_MODE = 'enterprise'; // 审批闸只在企业模式触发（运行时读 env）

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-inv-approval-'));
process.env.HESI_DATA_DIR = tmp;

const { createRouter } = await import('../routes/inventory/index.js');

/** 造一个测试服务：/api/inventory 下挂进销存路由，req.user 由中间件注入 */
async function startServer(user) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/api/inventory', createRouter());
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}/api/inventory`;
  return { srv, base };
}
async function api(base, method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json };
}

const BOSS = { username: 'boss', role: 'admin' };
const STAFF = { username: 'staff', role: 'user' };

let srv;
let srvStaff;
let base;
let baseStaff; // 员工发起侧（企业版语义：admin 豁免审批，员工发起才触发挂起）
let productId;
let warehouseId;
let partnerId;

before(async () => {
  ({ srv, base } = await startServer(BOSS));
  ({ srv: srvStaff, base: baseStaff } = await startServer(STAFF));
  // 基础资料：仓库 / 商品 / 往来
  const wh = await api(base, 'POST', '/warehouses', { name: '主仓' });
  warehouseId = wh.json.warehouse.id;
  const p = await api(base, 'POST', '/products', { code: 'P001', name: '测试鼠标', purchasePriceCents: 100, salePriceCents: 200, unit: '个' });
  productId = p.json.product.id;
  const pt = await api(base, 'POST', '/partners', { name: '供应商A', kind: 'supplier' });
  partnerId = pt.json.partner.id;
});

after(async () => {
  srv.close();
  if (srvStaff) srvStaff.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 建一张采购入库草稿：qty × unitPriceCents 分 */
async function createDraft(qty, unitPriceCents) {
  const r = await api(base, 'POST', '/documents', {
    type: 'purchase_receipt', partnerId, warehouseId,
    date: new Date().toISOString().slice(0, 10),
    items: [{ productId, qty, unitPriceCents }],
  });
  assert.equal(r.status, 200, `建单失败: ${JSON.stringify(r.json)}`);
  return r.json.document;
}

test('超阈值过账被挂起 → 批准后续跑完成', async () => {
  // 阈值 1 元（100 分）；单据 2×100=200 分 > 阈值 → 应挂起
  await api(base, 'PUT', '/settings', { approvalThresholdCents: 100 });
  const d = await createDraft(2, 100);
  const post = await api(baseStaff, 'POST', `/documents/${d.id}/post`);
  assert.equal(post.status, 200);
  assert.equal(post.json.pending, true, '超阈值过账应进入待审批');
  assert.ok(post.json.approvalId, '应返回 approvalId');
  // 单据仍未过账
  const before = await api(base, 'GET', `/documents/${d.id}`);
  assert.equal(before.json.document.status, 'draft', '挂起期间单据不得过账');
  // 老板面板看到 1 条待审批
  const list = await api(base, 'GET', '/approvals');
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1, '应有 1 条待审批');
  // 批准 → 执行器续跑过账
  const ok = await api(base, 'POST', `/approvals/${post.json.approvalId}/approve`, { reason: '同意' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  const afterDoc = await api(base, 'GET', `/documents/${d.id}`);
  assert.equal(afterDoc.json.document.status, 'posted', '批准后应完成过账');
});

test('作废强制审批 → 驳回后单据保持原状', async () => {
  // 阈值调 0（不按金额触发），作废仍强制审批
  await api(base, 'PUT', '/settings', { approvalThresholdCents: 0 });
  const d = await createDraft(1, 50);
  const post = await api(baseStaff, 'POST', `/documents/${d.id}/post`);
  assert.equal(post.json.pending, undefined, '未超阈值过账应直接执行');
  assert.equal(post.json.document.status, 'posted');
  // 作废 → 强制审批（sensitive）
  const v = await api(baseStaff, 'POST', `/documents/${d.id}/void`, { reason: '录错' });
  assert.equal(v.status, 200);
  assert.equal(v.json.pending, true, '作废应强制进入待审批');
  // 驳回
  const rej = await api(base, 'POST', `/approvals/${v.json.approvalId}/reject`, { reason: '不同意' });
  assert.equal(rej.status, 200);
  assert.equal(rej.json.approval.status, 'rejected');
  // 单据仍为 posted（未被作废）
  const doc = await api(base, 'GET', `/documents/${d.id}`);
  assert.equal(doc.json.document.status, 'posted', '驳回后单据不得作废');
  assert.equal(doc.json.document.voidedAt, null);
});

test('未超阈值过账直接执行（不挂起）', async () => {
  await api(base, 'PUT', '/settings', { approvalThresholdCents: 10000 });
  const d = await createDraft(1, 50); // 50 分 < 10000 分
  const post = await api(baseStaff, 'POST', `/documents/${d.id}/post`);
  assert.equal(post.json.pending, undefined);
  assert.equal(post.json.document.status, 'posted', '未超阈值应直接过账');
});

test('非管理员/负责人批准被拒（403）', async () => {
  await api(base, 'PUT', '/settings', { approvalThresholdCents: 100 });
  const d = await createDraft(2, 100);
  const post = await api(baseStaff, 'POST', `/documents/${d.id}/post`);
  assert.equal(post.json.pending, true);
  // 普通员工尝试批准
  const { srv: srv2, base: base2 } = await startServer(STAFF);
  try {
    const r = await api(base2, 'POST', `/approvals/${post.json.approvalId}/approve`);
    assert.equal(r.status, 403, '普通员工不得批准');
  } finally {
    srv2.close();
  }
});
