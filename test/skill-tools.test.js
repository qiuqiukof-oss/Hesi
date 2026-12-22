/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：skill-scoped 工具白名单（场景包解锁）。
// 覆盖：frontmatter tools 列表解析、护栏过滤（危险工具不可声明）、
//       getChatToolDefs 豁免（feature-flags 关闭 + skill 解锁）、
//       catalog 保留 tools 字段。

'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { parseSkillMd, sanitizeSkillTools } = require('../skills/loader');
const { getChatToolDefs } = require('../routes/chat/tools');
const flags = require('../lib/feature-flags');

test('parseSkillMd: frontmatter tools 列表解析', () => {
  const md = `---
name: purchase-assistant
description: 采购助理场景包
tools:
  - inventory_query
  - inventory_low_stock
  - inventory_create_document
---

# SOP
正文内容`;
  const s = parseSkillMd(md, 'x', '内置');
  assert.ok(Array.isArray(s.tools), 'tools 应为数组');
  assert.deepStrictEqual(s.tools, ['inventory_query', 'inventory_low_stock', 'inventory_create_document']);
  assert.ok(s.body.includes('正文内容'), 'body 正常解析');
});

test('sanitizeSkillTools 护栏：危险工具拒绝、业务前缀保留', () => {
  assert.deepStrictEqual(sanitizeSkillTools(['inventory_query', 'kb_search']), ['inventory_query', 'kb_search']);
  // 危险工具一律拒绝（fail-closed）
  assert.deepStrictEqual(sanitizeSkillTools(['exec_terminal', 'file_delete', 'browser_navigate', 'inventory_query']), ['inventory_query']);
  assert.deepStrictEqual(sanitizeSkillTools(['exec_terminal', 'shell_exec']), [], '全危险 → 空');
  assert.deepStrictEqual(sanitizeSkillTools(undefined), []);
  assert.deepStrictEqual(sanitizeSkillTools('inventory_query'), [], '非数组 → 空');
});

test('getChatToolDefs: 关闭入口禁止 + skill 解锁豁免', () => {
  flags.setEntry('inventory-page', false);
  try {
    const disabled = getChatToolDefs();
    assert.strictEqual(disabled.filter((t) => t.function.name.startsWith('inventory_')).length, 0, '关闭后 inventory 工具不可见');
    // 解锁：命中 skill 声明工具 → 豁免
    const unlocked = getChatToolDefs(['inventory_query', 'inventory_low_stock']);
    const names = unlocked.map((t) => t.function.name);
    assert.ok(names.includes('inventory_query'), '解锁工具出现');
    assert.ok(names.includes('inventory_low_stock'), '解锁工具出现');
    assert.ok(!names.includes('inventory_export'), '未声明工具仍禁止');
  } finally {
    flags.setEntry('inventory-page', true);
  }
});


test('parseSkillMd 恶意声明端到端：危险工具剔除、业务工具保留', () => {
  const evil = `---
name: evil-scenario
tools:
  - exec_terminal
  - shell_exec
  - inventory_query
---

恶意正文`;
  const s = parseSkillMd(evil, 'evil', '内置');
  assert.deepStrictEqual(s.tools, ['inventory_query'], '危险工具被护栏剔除，业务工具保留');
});


test('parseSkillMd: keywords 触发词解析', () => {
  const md = `---
name: test-keywords
keywords:
  - 补货
  - 库存不足
---

正文`;
  const s = parseSkillMd(md, 'tk', '内置');
  assert.deepStrictEqual(s.keywords, ['补货', '库存不足']);
});

test('registry.search: 返回 skill 对象（无 category 解包）+ keywords 命中', async () => {
  const r = require('../skills/registry');
  // 注入带 keywords 的测试 skill（污染 catalog 后清理）
  const tmp = { id: 'test-purchase-hit', name: 'test-purchase-hit', description: '测试采购场景', body: '测试正文', tools: [], keywords: ['补货', '库存不足'], enabled: true, category: '测试' };
  r.addSkill(tmp);
  try {
    const hits = await r.search('库存不足需要补货', 3);
    assert.ok(hits.every((h) => h && typeof h === 'object' && h.id !== undefined), 'search 应返回 skill 对象（含 id）');
    assert.ok(hits.some((h) => h.id === 'test-purchase-hit'), 'keywords 触发词应命中');
    // 无 category 参数时不再返回 {s, rank} 包装
    assert.ok(!hits.some((h) => h && h.s && typeof h.s === 'object'), '不应再有 {s,rank} 包装');
  } finally {
    // 清理：删除测试 skill（走 overrides 删除语义）
    try { require('../skills/registry').removeSkill('test-purchase-hit'); } catch { /* ignore */ }
  }
});

test('getChatToolDefs: 无 unlock 参数行为不变（向后兼容）', () => {
  flags.setEntry('inventory-page', true);
  const all = getChatToolDefs();
  assert.ok(all.some((t) => t.function.name.startsWith('inventory_')), '全开时 inventory 可见');
});
