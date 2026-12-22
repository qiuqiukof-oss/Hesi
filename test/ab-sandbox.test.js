/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// A/B 文件工具沙箱 —— 作用域收口回归测试。
//
// 验证（见 .workbuddy/11/A-B文件工具沙箱-实施方案.md）：
//  1) resolveToolBaseDir 单一事实源：admin/全局override → 全局；其余有效身份 → 个人沙箱。
//  2) /tools/* 端点 baseDirFor 信任边界：
//     - 内部请求（isInternalRequest）采信 body.baseDir（个人沙箱），文件真落该目录；
//     - 外部请求按登录身份用 resolveToolBaseDir 重算，伪造 body.baseDir 被忽略（防越权逃逸）；
//     - admin 外部请求落全局工作区。
//
// 全程使用临时 HESI_DATA_DIR + 临时全局工作区，绝不污染项目目录。
'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const assert = require('node:assert');
const test = require('node:test');
const express = require('express');

// ── 隔离：所有运行时数据（workspace.json / user-workspaces / accounts）落临时目录 ──
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-sandbox-data-'));
process.env.HESI_DATA_DIR = TMP_DATA;
const wm = require('../lib/workspace');
const TMP_GLOBAL = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-global-'));
// 持久化临时工作区（落 TMP_DATA/workspace.json），使 getWorkspace() === TMP_GLOBAL，admin 路径不污染项目根
wm.setWorkspace(TMP_GLOBAL);

const { createRouter } = require('../routes/tools');
const { getInternalToken } = require('../lib/internal-token');

test.after(() => {
  fs.rmSync(TMP_DATA, { recursive: true, force: true });
  fs.rmSync(TMP_GLOBAL, { recursive: true, force: true });
});

function startServer() {
  const app = express();
  app.use(express.json());
  // 测试用：外部请求经 ?role=&uid= 注入身份（仅本测试桩，模拟已登录用户）
  app.use((req, res, next) => {
    const role = req.query && req.query.role;
    const uid = req.query && req.query.uid;
    if (role) req.user = { role, id: uid };
    next();
  });
  app.use(createRouter());
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, () => resolve(srv));
  });
}

function call(srv, method, p, { headers, body, query } = {}) {
  return new Promise((resolve, reject) => {
    const addr = srv.address();
    const q = query ? `?${new URLSearchParams(query).toString()}` : '';
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1',
      port: addr.port,
      path: p + q,
      method,
      headers: { 'content-type': 'application/json', ...(headers || {}) },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = buf ? JSON.parse(buf) : null; } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

// ── 1. resolveToolBaseDir 单一事实源 ──
test('resolveToolBaseDir：admin / 全局override → 全局工作区', () => {
  assert.strictEqual(wm.resolveToolBaseDir({ role: 'admin' }), TMP_GLOBAL);
  const bak = process.env.HESI_TERMINAL_CWD;
  process.env.HESI_TERMINAL_CWD = 'global';
  try {
    assert.strictEqual(wm.resolveToolBaseDir({ role: 'user', userId: 'u-x' }), TMP_GLOBAL, 'HESI_TERMINAL_CWD=global 应回退全局');
  } finally {
    if (bak === undefined) delete process.env.HESI_TERMINAL_CWD; else process.env.HESI_TERMINAL_CWD = bak;
  }
});

test('resolveToolBaseDir：user/viewer/guest/leader → 个人沙箱', () => {
  for (const role of ['user', 'viewer', 'guest', 'leader']) {
    const dir = wm.resolveToolBaseDir({ role, userId: `u-${role}` });
    assert.ok(dir.includes(path.join('user-workspaces', `u-${role}`)), `${role} 应落个人沙箱，实际=${dir}`);
    assert.notStrictEqual(dir, TMP_GLOBAL, `${role} 不应落全局`);
  }
});

test('resolveToolBaseDir：无有效身份（未登录内部降级）→ 全局', () => {
  assert.strictEqual(wm.resolveToolBaseDir({ role: 'guest' }), TMP_GLOBAL, '无 userId 应回退全局');
  assert.strictEqual(wm.resolveToolBaseDir({}), TMP_GLOBAL, '完全无参应回退全局');
});

// ── 2. /tools/write-file 作用域收口（真实落盘）──
test('内部请求采信 body.baseDir：写文件真落指定沙箱', async () => {
  const srv = await startServer();
  try {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-inner-'));
    const res = await call(srv, 'POST', '/tools/write-file', {
      headers: { 'x-hesi-internal': getInternalToken() },
      body: { path: 'inner.txt', content: 'hi', baseDir: sandbox },
    });
    assert.strictEqual(res.status, 200, `应成功，实际 ${res.status} ${JSON.stringify(res.body)}`);
    assert.ok(fs.existsSync(path.join(sandbox, 'inner.txt')), '文件应落在内部请求的 baseDir 沙箱');
    fs.rmSync(sandbox, { recursive: true, force: true });
  } finally { srv.close(); }
});

test('外部请求按身份重算：user 写文件落个人沙箱', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv, 'POST', '/tools/write-file', {
      query: { role: 'user', uid: 'u-ext-1' },
      body: { path: 'ext.txt', content: 'hi' },
    });
    assert.strictEqual(res.status, 200, `应成功，实际 ${res.status} ${JSON.stringify(res.body)}`);
    const expected = wm.getUserWorkspace('u-ext-1');
    assert.ok(fs.existsSync(path.join(expected, 'ext.txt')), 'user 写文件应落个人沙箱');
  } finally { srv.close(); }
});

