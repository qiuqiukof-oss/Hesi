/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 回归测试：mcp/security/policy.js checkFilePath
// - BUG-3：resolved.startsWith(projectRoot) 无 path.sep 收尾 → 兄弟目录前缀绕过
//   （H:\Hesi-main2\secret 命中 H:\Hesi-main 前缀被放行）。修复后必须 denied。
// - allowedPaths 真正生效：默认 ["."] 解析为 cwd，只有 cwd 之内（含根自身）放行。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { checkFilePath } = require('../mcp/security/policy');

const cwd = process.cwd();

test('cwd 之内（含子目录）放行', () => {
  assert.strictEqual(checkFilePath(path.join(cwd, 'legit.txt')).allowed, true);
  assert.strictEqual(checkFilePath(path.join(cwd, 'sub', 'file.txt')).allowed, true);
});

test('BUG-3：兄弟目录前缀绕过被拒（Hesi-main2 不得借 Hesi-main 前缀放行）', () => {
  // 在 cwd 的同级造一个同名前缀 + "2" 的目录路径（经典前缀绕过）
  const sibling = path.resolve(cwd, '..', 'Hesi-main2', 'secret');
  const r = checkFilePath(sibling);
  assert.strictEqual(r.allowed, false, `兄弟目录 ${sibling} 不应借前缀放行`);
});

test('明显在 cwd 之外的路径被拒', () => {
  const outside = path.resolve(cwd, '..', 'some-other-project', 'data', 'secret.json');
  assert.strictEqual(checkFilePath(outside).allowed, false);
});
