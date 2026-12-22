/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P1-3：分级请求体限额的真实 HTTP 验证。
//
// 为什么必须走真实 HTTP：body-parser 的「先解析者胜」（req._body 置位后跳过）
// 与 app.use(前缀) 的边界规则（'/api/workspace' 不匹配 '/api/workspace-nodes'）
// 都是中间件链行为，直接调函数断言看不出来——这正是本仓吃过亏的地方。
// 测试对同一份生产代码 applyBodyParsers() 装配 mini app，覆盖真实链路。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

let express;
try { express = require('express'); } catch { express = null; }
const hasExpress = !!express;

const { applyBodyParsers, LARGE_BODY_PATHS } = require('../lib/body-limits');

/** 起一个只装了 body parser + 回显路由的 mini app。 */
function startApp() {
  const app = express();
  applyBodyParsers(app);
  // 回显任意 /api/** POST（express 4 通配语法）
  app.post('/api/*', (req, res) => res.json({ ok: true, size: JSON.stringify(req.body || {}).length }));
  return new Promise((resolve, reject) => {
    const srv = http.createServer(app);
    srv.listen(0, () => resolve(srv));
    srv.on('error', reject);
  });
}

/** 构造指定字节量级的 JSON body。 */
function jsonOfBytes(bytes) {
  return JSON.stringify({ blob: 'x'.repeat(bytes) });
}

async function post(port, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

test('小体积请求在任意端点都放行', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startApp();
  const { port } = srv.address();
  try {
    for (const p of ['/api/auth/login', '/api/chat', '/api/telemetry']) {
      const res = await post(port, p, jsonOfBytes(1024));
      assert.strictEqual(res.status, 200, `${p} 小 body 应放行`);
    }
  } finally { srv.close(); }
});

test('未白名单端点超过 1MB → 413（内存放大面已收敛）', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startApp();
  const { port } = srv.address();
  try {
    // 登录端点无需任何凭据即可访问，旧配置下能被匿名塞 50MB
    const res = await post(port, '/api/auth/login', jsonOfBytes(2 * 1024 * 1024));
    assert.strictEqual(res.status, 413);
    const body = await res.json();
    assert.strictEqual(body.code, 'body-too-large');
    assert.ok(/HESI_BODY_LIMIT/.test(body.detail), '应告知放开办法');
  } finally { srv.close(); }
});

test('白名单端点（/api/chat）可收 2MB 以上大 body', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startApp();
  const { port } = srv.address();
  try {
    const res = await post(port, '/api/chat', jsonOfBytes(3 * 1024 * 1024));
    assert.strictEqual(res.status, 200, 'chat 附件/长上下文不能被误杀');
  } finally { srv.close(); }
});

test('白名单前缀按路径段边界匹配：子路径放行、相邻同名前缀不误伤', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const srv = await startApp();
  const { port } = srv.address();
  try {
    // 子路径继承白名单
    const sub = await post(port, '/api/chat/tools', jsonOfBytes(2 * 1024 * 1024));
    assert.strictEqual(sub.status, 200, '/api/chat/tools 应继承 /api/chat 的大限额');

    // '/api/workspace' 与 '/api/workspace-nodes' 是两条独立前缀，都必须在名单里
    assert.ok(LARGE_BODY_PATHS.includes('/api/workspace'));
    assert.ok(LARGE_BODY_PATHS.includes('/api/workspace-nodes'));
    const nodes = await post(port, '/api/workspace-nodes/abc/content', jsonOfBytes(2 * 1024 * 1024));
    assert.strictEqual(nodes.status, 200, '长文档保存不能被误杀');

    // 名字相近但不在名单里的端点仍走小限额
    const other = await post(port, '/api/workspaces', jsonOfBytes(2 * 1024 * 1024));
    assert.strictEqual(other.status, 413, '/api/workspaces（团队）不在名单，应走小限额');
  } finally { srv.close(); }
});

test('HESI_BODY_LIMIT 可整体回退旧行为', { skip: hasExpress ? false : 'express 缺失' }, async () => {
  const prev = process.env.HESI_BODY_LIMIT;
  process.env.HESI_BODY_LIMIT = '50mb';
  const srv = await startApp();
  const { port } = srv.address();
  try {
    const res = await post(port, '/api/auth/login', jsonOfBytes(2 * 1024 * 1024));
    assert.strictEqual(res.status, 200, '显式放开后应恢复旧行为');
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.HESI_BODY_LIMIT;
    else process.env.HESI_BODY_LIMIT = prev;
  }
});