test('外部伪造 body.baseDir 被忽略：user 仍落个人沙箱，不落伪造目录', async () => {
  const srv = await startServer();
  try {
    const evil = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-evil-'));
    const res = await call(srv, 'POST', '/tools/write-file', {
      query: { role: 'user', uid: 'u-ext-2' },
      body: { path: 'evil.txt', content: 'hi', baseDir: evil },
    });
    assert.strictEqual(res.status, 200, `应成功，实际 ${res.status} ${JSON.stringify(res.body)}`);
    assert.ok(!fs.existsSync(path.join(evil, 'evil.txt')), '伪造 baseDir 不得生效（防越权逃逸）');
    const expected = wm.getUserWorkspace('u-ext-2');
    assert.ok(fs.existsSync(path.join(expected, 'evil.txt')), '仍应按身份落个人沙箱');
    fs.rmSync(evil, { recursive: true, force: true });
  } finally { srv.close(); }
});

test('外部请求 admin 落全局工作区', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv, 'POST', '/tools/write-file', {
      query: { role: 'admin' },
      body: { path: 'admin.txt', content: 'hi' },
    });
    assert.strictEqual(res.status, 200, `应成功，实际 ${res.status} ${JSON.stringify(res.body)}`);
    assert.ok(fs.existsSync(path.join(TMP_GLOBAL, 'admin.txt')), 'admin 写文件应落全局工作区');
  } finally { srv.close(); }
});

// ── 3. /tools/read-file 作用域（不能越出 baseDir）──
test('read-file 不能越出 baseDir（路径穿越被拒）', async () => {
  const srv = await startServer();
  try {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-read-'));
    fs.writeFileSync(path.join(sandbox, 'ok.txt'), 'secret');
    // 内部请求 + baseDir=sandbox，试图读 ../escaped.txt（落 sandbox 之外）
    const res = await call(srv, 'GET', '/tools/read-file', {
      headers: { 'x-hesi-internal': getInternalToken() },
      query: { path: '../escaped.txt', baseDir: sandbox },
    });
    assert.strictEqual(res.status, 403, `越界读取应 403，实际 ${res.status} ${JSON.stringify(res.body)}`);
    assert.ok(!fs.existsSync(path.join(sandbox, 'escaped.txt')));
    fs.rmSync(sandbox, { recursive: true, force: true });
  } finally { srv.close(); }
});

// ── 4. /tools/list-dir 作用域 ──
test('list-dir 按 baseDir 列目录，relative 路径基于 baseDir', async () => {
  const srv = await startServer();
  try {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-list-'));
    fs.writeFileSync(path.join(sandbox, 'a.txt'), 'x');
    const res = await call(srv, 'GET', '/tools/list-dir', {
      headers: { 'x-hesi-internal': getInternalToken() },
      query: { dir: '.', baseDir: sandbox },
    });
    assert.strictEqual(res.status, 200, `应成功，实际 ${res.status} ${JSON.stringify(res.body)}`);
    assert.ok(Array.isArray(res.body.entries) && res.body.entries.some((e) => e.name === 'a.txt'), '应列出 baseDir 下文件');
    assert.ok(res.body.entries.every((e) => !path.isAbsolute(e.path)), '返回路径应为相对 baseDir');
    fs.rmSync(sandbox, { recursive: true, force: true });
  } finally { srv.close(); }
});
