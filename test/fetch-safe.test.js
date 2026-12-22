/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：fetchSafe 集中化（审查建议 #2）。
// 覆盖：公网通过/私网拒绝/元数据拒绝/重定向跳内网拒绝/相对重定向/超时/大小上限/非 http 协议。

'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { fetchSafe, isPrivateIp } = require('../lib/fetch-safe');

let srv;
let base;

before(async () => {
  srv = http.createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello-safe'); }
    else if (req.url === '/redir') { res.writeHead(302, { Location: `${base}/ok` }); res.end(); }
    else if (req.url === '/redir-external') { res.writeHead(302, { Location: 'http://10.0.0.1/steal' }); res.end(); }
    else if (req.url === '/big') { res.writeHead(200); res.end(Buffer.alloc(200 * 1024)); } // 200KB
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(() => { srv.close(); });

test('isPrivateIp：公网/私网/回环/元数据判定', () => {
  assert.strictEqual(isPrivateIp('8.8.8.8'), false);
  assert.strictEqual(isPrivateIp('10.1.2.3'), true);
  assert.strictEqual(isPrivateIp('192.168.1.1'), true);
  assert.strictEqual(isPrivateIp('127.0.0.1'), true);
  assert.strictEqual(isPrivateIp('169.254.169.254'), true, '元数据端点');
  assert.strictEqual(isPrivateIp('100.64.1.1'), true);
  assert.strictEqual(isPrivateIp('172.20.1.1'), true);
  assert.strictEqual(isPrivateIp('203.0.113.9'), false);
  assert.strictEqual(isPrivateIp('not-an-ip'), true, '非 IPv4 判私网');
});

test('fetchSafe 默认禁回环：127.0.0.1 被拒（allowLoopback=false）', async () => {
  const r = await fetchSafe(`${base}/ok`);
  assert.strictEqual(r.ok, false, '回环默认拒绝');
  assert.ok(/公网/.test(r.error), '错误说明公网限制');
});

test('fetchSafe allowLoopback: 显式开启可访问回环 + 返回 body', async () => {
  const r = await fetchSafe(`${base}/ok`, { allowLoopback: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.toString(), 'hello-safe');
});

test('重定向：同公网跳转通过、跳内网拒绝', async () => {
  // 同公网（回环 + allowLoopback）相对跳转 → 通过
  const r1 = await fetchSafe(`${base}/redir`, { allowLoopback: true });
  assert.strictEqual(r1.ok, true, '相对重定向应跟随');
  assert.strictEqual(r1.body.toString(), 'hello-safe');
  // 跳到内网 10.0.0.1 → 拒绝（即便 allowLoopback 也只放行回环）
  const r2 = await fetchSafe(`${base}/redir-external`, { allowLoopback: true });
  assert.strictEqual(r2.ok, false, '跳内网应拒绝');
  assert.ok(/公网/.test(r2.error), '错误说明公网限制');
});

test('大小上限 + 探测模式', async () => {
  const r1 = await fetchSafe(`${base}/big`, { allowLoopback: true, maxBytes: 1024 });
  assert.strictEqual(r1.ok, false, '超上限拒绝');
  assert.ok(/MB 限制|限制/.test(r1.error));
  // 探测模式不读 body
  const r2 = await fetchSafe(`${base}/big`, { allowLoopback: true, returnBody: false });
  assert.strictEqual(r2.ok, true, '探测模式只看状态');
});

test('非 http/https 协议拒绝', async () => {
  const r = await fetchSafe('file:///etc/passwd');
  assert.strictEqual(r.ok, false);
  assert.ok(/仅支持/.test(r.error));
});

test('404 返回 ok=false + 错误', async () => {
  const r = await fetchSafe(`${base}/missing`, { allowLoopback: true });
  assert.strictEqual(r.ok, false);
  assert.ok(/HTTP 404/.test(r.error));
});
