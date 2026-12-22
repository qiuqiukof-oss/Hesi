/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：路径净化统一收口（审查建议 #3）。
// 覆盖：合法段通过、`..`/`../`/编码变体/全角/非法字符/空/超长拒绝、safeJoin 拼接。

'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { safeSegment, safeJoin } = require('../lib/path-safe');

test('合法段通过', () => {
  assert.strictEqual(safeSegment('abc'), 'abc');
  assert.strictEqual(safeSegment('a-b_c.d:1'), 'a-b_c.d:1');
  assert.strictEqual(safeSegment('u_4e285030-abc'), 'u_4e285030-abc');
  assert.strictEqual(safeSegment(123), '123', '数字字符串化');
});

test('路径穿越拒绝（.. 与变体）', () => {
  for (const bad of ['..', '../x', 'a/../b', '..\\x', 'a..b', '%2e%2e', '％2e', '...']) {
    assert.throws(() => safeSegment(bad), /invalid|穿越/, `应拒绝: ${bad}`);
  }
});

test('非法字符/空/超长拒绝', () => {
  assert.throws(() => safeSegment('a/b'), /invalid/, '斜杠拒绝');
  assert.throws(() => safeSegment('a\\b'), /invalid/, '反斜杠拒绝');
  assert.throws(() => safeSegment(''), /invalid/, '空拒绝');
  assert.throws(() => safeSegment(null), /invalid/, 'null 拒绝');
  assert.throws(() => safeSegment('-abc'), /invalid/, '首字符非字母数字拒绝');
  assert.throws(() => safeSegment('a'.repeat(200)), /invalid/, '超长拒绝');
  assert.throws(() => safeSegment('中文'), /invalid/, '非 ASCII 拒绝');
});

test('safeJoin 拼接 + 逐段净化', () => {
  assert.strictEqual(safeJoin('C:/data', 'settings', 'u_123'), path.join('C:/data', 'settings', 'u_123'));
  assert.throws(() => safeJoin('C:/data', '../evil'), /invalid/, '段穿越拒绝');
});
