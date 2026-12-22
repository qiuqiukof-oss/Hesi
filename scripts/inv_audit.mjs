/**
 * 进销存核心逻辑缺陷复现脚本（不触碰真实 data/，用临时目录）。
 * 运行：HESI_DATA_DIR=<tmp> node scripts/inv_audit.mjs
 */
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const require = createRequire(import.meta.url);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-audit-'));
process.env.HESI_DATA_DIR = TMP;
console.log('临时数据目录:', TMP);

const store = require(path.join(process.cwd(), 'routes/inventory/store.js'));
const domain = require(path.join(process.cwd(), 'routes/inventory/domain.js'));
const ledger = require(path.join(process.cwd(), 'routes/inventory/ledger.js'));

function mkProduct(id, name) {
  const map = store.readProducts();
  map[id] = {
    id, code: id, name, barcode: '', categoryId: '', type: 'normal',
    unit: '个', units: [], purchasePriceCents: 0, salePriceCents: 0,
    minStock: 0, maxStock: 0, stock: {}, isActive: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.writeProducts(map);
}
function mkWarehouse(id, name) {
  const map = store.readWarehouses();
  map[id] = { id, name, code: '', isActive: true, createdAt: new Date().toISOString() };
  store.writeWarehouses(map);
}
function mkPartner(id) {
  const map = store.readPartners();
  map[id] = { id, kind: 'supplier', name: id, contact: '', phone: '', address: '', openingReceivableCents: 0, openingPayableCents: 0, creditLimitCents: 0, isActive: true, createdAt: new Date().toISOString() };
  store.writePartners(map);
}
async function mkDoc(type, items, extra = {}) {
  const date = '2026-08-14';
  const no = await store.withLock('inv:seq', () => domain.nextDocNo(type, date));
  const doc = {
    id: 'doc_' + crypto.randomBytes(4).toString('hex'), no, type,
    status: domain.DRAFT, partnerId: extra.partnerId || '',
    warehouseId: extra.warehouseId || '', toWarehouseId: extra.toWarehouseId || '',
    date, refNo: '', remark: '', assemblyFeeCents: extra.assemblyFeeCents || 0,
    items: items.map((it) => ({ productId: it.productId, qty: it.qty, unitPriceCents: it.unitPriceCents || 0, amountCents: domain.lineAmountCents(it.qty, it.unitPriceCents || 0), costCents: 0 })),
    totals: { amountCents: items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents || 0), 0), taxCents: 0 },
    settleAmountCents: items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents || 0), 0),
    createdBy: 'audit', createdAt: new Date().toISOString(), postedAt: null, voidedAt: null, voidReason: '',
  };
  store.writeDocument(doc);
  return doc;
}
async function post(doc) {
  try {
    const r = await ledger.postDocument(doc);
    console.log(`  [post ${doc.no} -> status=${r.doc.status}, movements=${r.movements.length}]`);
    return r;
  } catch (e) { console.log('  [post 异常]', e.stack); throw e; }
}

let failures = 0;
function check(label, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  -> ' + detail}`);
  if (!cond) failures++;
}

// ───── 场景 1：调拨入非空仓，均价应 blend 而非覆盖 ─────
console.log('\n=== 场景1：调拨入非空仓均价 blend ===');
mkProduct('P1', 'A品');
mkPartner('SUP');
mkWarehouse('WA', '仓A');
mkWarehouse('WB', '仓B');
store.writeProducts((() => { const m = store.readProducts(); m.P1.stock.WB = { qty: 10, avgCostCents: 20000 }; return m; })());
await post(await mkDoc('purchase_receipt', [{ productId: 'P1', qty: 10, unitPriceCents: 10000 }], { warehouseId: 'WA', partnerId: 'SUP' }));
await post(await mkDoc('transfer', [{ productId: 'P1', qty: 4 }], { warehouseId: 'WA', toWarehouseId: 'WB' }));
const p1 = store.readProducts().P1.stock.WB;
const expectedBlend = Math.round((10 * 20000 + 4 * 10000) / 14);
check('调拨后仓B均价=blend', p1.avgCostCents === expectedBlend, `实际=${p1.avgCostCents} 期望=${expectedBlend}`);
check('调拨后仓B数量=14', p1.qty === 14, `实际=${p1.qty}`);

// ───── 场景 2：负盘点(报损) 过账 + 红冲 应能完整回滚 ─────
console.log('\n=== 场景2：负盘点过账 + 红冲回滚 ===');
mkProduct('P2', 'B品');
store.writeProducts((() => { const m = store.readProducts(); m.P2.stock[''] = { qty: 100, avgCostCents: 5000 }; return m; })());
const adj = await mkDoc('stocktake', [{ productId: 'P2', qty: -20, unitPriceCents: 5000 }], { warehouseId: '' });
await post(adj);
const afterPost = store.readProducts().P2.stock[''];
check('报损后数量=80', afterPost.qty === 80, `实际=${afterPost.qty}`);
const movs = store.readMovements({}).filter((m) => m.docId === adj.id);
check('报损流水 qty 为正(方向=out)', movs.length === 1 && movs[0].qty > 0, `mov=${JSON.stringify(movs)}`);
check('报损流水 unitCost 为正', movs.length === 1 && movs[0].unitCostCents > 0, `unitCostCents=${movs[0] && movs[0].unitCostCents}`);
await ledger.voidDocument(adj.id, '测试回滚');
const afterVoid = store.readProducts().P2.stock[''];
check('红冲后数量回到 100', afterVoid.qty === 100, `实际=${afterVoid.qty}`);
check('红冲后均价仍为 5000', afterVoid.avgCostCents === 5000, `实际=${afterVoid.avgCostCents}`);

// ───── 场景 3：组装单 均价/总成本一致性（无 1 分漂移）─────
console.log('\n=== 场景3：组装单成本一致性 ===');
mkProduct('FIN', '成品');
mkProduct('COMP', '配件');
store.writeProducts((() => { const m = store.readProducts(); m.COMP.stock[''] = { qty: 100, avgCostCents: 300 }; return m; })());
const boms = store.readBoms(); boms.FIN = [{ componentId: 'COMP', qty: 2 }]; store.writeBoms(boms);
const asm = await mkDoc('assembly', [{ productId: 'FIN', qty: 3 }], { warehouseId: '', assemblyFeeCents: 150 });
await post(asm);
const fin = store.readProducts().FIN.stock[''] || {};
const expectedUnit = Math.round(1950 / 3);
check('组装后成品均价=每件成本', fin.avgCostCents === expectedUnit, `实际=${fin.avgCostCents} 期望=${expectedUnit}`);
check('组装后成品数量=3', fin.qty === 3, `实际=${fin.qty}`);

console.log(`\n==== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ====`);
process.exit(failures === 0 ? 0 : 1);
