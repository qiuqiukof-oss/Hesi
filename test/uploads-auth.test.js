/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// H3 回归：/uploads 静态路由必须经 requireAuth 收口，LAN 匿名（非回环）不可直接下载。
// 这里用与 server.js 完全一致的挂载方式构建最小 app 验证。
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { requireAuth } = require('../lib/auth/session');

const serveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ups-'));
fs.writeFileSync(path.join(serveDir, 'artifact.png'), 'FAKE-ARTIFACT');

const app = express();
// 与 server.js 一致：requireAuth 收口后再提供静态服务
app.use('/uploads', requireAuth, express.static(serveDir, { dotfiles: 'ignore' }));

function get(headers) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const r = http.request(
        { host: '127.0.0.1', port, path: '/uploads/artifact.png', method: 'GET', headers: headers || {} },
        (res) => {
          let body = '';
          res.on('data', (d) => { body += d; });
          res.on('end', () => server.close(() => resolve({ status: res.statusCode, body })));
        }
      );
      r.on('error', (e) => server.close(() => resolve({ status: 0, err: e.message })));
      r.end();
    });
  });
}

test('本机回环（无 x-forwarded）经自动机主放行，可取到资源', async () => {
  const r = await get({ host: '127.0.0.1:4264' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body, 'FAKE-ARTIFACT');
});

test('伪造 x-forwarded-for 模拟非回环匿名 → 401 被拦', async () => {
  const r = await get({ host: '127.0.0.1:4264', 'x-forwarded-for': '8.8.8.8' });
  assert.strictEqual(r.status, 401);
});

test('攻击域名 Host 经 hostGuard 思路同样不可达（同源 Host 校验联动）', async () => {
  // 仅验证：非回环来源 + 攻击 Host 也落到 401（requireAuth 非回环必须登录）
  const r = await get({ host: 'attacker.com:4264', 'x-forwarded-for': '9.9.9.9' });
  assert.strictEqual(r.status, 401);
});
