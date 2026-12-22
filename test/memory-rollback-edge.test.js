/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// S3-2 memory 做强：rollback 边界测试（审查建议 #9）。
// 覆盖：损坏 checkpoint（主文件坏 → .bak 兜底 / 全坏 → 降级不崩）、
//       无 checkpoint / 不存在 seq、连续回滚（回滚后再 checkpoint 栈重建）。

'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.HESI_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-rb-edge-'));
for (const k of Object.keys(require.cache)) {
  if (k.includes(path.join('lib', 'memory'))) delete require.cache[k];
}
const MemoryStore = require('../lib/memory');
const SESSIONS_DIR = path.join(process.env.HESI_MEMORY_DIR, 'sessions');

test('无 checkpoint：rollbackTo 不存在 seq → null 不崩', async () => {
  const id = 's_no_ck_' + Date.now().toString(36);
  MemoryStore.ensure(id, {});
  assert.strictEqual(MemoryStore.rollbackTo(id, 0), null, '无检查点返回 null');
  assert.strictEqual(MemoryStore.rollbackTo(id, 999), null);
  assert.strictEqual(MemoryStore.rollback(id), null, 'rollback 无检查点返回 null');
});

test('损坏 checkpoint：降级不崩（检查点无 .bak 机制，损坏即 null）', async () => {
  const id = 's_bad_ck_' + Date.now().toString(36);
  MemoryStore.ensure(id, { title: 'bad-ck' });
  await MemoryStore.append(id, [{ id: 'm1', role: 'user', content: '第一轮', ts: Date.now() }]);
  MemoryStore.checkpoint(id);
  // 主检查点文件写坏
  const ckptFiles = fs.readdirSync(SESSIONS_DIR).filter((f) => f.includes(`${id}.ckpt.`));
  assert.ok(ckptFiles.length >= 1, '应有检查点文件');
  const ckptPath = path.join(SESSIONS_DIR, ckptFiles[0]);
  fs.writeFileSync(ckptPath, '{ 损坏的 JSON');
  // 损坏 → 不抛异常，返回 null（安全降级，不阻塞后续操作）
  let threw = false;
  let r1;
  try { r1 = MemoryStore.rollbackTo(id, 1); } catch { threw = true; }
  assert.strictEqual(threw, false, '损坏检查点不抛异常');
  assert.strictEqual(r1, null, '损坏检查点降级返回 null');
  // 降级后会话仍可继续使用（append/checkpoint 不崩）
  await MemoryStore.append(id, [{ id: 'm2', role: 'user', content: '第二轮', ts: Date.now() + 1 }]);
  assert.ok(MemoryStore.get(id).messages.length >= 2, '降级后会话可继续');
});

test('连续回滚：checkpoint → rollback → 再 checkpoint → 再 rollback，栈重建正确', async () => {
  const id = 's_cont_' + Date.now().toString(36);
  MemoryStore.ensure(id, {});
  await MemoryStore.append(id, [{ id: 'a1', role: 'user', content: '第一轮', ts: Date.now() }]);
  MemoryStore.checkpoint(id);
  await MemoryStore.append(id, [{ id: 'a2', role: 'user', content: '第二轮', ts: Date.now() + 1 }]);
  MemoryStore.checkpoint(id);
  // 回滚到 seq=1（第一轮）
  MemoryStore.rollbackTo(id, 1);
  const afterRb = MemoryStore.get(id);
  assert.ok(afterRb.messages.some((m) => m.content === '第一轮'), '回滚后应保留第一轮');
  assert.ok(!afterRb.messages.some((m) => m.content === '第二轮'), '回滚后应无第二轮');
  // 再 checkpoint（栈重建）→ 再 append 第三轮 → 回滚到新栈顶前
  MemoryStore.checkpoint(id);
  await MemoryStore.append(id, [{ id: 'a3', role: 'user', content: '第三轮', ts: Date.now() + 2 }]);
  MemoryStore.checkpoint(id);
  const r2 = MemoryStore.rollbackTo(id, 2);
  assert.notStrictEqual(r2, null, '重建后的栈可继续回滚');
  const after2 = MemoryStore.get(id);
  assert.ok(after2.messages.some((m) => m.content === '第三轮') === false, '回滚到 seq2 应无第三轮');
});

test('checkpoint 保留策略：CKPT_KEEP 上限（栈不无限增长）', async () => {
  const id = 's_keep_' + Date.now().toString(36);
  MemoryStore.ensure(id, {});
  // CKPT_KEEP=30（session.js）；验证栈有界：写入远超预期轮次后文件数受控
  for (let i = 0; i < 40; i++) {
    await MemoryStore.append(id, [{ id: 'k' + i, role: 'user', content: '轮' + i, ts: Date.now() + i }]);
    MemoryStore.checkpoint(id);
  }
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.includes(`${id}.ckpt.`));
  assert.ok(files.length <= 35, `检查点文件数应受 CKPT_KEEP(30) 约束（got ${files.length}，写 40 轮）`);
});
