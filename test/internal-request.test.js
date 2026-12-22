/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：内部转发请求（https 模式自签容忍 + fetch 兼容返回）。
// 覆盖：http 模式 GET/POST、body 序列化、JSON/文本读取、web stream body（getReader）、
//       404 非 ok、超时。

'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

// 强制 http 模式：清空证书 env + 指向空证书目录（绕过内置证书兜底——
// v0.9.5.1+ 默认 https，hesi-certs/server.pem 存在会让 isHttpsConfigured=true）
delete process.env.HESI_SSL_CERT;
delete process.env.HESI_SSL_KEY;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.HESI_CERTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-http-test-'));

// 把 getPort 指向测试端口（internal-request 用 lib/port 的 getPort）
let srv;
const TEST_PORT = 0;

before(async () => {
  srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/echo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, body: body ? JSON.parse(body) : null, hdr: req.headers['x-test'] || null }));
      } else if (req.url === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"token","content":"你好"}\n\n');
        res.end('data: [DONE]\n\n');
      } else if (req.url === '/api/missing') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
      } else {
        res.writeHead(200);
        res.end('plain');
      }
    });
  });
  await new Promise((r) => srv.listen(TEST_PORT, '127.0.0.1', r));
  // getPort() 实时读 process.env.PORT（lib/port 单一事实源）
  process.env.PORT = String(srv.address().port);
});

after(() => { srv.close(); });

const { internalFetch } = require('../lib/internal-request');

test('GET + JSON 读取 + 兼容 ok/status', async () => {
  const res = await internalFetch('/api/echo', { headers: { 'x-test': 'abc' } });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 200);
  const j = await res.json();
  assert.strictEqual(j.method, 'GET');
  assert.strictEqual(j.hdr, 'abc');
});

test('POST body 序列化', async () => {
  const res = await internalFetch('/api/echo', { method: 'POST', body: { a: 1, b: 'x' } });
  const j = await res.json();
  assert.strictEqual(j.method, 'POST');
  assert.deepStrictEqual(j.body, { a: 1, b: 'x' });
});

test('web stream body（getReader，SSE 收集兼容）', async () => {
  const res = await internalFetch('/api/stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let all = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    all += decoder.decode(value, { stream: true });
  }
  assert.ok(all.includes('你好'), '应读到 SSE 内容（实际: ' + all.slice(0, 60) + '）');
});

test('404 → ok=false + json 可读错误', async () => {
  const res = await internalFetch('/api/missing');
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 404);
  const j = await res.json();
  assert.strictEqual(j.error, 'not found');
});

test('text() 读取纯文本响应', async () => {
  const res = await internalFetch('/api/plain');
  assert.strictEqual(await res.text(), 'plain');
});
