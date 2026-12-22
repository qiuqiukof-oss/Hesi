/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 多维表格存储层单测（CRUD + BM25 搜索 + 字段校验）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const store = require('../lib/table-store');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-tables-test-'));
process.env.HESI_DATA_DIR = TMP;

let tableId;

before(() => {
  const t = store.createTable({
    name: '测试表',
    fields: [
      { name: '任务', type: 'text' },
      { name: '状态', type: 'singleSelect', options: ['进行中', '已完成'] },
      { name: '进度', type: 'number' },
      { name: '截止', type: 'date' },
      { name: '重要', type: 'checkbox' },
    ],
  });
  tableId = t.id;
});

after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('createTable + listTables', () => {
  const list = store.listTables();
  assert.ok(list.find((t) => t.id === tableId));
});

test('addRecord 按字段名写入并校验类型', async () => {
  const rec = await store.addRecord(tableId, { 任务: '写周报', 状态: '进行中', 进度: '75', 截止: '2026-08-10', 重要: true });
  assert.ok(rec);
  assert.equal(rec.fields[Object.keys(rec.fields)[1]], '进行中'); // 状态
  // number 字符串 → 数字
  const fieldsArr = store.getTable(tableId).fields;
  const progField = fieldsArr.find((f) => f.name === '进度');
  assert.equal(rec.fields[progField.id], 75);
});

test('singleSelect 越界回落首选项', async () => {
  const rec = await store.addRecord(tableId, { 任务: '越界状态', 状态: '不存在的值' });
  const fieldsArr = store.getTable(tableId).fields;
  const stField = fieldsArr.find((f) => f.name === '状态');
  assert.equal(rec.fields[stField.id], '进行中');
});

test('updateRecord 修改值', async () => {
  const rec = await store.addRecord(tableId, { 任务: '待改' });
  const fieldsArr = store.getTable(tableId).fields;
  const taskField = fieldsArr.find((f) => f.name === '任务');
  const upd = await store.updateRecord(tableId, rec.id, { 任务: '已改' });
  assert.equal(upd.fields[taskField.id], '已改');
});

test('BM25 中文语义搜索命中', async () => {
  await store.addRecord(tableId, { 任务: '购买服务器带宽扩容', 状态: '进行中' });
  await store.addRecord(tableId, { 任务: '整理会议纪要与待办', 状态: '已完成' });
  const r = store.searchRecords(tableId, '服务器 带宽');
  assert.ok(r.length > 0);
  assert.ok(r[0].record.fields[Object.keys(r[0].record.fields)[0]].includes('服务器') ||
    JSON.stringify(r[0].record.fields).includes('服务器'));
});

test('并发 addRecord 不互相覆盖（per-id 串行队列）', async () => {
  const t = store.createTable({ name: '并发' });
  await Promise.all([
    store.addRecord(t.id, { 任务: 'A' }),
    store.addRecord(t.id, { 任务: 'B' }),
    store.addRecord(t.id, { 任务: 'C' }),
    store.updateRecord(t.id, null, { 任务: 'X' }), // 无此记录 → null，不应破坏队列
  ]);
  const recs = store.getRecords(t.id);
  assert.equal(recs.length, 3);
});

test('deleteRecord', async () => {
  const rec = await store.addRecord(tableId, { 任务: '待删除' });
  const ok = await store.deleteRecord(tableId, rec.id);
  assert.equal(ok, true);
  const after = store.getRecords(tableId);
  assert.ok(!after.find((x) => x.id === rec.id));
});

test('deleteTable', () => {
  const t = store.createTable({ name: '临时' });
  assert.equal(store.deleteTable(t.id), true);
  assert.equal(store.getTable(t.id), null);
});

test('无表搜索返回 null', () => {
  assert.equal(store.searchRecords('not-exist', 'x'), null);
});

test('addField / alterField / deleteField 字段变更', async () => {
  const t = store.createTable({ name: '字段变更测试', fields: [{ name: 'a', type: 'text' }] });
  const aId = t.fields[0].id;
  const rec = await store.addRecord(t.id, { a: 'x' });

  // addField：追加；同名（id/name）不重复
  const t1 = await store.addField(t.id, { name: 'b', type: 'number' });
  assert.ok(t1.fields.some((f) => f.name === 'b'));
  const dup = await store.addField(t.id, { name: 'b', type: 'number' });
  assert.equal(dup.fields.filter((f) => f.name === 'b').length, 1);

  // alterField：按 name 匹配改名/改类型；未知字段返回 null
  const t2 = await store.alterField(t.id, { name: 'b' }, { name: 'b2', type: 'checkbox' });
  const b2 = t2.fields.find((f) => f.name === 'b2');
  assert.ok(b2);
  assert.equal(b2.type, 'checkbox');
  assert.equal(await store.alterField(t.id, { name: 'zzz' }, { name: 'x' }), null);

  // deleteField：移除字段 + 清理记录残留值
  const t3 = await store.deleteField(t.id, { name: 'a' });
  assert.ok(!t3.fields.some((f) => f.name === 'a'));
  const recs = store.getRecords(t.id);
  assert.ok(!Object.prototype.hasOwnProperty.call(recs[0].fields, aId));
});

test('deleteRecords / batchUpdateRecords 批量操作', async () => {
  const t = store.createTable({ name: '批量测试', fields: [{ name: '状态', type: 'text' }] });
  const r1 = await store.addRecord(t.id, { 状态: 'a' });
  const r2 = await store.addRecord(t.id, { 状态: 'b' });
  const r3 = await store.addRecord(t.id, { 状态: 'c' });
  // 空 ids / 空 fields 幂等
  assert.equal(await store.deleteRecords(t.id, []), 0);
  assert.equal(await store.batchUpdateRecords(t.id, [r1.id], {}), 0);
  // 批量更新
  assert.equal(await store.batchUpdateRecords(t.id, [r1.id, r2.id], { 状态: 'x' }), 2);
  const stField = store.getTable(t.id).fields[0];
  const recs = store.getRecords(t.id);
  assert.equal(recs.find((x) => x.id === r1.id).fields[stField.id], 'x');
  // 未命中
  assert.equal(await store.deleteRecords(t.id, ['nope']), 0);
  // 批量删除
  assert.equal(await store.deleteRecords(t.id, [r1.id, r3.id]), 2);
  assert.equal(store.getRecords(t.id).length, 1);
  assert.equal(store.getRecords(t.id)[0].id, r2.id);
});
