/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P0-2：/api/fs/dirs 路径白名单单元测试 + HTTP 层 403 校验。
// express 缺失时 HTTP 部分自动跳过（与 fs-drives.test.js 风格一致）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const { getFsRoots, isWithinRoots, isDeniedPath, createRouter } = require('../routes/fs');

// P2-1：data/ 不再是浏览根（它存账号、令牌、LLM 凭据、审计日志）
test('getFsRoots 默认 = cwd + uploads（不含 data）', () => {
  const cwd = process.cwd();
  const roots = getFsRoots().map((r) => r.path);
  assert.deepStrictEqual(roots, [
    path.resolve(cwd),
    path.resolve(cwd, 'uploads'),
  ]);
});

test('HESI_FS_ROOTS 覆盖默认根', () => {
  const prev = process.env.HESI_FS_ROOTS;
  process.env.HESI_FS_ROOTS = 'C:\\Proj,A:/Docs';
  try {
    const roots = getFsRoots().map((r) => r.path);
    assert.strictEqual(roots.length, 2);
    assert.strictEqual(roots[0], path.resolve('C:\\Proj'));
    assert.strictEqual(roots[1], path.resolve('A:/Docs'));
  } finally {
    if (prev === undefined) delete process.env.HESI_FS_ROOTS;
    else process.env.HESI_FS_ROOTS = prev;
  }
});

test('isWithinRoots 区分根内/根外', () => {
  const roots = [path.resolve('/ws')];
  assert.ok(isWithinRoots(roots, path.resolve('/ws')));
  assert.ok(isWithinRoots(roots, path.resolve('/ws/sub/deep')));
  assert.ok(!isWithinRoots(roots, path.resolve('/etc')));
  assert.ok(!isWithinRoots(roots, path.resolve('/ws-other')));
});

// ── P2-1：敏感路径 deny list（优先级高于 roots 白名单）──
test('isDeniedPath：data/ 受保护，但放行 data/memory', () => {
  const cwd = process.cwd();
  assert.ok(isDeniedPath(path.resolve(cwd, 'data')));
  assert.ok(isDeniedPath(path.resolve(cwd, 'data', 'accounts.json')));
  assert.ok(isDeniedPath(path.resolve(cwd, 'data', 'llm-providers.json')));
  assert.ok(isDeniedPath(path.resolve(cwd, 'data', 'kb-bridge.token')));
  // 「运行日志」抽屉刻意暴露的目录必须仍可访问
  assert.ok(!isDeniedPath(path.resolve(cwd, 'data', 'memory')));
  assert.ok(!isDeniedPath(path.resolve(cwd, 'data', 'memory', 'sessions')));
});

test('isDeniedPath：.git / node_modules / .env 受保护', () => {
  const cwd = process.cwd();
  assert.ok(isDeniedPath(path.resolve(cwd, '.git')));
  assert.ok(isDeniedPath(path.resolve(cwd, '.git', 'config'))); // remote URL 可能内嵌 PAT
  assert.ok(isDeniedPath(path.resolve(cwd, 'node_modules')));
  assert.ok(isDeniedPath(path.resolve(cwd, 'node_modules', 'express')));
  assert.ok(isDeniedPath(path.resolve(cwd, '.env')));
  assert.ok(isDeniedPath(path.resolve(cwd, '.env.local')));
  // 正常工作区目录不受影响
  assert.ok(!isDeniedPath(path.resolve(cwd, 'routes')));
  assert.ok(!isDeniedPath(path.resolve(cwd, 'public')));
});

test('isDeniedPath：HESI_FS_ALLOW_DATA=1 可显式放行 data/', () => {
  const prev = process.env.HESI_FS_ALLOW_DATA;
  process.env.HESI_FS_ALLOW_DATA = '1';
  try {
    assert.ok(!isDeniedPath(path.resolve(process.cwd(), 'data')));
    // .git 不受该开关影响
    assert.ok(isDeniedPath(path.resolve(process.cwd(), '.git')));
  } finally {
    if (prev === undefined) delete process.env.HESI_FS_ALLOW_DATA;
    else process.env.HESI_FS_ALLOW_DATA = prev;
  }
});

// ── HTTP 层（需要 express）──
let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

function startServer() {
  return new Promise((resolve, reject) => {
    const app = express();
    app.use(express.json());
    app.use('/api', createRouter());
    const srv = require('http').createServer(app);
    srv.listen(0, () => resolve(srv));
    srv.on('error', reject);
  });
}

test('HTTP：越界目录返回 403', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startServer();
  const port = srv.address().port;
  const outside = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
  const res = await fetch(`http://127.0.0.1:${port}/api/fs/dirs?dir=${encodeURIComponent(outside)}`);
  assert.strictEqual(res.status, 403);
  const body = await res.json();
  assert.strictEqual(body.code, 'outside-roots');
  assert.ok(Array.isArray(body.allowed) && body.allowed.length > 0);
  srv.close();
});

test('HTTP：白名单内目录正常返回 200', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startServer();
  const port = srv.address().port;
  const inside = process.cwd();
  const res = await fetch(`http://127.0.0.1:${port}/api/fs/dirs?dir=${encodeURIComponent(inside)}`);
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.dirs));
  // P2-1：即使 cwd 在白名单内，data/ 也不能出现在子目录列表里
  assert.ok(!body.dirs.some((d) => path.basename(d.path) === 'data'),
    'data/ 不应出现在目录选择器中');
  srv.close();
});

// P2-1：data/ 落在 '工作区' root 之内，靠 roots 挡不住 —— 必须由 deny list 挡下
test('HTTP：data/ 目录被 deny list 403（在 root 内但受保护）', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startServer();
  const port = srv.address().port;
  const target = path.resolve(process.cwd(), 'data');
  const res = await fetch(`http://127.0.0.1:${port}/api/fs/dirs?dir=${encodeURIComponent(target)}`);
  assert.strictEqual(res.status, 403);
  const body = await res.json();
  assert.strictEqual(body.code, 'denied-path');
  srv.close();
});
