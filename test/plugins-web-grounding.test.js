/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// web-grounding 核心纯函数单测（P2-C3）。
// 仅覆盖不依赖浏览器/网络的纯函数（cleanText / formatResult），
// 离线可跑，作为插件回归网的基线。
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { cleanText } = require('../plugins/web-grounding/lib/clean');
const { formatResult } = require('../plugins/web-grounding/lib/format');

// ---------- cleanText ----------

test('cleanText: 折叠多余空行（3+ → 2，保留段落间距）+ 去行尾空白', () => {
  const input = 'a  \n\t\n\n\nb\t \nc';
  // 3+ 连续换行被压成 2 个（保留一个空行作为段落间距），行尾空白去除
  assert.strictEqual(cleanText(input), 'a\n\nb\nc');
});

test('cleanText: CRLF → LF', () => {
  assert.strictEqual(cleanText('x\r\ny\r\n'), 'x\ny');
});

test('cleanText: 空/假值输入返回空串', () => {
  assert.strictEqual(cleanText(''), '');
  assert.strictEqual(cleanText(null), '');
  assert.strictEqual(cleanText(undefined), '');
});

test('cleanText: 行内多余空格压缩为单个、去尾随', () => {
  assert.strictEqual(cleanText('  hello   world  \n'), 'hello world');
});

// ---------- formatResult ----------

test('formatResult: 失败返回错误串', () => {
  const out = formatResult('fetch', 'http://x', { ok: false, error: 'boom' });
  assert.ok(out.includes('boom'), `实际输出: ${out}`);
});

test('formatResult: search 模式含关键词与来源引擎 + 降噪比例', () => {
  const r = {
    ok: true,
    mode: 'search',
    engineSource: 'Bing',
    url: 'http://b',
    text: '结果A',
    chars: 100,
    rawChars: 200,
    elapsedMs: 50,
    format: 'text',
  };
  const out = formatResult('search', '关键词', r);
  assert.ok(out.includes('关键词'), '含查询词');
  assert.ok(out.includes('Bing'), '含来源引擎');
  assert.ok(out.includes('降噪：50%'), `降噪比例应为 50%，实际: ${out}`);
});

test('formatResult: fetch 模式含标题、链接与降噪比例', () => {
  const r = {
    ok: true,
    mode: 'fetch',
    title: '页面标题',
    url: 'http://p',
    text: '正文',
    links: [{ text: '链接1', url: 'http://l1' }],
    chars: 80,
    rawChars: 100,
    elapsedMs: 30,
    format: 'text',
  };
  const out = formatResult('fetch', 'http://p', r);
  assert.ok(out.includes('页面标题'), '含标题');
  assert.ok(out.includes('[链接1](http://l1)'), '含 markdown 链接');
  assert.ok(out.includes('降噪：20%'), `降噪比例应为 20%，实际: ${out}`);
});

test('formatResult: 无链接时不应输出相关链接段', () => {
  const r = {
    ok: true,
    mode: 'fetch',
    title: 'T',
    url: 'http://p',
    text: '正文',
    links: [],
    chars: 10,
    rawChars: 10,
    elapsedMs: 1,
    format: 'text',
  };
  const out = formatResult('fetch', 'http://p', r);
  assert.ok(!out.includes('## 相关链接'), `不应含相关链接段，实际: ${out}`);
});
