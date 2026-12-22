/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// 协同编辑乐观锁（方案 A）回归测试：
//  - table-store 记录级 version 校验
//  - workspace-nodes 文档级 version 校验
// 隔离到临时数据目录，避免污染真实 data/。

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-ol-'));
process.env.HESI_DATA_DIR = tmp;

const store = require('../lib/table-store');
const nodes = require('../lib/workspace-nodes');

test('table-store: 乐观锁冲突应返回 conflict', async () => {
  const t = store.createTable({ name: 't', fields: [{ name: 'c', type: 'text' }] });
  const rec = await store.addRecord(t.id, { c: 'A' });
  assert.strictEqual(rec.version, 1, '新建记录 version 应为 1');

  // 用户甲基于 version=1 修改成功
  const r1 = await store.updateRecord(t.id, rec.id, { c: 'B' }, 1);
  assert.strictEqual(r1.version, 2);

  // 用户乙仍基于过期的 version=1 提交 → 冲突，且不应覆盖甲的结果
  const r2 = await store.updateRecord(t.id, rec.id, { c: 'C' }, 1);
  assert.ok(r2 && r2.conflict, '应返回冲突标记');
  assert.strictEqual(r2.current.version, 2, '冲突时返回甲修改后的最新版本号');

  // 用户乙用最新 version=2 重提 → 成功
  const r3 = await store.updateRecord(t.id, rec.id, { c: 'C' }, 2);
  assert.strictEqual(r3.version, 3);
  assert.strictEqual(Object.values(r3.fields)[0], 'C');
});

test('table-store: 不传 baseVersion 跳过校验（向后兼容旧客户端）', async () => {
  const t = store.createTable({ name: 't2' });
  const rec = await store.addRecord(t.id, {});
  const r = await store.updateRecord(t.id, rec.id, { x: 1 });
  assert.strictEqual(r.version, 2, '未带版本号时应自增并成功');
});

test('workspace-nodes: 乐观锁冲突应返回 conflict', async () => {
  const n = nodes.createNode({ kind: 'doc', name: 'd' });
  assert.strictEqual(n.version, 1, '新建节点 version 应为 1');

  const ok1 = await nodes.writeContent(n.id, '# v1', 1);
  assert.ok(ok1 && ok1.version === 2, '首次写入应返回 { version: 2 }');
  assert.strictEqual(nodes.getNode(n.id).version, 2, '写入后 version 自增');

  // 另一人用过期 version=1 提交 → 冲突
  const r2 = await nodes.writeContent(n.id, '# v2', 1);
  assert.ok(r2 && r2.conflict, '应返回冲突标记');
  assert.strictEqual(r2.current, '# v1', '冲突时返回服务端当前内容');

  // 用最新 version=2 重提 → 成功并返回新版本号
  const r3 = await nodes.writeContent(n.id, '# v3', 2);
  assert.ok(r3 && r3.version === 3, '成功应返回 { version: 3 }');
  assert.strictEqual(nodes.readContent(n.id), '# v3');
});

test('workspace-nodes: 不传 baseVersion 跳过校验（回滚等内部调用）', async () => {
  const n = nodes.createNode({ kind: 'doc', name: 'd2' });
  const ok = await nodes.writeContent(n.id, 'hello');
  assert.ok(ok && ok.version === 2, '不传 baseVersion 时跳过校验并成功返回版本（首次写自增到 2）');
});
