/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// H4 回归：Host 头白名单（DNS rebinding 防护）。
//   - hostAllowed：回环 / 绑定地址 / 网卡地址 / QCLI_ALLOWED_HOSTS 允许，
//     攻击域名拒绝。
//   - hostGuard 中间件：非允许 Host → 421。
const test = require('node:test');
const assert = require('node:assert');
const { hostAllowed, hostGuard, normalizeHostHeader, resetAllowedHosts } = require('../lib/host-guard');

function fakeRes() {
  const r = { statusCode: 0, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (o) => { r.body = o; return r; };
  r.sendStatus = (c) => { r.statusCode = c; return r; };
  return r;
}

test('回环主机允许（含端口）', () => {
  assert.strictEqual(hostAllowed('127.0.0.1:4264'), true);
  assert.strictEqual(hostAllowed('localhost'), true);
  assert.strictEqual(hostAllowed('[::1]:4264'), true);
});

test('攻击域名 Host 拒绝', () => {
  assert.strictEqual(hostAllowed('attacker.com'), false);
  assert.strictEqual(hostAllowed('attacker.com:4264'), false);
  assert.strictEqual(hostAllowed('evil.example.net'), false);
});

test('QCLI_ALLOWED_HOSTS 显式主机允许', () => {
  const prev = process.env.QCLI_ALLOWED_HOSTS;
  process.env.QCLI_ALLOWED_HOSTS = 'hesi.corp.example';
  resetAllowedHosts(); // 清除模块缓存，按新 env 重算允许集
  try {
    assert.strictEqual(hostAllowed('hesi.corp.example'), true);
    assert.strictEqual(hostAllowed('other.com'), false);
  } finally {
    if (prev === undefined) delete process.env.QCLI_ALLOWED_HOSTS;
    else process.env.QCLI_ALLOWED_HOSTS = prev;
    resetAllowedHosts();
  }
});

test('normalizeHostHeader 剥离端口与 IPv6 括号', () => {
  assert.strictEqual(normalizeHostHeader('127.0.0.1:4264'), '127.0.0.1');
  assert.strictEqual(normalizeHostHeader('[::1]:4264'), '[::1]');
  assert.strictEqual(normalizeHostHeader('localhost'), 'localhost');
});

test('hostGuard 中间件：非允许 Host → 421', () => {
  const req = { headers: { host: 'attacker.com:4264' } };
  const res = fakeRes();
  let nexted = false;
  hostGuard(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false);
  assert.strictEqual(res.statusCode, 421);
});

test('hostGuard 中间件：允许 Host → next', () => {
  const req = { headers: { host: '127.0.0.1:4264' } };
  const res = fakeRes();
  let nexted = false;
  hostGuard(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true);
});
