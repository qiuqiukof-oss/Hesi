/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 「成员(user)是否也有 AI 助手那类鉴权问题」的专项回归。
//
// 背景：v0.9.3 修过管理员账号下 AI 助手全线 "Authentication required" —— 根因是
// 内置工具的进程内自调用 fetch 不带浏览器 cookie，而 requireAuth 此前不认 internal-token。
// 该修复对「所有角色」生效（内部识别在 requireAuth 顶部、用户解析之前），成员同样受益。
//
// 本文件钉两件事：
//  1) 成员(user)经真实会话 cookie 走正常 UI 时，7 个 AI 工具端点对应的权限闸都能过
//     （GET 读权限 + exec 的 POST 写权限），不会被某个 requireAuth/requireRole 误杀。
//  2) 成员「不能」借 AI 助手越权：config:write / users:write / users:read / audit:* 一律 403。
//     （AI 助手内部自调用的 INTERNAL_ACTOR 也是 role:'user'，与成员同档，故成员用 AI 助手
//      不会比这更受限，也不比这更高。）
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-member-ai-secret';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-member-ai-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');

const session = require('../lib/auth/session');
const accounts = require('../lib/auth/accounts');
const rbac = require('../lib/auth/rbac');

function fakeReq(over) {
  return Object.assign(
    { headers: {}, cookies: {}, query: {}, method: 'GET', socket: { remoteAddress: '192.168.1.50' } },
    over || {},
  );
}
function fakeRes() {
  const res = {};
  res._status = 0; res._json = null;
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}

// 模拟一次「成员经真实会话 cookie、非回环来源」的请求 + 跑给定闸。
function asMember(writePerm, readPerm, method) {
  return (async () => {
    const u = await accounts.createUser({ username: 'member' + crypto.randomUUID().slice(0, 8), password: 'member-pass-123', role: 'user' });
    const tok = session.createSession({ id: u.id, username: u.username, role: 'user' });
    const req = fakeReq({ method, headers: { authorization: 'Bearer ' + tok } });
    const res = fakeRes(); let authed = false;
    session.requireAuth(req, res, () => { authed = true; });
    assert.strictEqual(authed, true, '成员持有效会话应过 requireAuth');
    assert.strictEqual(req.user.role, 'user', '身份应解析为 user');
    const gate = session.requireRoleByMethod(writePerm, readPerm);
    const res2 = fakeRes(); let passed = false;
    gate(req, res2, () => { passed = true; });
    return { authed, passed, status: res2._status };
  })();
}

// 7 个 AI 工具端点 ↔ 其在 routes/index.js 实际挂的权限闸（写权限, 读权限）。
const AI_TOOL_GATES = [
  { tool: 'exec_terminal',     write: 'workspaces:write', read: 'files:read' },
  { tool: 'read_file',         write: 'workspaces:write', read: 'files:read' },
  { tool: 'list_directory',    write: 'workspaces:write', read: 'files:read' },
  { tool: 'analyze_workspace', write: 'workspaces:write', read: 'files:read' },
  { tool: 'list_clis',         write: 'config:write',     read: 'config:read' },
  { tool: 'list_workflows',    write: 'workspaces:write', read: 'workspaces:read' },
  { tool: 'list_agents',       write: 'workspaces:write', read: 'workspaces:read' },
];

test('成员(user)用真实会话可打全部 7 个 AI 工具端点（GET 读权限）', async () => {
  for (const { tool, read } of AI_TOOL_GATES) {
    const r = await asMember('workspaces:write', read, 'GET');
    assert.strictEqual(r.passed, true, `${tool} 的 GET(${read}) 成员应可过`);
    assert.strictEqual(r.status, 0, `${tool} 不应被 403`);
  }
});

test('成员(user)可执行 exec_terminal（POST workspaces:write）', async () => {
  const r = await asMember('workspaces:write', 'files:read', 'POST');
  assert.strictEqual(r.passed, true, 'exec_terminal 的 POST 成员应能执行');
});

test('成员(user)不能借 AI 助手越权到 admin 面', async () => {
  const adminOnly = ['config:write', 'users:write', 'users:read', 'audit:read', 'audit:export'];
  for (const perm of adminOnly) {
    const gate = session.requireRole(perm);
    const req = { user: { id: 'u', username: 'member', role: 'user' } };
    const res = fakeRes(); let passed = false;
    gate(req, res, () => { passed = true; });
    assert.strictEqual(passed, false, `成员不应有 ${perm}`);
    assert.strictEqual(res._status, 403, `${perm} 应 403`);
  }
});

test('AI 助手内部自调用身份与成员同档(role:user)，不越权也不降级', () => {
  // INTERNAL_ACTOR 是 user 档；成员也是 user 档 → 二者可达集合一致。
  assert.strictEqual(rbac.can('user', 'workspaces:write'), true);
  assert.strictEqual(rbac.can('user', 'files:read'), true);
  assert.strictEqual(rbac.can('user', 'config:read'), true);
  // 成员/内部自调用都不应触达系统配置与账号体系
  assert.strictEqual(rbac.can('user', 'config:write'), false);
  assert.strictEqual(rbac.can('user', 'users:write'), false);
});
