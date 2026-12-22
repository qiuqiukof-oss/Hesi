/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// HTTP-layer tests for /api/fs/dirs drive-selection behavior (盘符缺失 bug fix).
// Spins a real Express app on a random port. Skips when express is absent.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const http = require('http');

let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

const { createRouter } = require('../routes/fs');

function startServer() {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json());
    app.use('/api', createRouter());
    const server = http.createServer(app);
    server.listen(0, () => resolve(server));
  });
}

const IS_WIN = process.platform === 'win32';

test('fs/dirs: ::drives sentinel returns a drive list', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const res = await fetch(`${base}/fs/dirs?dir=${encodeURIComponent('::drives')}`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.isDrives, true, 'isDrives flag set');
    assert.strictEqual(body.dir, '::drives');
    assert.strictEqual(body.parent, '', 'drive view has no parent');
    assert.ok(Array.isArray(body.dirs), 'dirs is an array');
    if (IS_WIN) {
      // At least the system drive should be present, shaped as { name, path }.
      assert.ok(body.dirs.length >= 1, 'at least one drive on Windows');
      for (const d of body.dirs) {
        assert.match(d.path, /^[A-Za-z]:\\$/, 'drive path like C:\\');
        assert.strictEqual(d.name, d.path);
      }
    } else {
      assert.strictEqual(body.dirs.length, 0, 'no drives on non-Windows');
    }
  } finally {
    server.close();
  }
});

// 安全白名单（v0.9.1 P0-2）生效后，落在白名单外的路径必须被 403 拦截。
// 此前这两个用例断言的是旧的不安全合同（列 C:\ / os.tmpdir() 返回 200），
// 现改为断言白名单边界本身。
test('fs/dirs: 白名单内的工作区根目录可列出并返回真实 parent', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const target = process.cwd(); // 工作区根，落在默认白名单内
    const res = await fetch(`${base}/fs/dirs?dir=${encodeURIComponent(target)}`);
    assert.strictEqual(res.status, 200, '工作区根目录应在白名单内');
    const body = await res.json();
    assert.strictEqual(body.parent, path.dirname(path.resolve(target)), 'parent is real dirname');
    assert.notStrictEqual(body.parent, '::drives');
  } finally {
    server.close();
  }
});

test('fs/dirs: 白名单外的路径被 403 拒绝（安全边界）', { skip: !hasExpress }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    // 取一个必然落在默认白名单（workspace/data/uploads）之外的路径。
    const outside = IS_WIN ? path.parse(os.tmpdir()).root : '/'; // 例如 C:\ 或 /
    const res = await fetch(`${base}/fs/dirs?dir=${encodeURIComponent(outside)}`);
    assert.strictEqual(res.status, 403, '白名单外路径必须被拦截');
    const body = await res.json();
    assert.strictEqual(body.code, 'outside-roots');
  } finally {
    server.close();
  }
});
