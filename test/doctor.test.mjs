/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// hesi doctor 单测：结构化自检报告 / 渲染 / kb 包计数
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const doctor = require('../lib/doctor');
const up = require('../lib/up');

const IDS = ['platform', 'node-version', 'portable-node', 'deps', 'tray-deps', 'port', 'data-dir', 'kb-bridge'];

test('runDoctor 返回全部检查项且字段完整', async () => {
  const report = await doctor.runDoctor();
  assert.deepEqual(report.items.map((i) => i.id), IDS);
  for (const i of report.items) {
    assert.ok(['ok', 'warn', 'error', 'info'].includes(i.level), `未知 level: ${i.level}`);
    assert.equal(typeof i.title, 'string');
    assert.ok(i.title.length > 0);
    assert.equal(typeof i.detail, 'string');
    assert.equal(typeof i.fix, 'string');
  }
});

test('errors / warnings / ok 三个汇总字段自洽', async () => {
  const report = await doctor.runDoctor();
  assert.equal(report.errors, report.items.filter((i) => i.level === 'error').length);
  assert.equal(report.warnings, report.items.filter((i) => i.level === 'warn').length);
  assert.equal(report.ok, report.errors === 0);
});

test('开发仓库自身应通过自检（无阻断性问题）', async () => {
  const report = await doctor.runDoctor();
  const bad = report.items.filter((i) => i.level === 'error').map((i) => `${i.id}: ${i.title}`);
  assert.deepEqual(bad, [], `不应有阻断性问题，实际：${bad.join(' | ')}`);
});

test('runDoctor 不带 fix 时不会执行安装（只读语义）', async () => {
  // 连续两次结果应完全一致 —— 说明检查本身无副作用。
  const a = await doctor.runDoctor();
  const b = await doctor.runDoctor();
  assert.deepEqual(a.items.map((i) => `${i.id}:${i.level}`), b.items.map((i) => `${i.id}:${i.level}`));
});

test('formatReport 渲染出每一项标题与结论行', async () => {
  const report = await doctor.runDoctor();
  const text = doctor.formatReport(report);
  for (const i of report.items) assert.ok(text.includes(i.title), `缺少标题：${i.title}`);
  assert.ok(/一切正常|提醒|阻断性问题/.test(text));
});

test('countKbPacks 返回非负整数', () => {
  const n = up.countKbPacks();
  assert.equal(typeof n, 'number');
  assert.ok(Number.isInteger(n) && n >= 0);
});
