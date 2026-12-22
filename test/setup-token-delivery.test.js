/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 设置令牌的「可达性」回归（v0.9.3 缺陷修复）。
//
// 真实故障：企业部署 .env 是 HOST=0.0.0.0 + AUTH_MODE=enterprise。
// 管理员把账号删光后想重建，却发现：
//   1. /api/auth/status 的 setupToken 判据用的是 exposure.level（**绑定地址**），
//      0.0.0.0 恒为 public → 机主坐在本机也拿不到令牌；/setup-token 同理恒 403。
//   2. 令牌是懒生成的，服务启动时账号还在 → 控制台压根没打印过那一行；
//      即便打印了，tray.bat 双击 / 后台服务启动也看不到控制台。
//   3. 于是页面没有、端点 403、控制台没有 —— bootstrap 永远 403，系统彻底锁死。
//
// 修复要点：判据改为「请求来源 IP 是否回环」+ 令牌落盘到 data/setup-token.txt。
'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'enterprise';
delete process.env.QCLI_ACCESS_TOKEN;
delete process.env.HESI_BOOTSTRAP_ADMIN_USER;
delete process.env.HESI_BOOTSTRAP_ADMIN_PASS;
process.env.SESSION_SECRET = 'test-setup-token-delivery';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-token-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');

const accounts = require('../lib/auth/accounts');
const { isLoopbackRequest, resetBind, recordBind } = require('../lib/exposure');

function req(remoteAddress, headers) {
  return { socket: { remoteAddress }, headers: headers || {} };
}

test('isLoopbackRequest: 按来源 IP 判定，与服务绑定地址无关', () => {
  // 服务绑定 0.0.0.0（exposure=public），但机主从本机访问 —— 必须判为本机
  resetBind(); recordBind('0.0.0.0');

  assert.strictEqual(isLoopbackRequest(req('127.0.0.1')), true, 'IPv4 回环');
  assert.strictEqual(isLoopbackRequest(req('127.0.1.5')), true, '整个 127.0.0.0/8');
  assert.strictEqual(isLoopbackRequest(req('::1')), true, 'IPv6 回环');
  assert.strictEqual(isLoopbackRequest(req('::ffff:127.0.0.1')), true, '双栈映射写法');

  assert.strictEqual(isLoopbackRequest(req('192.168.1.20')), false, '局域网同事');
  assert.strictEqual(isLoopbackRequest(req('10.0.0.3')), false, '内网');
  assert.strictEqual(isLoopbackRequest(req('203.0.113.9')), false, '公网');
  assert.strictEqual(isLoopbackRequest(req('')), false, '取不到来源一律不信任');
  assert.strictEqual(isLoopbackRequest(null), false, '空请求不得判为本机');
});

test('isLoopbackRequest: 经反向代理转发的请求不得判为本机', () => {
  // 代理与服务同机时 remoteAddress 就是 127.0.0.1，若据此下发令牌
  // 等于把防抢注令牌发给任意外部访客 —— 出现转发头一律按非本机。
  assert.strictEqual(
    isLoopbackRequest(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), false,
    'X-Forwarded-For 存在 → 非本机',
  );
  assert.strictEqual(
    isLoopbackRequest(req('::1', { 'x-real-ip': '10.1.2.3' })), false,
    'X-Real-IP 存在 → 非本机',
  );
  assert.strictEqual(
    isLoopbackRequest(req('127.0.0.1', { forwarded: 'for=203.0.113.9' })), false,
    'RFC 7239 Forwarded 存在 → 非本机',
  );
});

test('设置令牌落盘：生成即写文件，消费后删除', async () => {
  const file = accounts.setupTokenFile();
  assert.ok(file.endsWith('setup-token.txt'), '落盘路径应在数据目录下');
  assert.ok(
    path.dirname(file) === path.dirname(path.join(process.env.HESI_DATA_DIR, 'accounts.json'))
      || file.startsWith(process.env.HESI_DATA_DIR),
    '必须跟随 HESI_DATA_DIR，不得硬编码',
  );

  const tok = accounts.getSetupToken();
  assert.ok(tok, '无账号时应发放令牌');
  assert.strictEqual(fs.existsSync(file), true, '令牌必须落盘（控制台看不到时的唯一兜底）');
  assert.strictEqual(fs.readFileSync(file, 'utf-8').trim(), tok, '文件内容应与令牌一致');

  assert.strictEqual(accounts.consumeSetupToken(tok), true);
  assert.strictEqual(fs.existsSync(file), false, '消费后应删除，避免过期令牌留在磁盘');
});

test('账号删光后：令牌重新落盘，机主可据此重建管理员', async () => {
  const file = accounts.setupTokenFile();
  const admin = await accounts.createUser({ username: 'boss', password: 'boss-pass-123', role: 'admin' });
  assert.strictEqual(fs.existsSync(file), false, '有账号期间不应存在令牌文件');

  await accounts.deleteUser(admin.id);
  assert.strictEqual(accounts.listUsers().length, 0);

  // deleteUser 内部会重新开放并换发；文件必须同步出现
  assert.strictEqual(fs.existsSync(file), true, '删光账号后令牌应重新落盘');
  const reissued = fs.readFileSync(file, 'utf-8').trim();
  assert.ok(reissued.length >= 32);
  assert.strictEqual(accounts.consumeSetupToken(reissued), true, '文件里的令牌应可直接用于 bootstrap');

  const rebuilt = await accounts.createUser({ username: 'boss2', password: 'boss-pass-123', role: 'admin' });
  assert.strictEqual(rebuilt.role, 'admin', '应能重建管理员，系统不再锁死');
});
