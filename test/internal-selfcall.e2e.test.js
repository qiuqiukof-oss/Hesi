/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 内置 AI 工具自调用链路 — 真实 HTTP 端到端
//
// 复现现场：.env 为 HOST=0.0.0.0 + AUTH_MODE=enterprise。此时
//   1) exposure 按「绑定地址」判为 public；
//   2) enterprise 模式回环也强制登录；
//   3) 内置工具用 fetch 打回自身 /api，天然不带浏览器 cookie。
// 三者叠加 → requireAuth 恒 401，AI 助手的 exec_terminal / read_file /
// list_directory / list_clis / list_workflows / list_agents / analyze_workspace
// 全部返回 "Authentication required"。
//
// 本文件用真实 http server + 真实 socket 验证内部凭据链路已打通。
// 内部自调用身份只由进程内随机令牌(x-hesi-internal)证明——令牌即身份，不依赖来源 IP，
// 因此即便绑 0.0.0.0 + 反代注入 x-forwarded-*，内部工具也不会再 401。真正的后门防护
// 是令牌本身（64 hex 随机、仅进程内存、远端无法伪造）；无令牌/令牌错误者一律 401。
// ============================================================
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'enterprise'; // 关键：复现维护者现场
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-internal-selfcall-secret';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-internal-e2e-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');

const session = require('../lib/auth/session');
const { internalHeaders } = require('../lib/internal-token');
const { resetBind, recordBind } = require('../lib/exposure');

/** 起一个最小 API 服务，路由门与生产挂载点一致。 */
async function startApp() {
  const app = express();
  app.use(express.json());
  // 对应 routes/index.js 的 tools 挂载：写 workspaces:write / 读 files:read
  app.use(
    '/api',
    session.requireAuth,
    session.requireRoleByMethod('workspaces:write', 'files:read'),
    (req, res) => res.json({ ok: true, role: req.user && req.user.role, internal: !!req.isInternal }),
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = /** @type {any} */ (server.address());
  return { server, base: `http://127.0.0.1:${port}` };
}

test('enterprise + HOST=0.0.0.0：不带内部凭据的自调用会 401（回归现场）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp();
  t.after(() => server.close());

  const r = await fetch(`${base}/api/clis`);
  assert.strictEqual(r.status, 401, '这正是 AI 助手工具全线阵亡的原因');
  const body = await r.json();
  assert.strictEqual(body.error, 'Authentication required');
});

test('enterprise + HOST=0.0.0.0：带内部凭据的自调用打通（读）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp();
  t.after(() => server.close());

  const r = await fetch(`${base}/api/clis`, { headers: internalHeaders() });
  assert.strictEqual(r.status, 200);
  const body = await r.json();
  assert.strictEqual(body.internal, true);
  assert.strictEqual(body.role, 'user', '内部身份锁在 user 档，不是 admin');
});

test('enterprise + HOST=0.0.0.0：带内部凭据的自调用打通（写 / exec_terminal 路径）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp();
  t.after(() => server.close());

  const r = await fetch(`${base}/api/tools/exec`, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, internalHeaders()),
    body: JSON.stringify({ command: 'echo hi' }),
  });
  assert.strictEqual(r.status, 200, 'POST 走 workspaces:write，user 档应放行');
});

test('带有效内部凭据 + 反代头仍放行（令牌即身份，x-forwarded-* 只影响机主判定）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp();
  t.after(() => server.close());

  // 反代会注入 x-forwarded-for，使 isLoopbackRequest 返回 false；但内部自调用只凭令牌
  // 识别身份，不应被这条「机主/透明登录」规则误杀。真正的后门防护是令牌本身（64 hex
  // 随机、仅进程内存、远端无法伪造）——无令牌者一律 401（见下方与无凭据用例）。
  const hdr = Object.assign({}, internalHeaders(), { 'x-forwarded-for': '203.0.113.9' });
  const r = await fetch(`${base}/api/clis`, { headers: hdr });
  assert.strictEqual(r.status, 200, '令牌已证明进程身份，反代头不影响内部自调用识别');
  const body = await r.json();
  assert.strictEqual(body.internal, true);
  assert.strictEqual(body.role, 'user');
});

test('内部凭据值不对 → 401（定长比较，不接受前缀/空值）', async (t) => {
  resetBind(); recordBind('0.0.0.0');
  const { server, base } = await startApp();
  t.after(() => server.close());

  for (const bogus of ['', 'x', 'deadbeef'.repeat(8)]) {
    const r = await fetch(`${base}/api/clis`, { headers: { 'x-hesi-internal': bogus } });
    assert.strictEqual(r.status, 401, `伪造值 "${bogus.slice(0, 8)}…" 不应通过`);
  }
});
