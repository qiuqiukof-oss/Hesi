/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 回归测试：routes/fs.js isDeniedPath 重排 + 基于 DATA_DIR（BUG-2）。
// 默认配置下个人沙箱（DATA_DIR/user-workspaces/<uid>）必须可浏览（非 admin 不再恒 403），
// 而 data/accounts.json 等凭据文件无论 HESI_FS_ROOTS 是否包含 DATA_DIR 都必须被 deny。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { DATA_DIR } = require('../lib/config');
const { isDeniedPath, createRouter } = require('../routes/fs');

const USER_WS = path.join(DATA_DIR, 'user-workspaces');
const ACCOUNTS = path.join(DATA_DIR, 'accounts.json');

test('默认配置：个人沙箱根可浏览（不再恒 403）', () => {
  delete process.env.HESI_FS_ALLOW_DATA;
  assert.strictEqual(isDeniedPath(USER_WS), false, 'user-workspaces 根应放行');
  assert.strictEqual(isDeniedPath(path.join(USER_WS, 'demo-uid')), false);
  assert.strictEqual(isDeniedPath(path.join(USER_WS, 'demo-uid', 'sub')), false);
});

test('默认配置：data/accounts.json 等凭据仍被 deny', () => {
  delete process.env.HESI_FS_ALLOW_DATA;
  assert.strictEqual(isDeniedPath(ACCOUNTS), true);
  assert.strictEqual(isDeniedPath(path.join(DATA_DIR, 'llm-providers.json')), true);
  assert.strictEqual(isDeniedPath(path.join(DATA_DIR, 'audit.jsonl')), true);
  // data/memory 例外放行
  assert.strictEqual(isDeniedPath(path.join(DATA_DIR, 'memory')), false);
  assert.strictEqual(isDeniedPath(path.join(DATA_DIR, 'memory', 'x')), false);
});

test('HESI_FS_ALLOW_DATA=1：个人沙箱仍放行，data 整体开放（含 accounts）', () => {
  process.env.HESI_FS_ALLOW_DATA = '1';
  try {
    assert.strictEqual(isDeniedPath(USER_WS), false);
    assert.strictEqual(isDeniedPath(ACCOUNTS), false, '显式放开 data 时 accounts 也开放');
  } finally {
    delete process.env.HESI_FS_ALLOW_DATA;
  }
});

test('非 admin 浏览个人沙箱 → 200；越出个人根 → 403（handler 级）', async () => {
  const router = createRouter();
  const personalRoot = path.join(USER_WS, 'demo-uid');
  // 确保目录存在（getUserWorkspace 才会在 handler 内创建，这里预建以稳 stat）
  require('node:fs').mkdirSync(personalRoot, { recursive: true });

  function callFsDirs(dir, user) {
    return new Promise((resolve) => {
      let statusCode = 0;
      let body = null;
      const res = {
        status(c) { statusCode = c; return this; },
        json(o) { body = o; return this; },
      };
      const req = {
        method: 'GET',
        url: '/fs/dirs',
        baseUrl: '',
        originalUrl: '/fs/dirs',
        path: '/fs/dirs',
        query: { dir },
        headers: {},
        user,
      };
      router.handle(req, res, () => { statusCode = 404; });
      setImmediate(() => resolve({ statusCode, body }));
    });
  }

  const ok = await callFsDirs(personalRoot, { id: 'demo-uid', role: 'user' });
  // 成功响应不显式调 res.status(200)，故 statusCode 为 0（默认 200），以 body.dir 判定
  assert.ok(ok.statusCode === 0 || ok.statusCode === 200, '非 admin 浏览自己沙箱应 200');
  assert.strictEqual(ok.body && ok.body.dir, personalRoot, '应返回个人沙箱根');

  const denied = await callFsDirs(DATA_DIR, { id: 'demo-uid', role: 'user' });
  assert.strictEqual(denied.statusCode, 403, '非 admin 越出个人根浏览应 403');
});
