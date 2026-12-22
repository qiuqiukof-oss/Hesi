/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 块式 Markdown 编辑器核心单测：parseBlocks/serialize 无损往返 + 块类型 + 渲染
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks, serialize, renderBlock, fullText, changedBlocks } from '../public/lib/doc-blocks.js';

test('段落/标题/列表/引用/代码/表格/分隔线/空行切块', () => {
  const md = [
    '# 标题一',
    '',
    '第一段文本',
    '',
    '- 列表甲',
    '- 列表乙',
    '',
    '> 引用一行',
    '> 引用二行',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '---',
    '',
  ].join('\n');
  const blocks = parseBlocks(md);
  const types = blocks.map((b) => b.type);
  assert.deepEqual(types, [
    'heading', 'blank', 'para', 'blank', 'list', 'blank',
    'quote', 'blank', 'code', 'blank', 'table', 'blank', 'hr', 'blank',
  ]);
  // 无损往返
  assert.equal(serialize(blocks), md);
});

test('无损往返：常见变体（无尾随空行 / 多个空行 / CRLF 归一）', () => {
  const samples = [
    '只有一行',
    'a\n\nb',
    'a\n\n\nb',
    'a\n\n- x\n- y\n\n1. 一\n2. 二\n\n> q\n\n`inline` **bold** [link](https://x.com)',
    '# t\n\n```\ncode\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
    '',
    '\n',
    '- 任务 [ ] 未完成\n- 任务 [x] 已完成',
  ];
  for (const s of samples) {
    assert.equal(serialize(parseBlocks(s)), s, '往返不一致: ' + JSON.stringify(s));
  }
});

test('未识别行保守归段（不丢行）', () => {
  const md = '正常段落\n::特殊符号行\n还是段落';
  const blocks = parseBlocks(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'para');
  assert.equal(serialize(blocks), md);
});

test('renderBlock：标题/列表/任务列表/空行', () => {
  assert.equal(renderBlock({ type: 'heading', raw: '# H' }), '<h1>H</h1>');
  assert.equal(renderBlock({ type: 'hr', raw: '---' }), '<hr/>');
  assert.equal(renderBlock({ type: 'blank', raw: '' }), '<div class="md-blank"></div>');
  // 任务列表 checkbox
  const li = renderBlock({ type: 'list', raw: '- [ ] 待办\n- [x] 完成' });
  assert.ok(li.includes('<input type="checkbox" disabled>'), '未勾选 checkbox 缺失');
  assert.ok(li.includes('<input type="checkbox" disabled checked>'), '已勾选 checkbox 缺失');
  // XSS：任务文本里的 <script> 被转义
  const evil = renderBlock({ type: 'list', raw: '- [ ] <script>alert(1)</script>' });
  assert.ok(!evil.includes('<script>'), '任务列表内容未转义');
  assert.ok(evil.includes('&lt;script&gt;'));
});

test('changedBlocks：只报变更块', () => {
  const a = parseBlocks('x\n\ny');
  const b = parseBlocks('x\n\nz');
  const changed = changedBlocks(a, b);
  assert.deepEqual(changed, [2]);
  assert.deepEqual(changedBlocks(a, parseBlocks('x\n\ny')), []);
});

test('fullText 等价 serialize', () => {
  const blocks = parseBlocks('# t\n\n正文');
  assert.equal(fullText(blocks), '# t\n\n正文');
});
