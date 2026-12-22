/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-16：Phase 2.5 来源感知信任分层（channel-policy）。
//
// 用户诉求：服务器本机可用高级账户操作；局域网访问默认降级 user 级（仅允许
// 个别目录读写，工具均可用）。以 HESI_CHANNEL_POLICY=lan-downgrade 启用，
// 默认关 → 零行为变化（企业模式远程 admin 不受影响）。
//
// 覆盖：
//   1) channelPolicyEnabled 开关判定（仅 lan-downgrade，trim 容忍）
//   2) sourceOf 来源分类（回环 / 非回环；代理头伪造 → 一律非本机）
//   3) effectiveRoleForSource 降级矩阵（lan+admin→user，回环/非admin 原样）
//   4) effectiveRoleFor 委托（按 req 来源）
//   5) 策略关闭时零行为变化
//   6) wsCan 来源封顶：实时账号重查必须再过来源策略——
//      LAN admin 连接的 live.role=admin 不得恢复 admin 权（绕过窗口封死）
//   7) requireAuth HTTP 侧：LAN 会话降级 user，回环保留 admin
//   8) 停用账号即时失效（实时重查语义保留）
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// 必须先于模块 require 设置（accounts 等加载时读 env）
process.env.AUTH_MODE = 'enterprise';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-channel-policy-secret-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-channel-policy-' + crypto.randomUUID());
// 策略开关运行时读取，顶部清空确保每个测试独立设置
delete process.env.HESI_CHANNEL_POLICY;

const { test, before } = require('node:test');
const assert = require('node:assert');

const channelPolicy = require('../lib/channel-policy');
const rbac = require('../lib/auth/rbac');
const accounts = require('../lib/auth/accounts');
const { dispatchWSMessage } = require('../ws/message-dispatch');
const { createSession, requireAuth } = require('../lib/auth/session');

let bossId;
let staffId;

before(async () => {
  // 老板（admin）+ 员工（user），供实时账号重查 / 会话测试用
  await accounts.createUser({ username: 'boss', password: 'boss-pass-123', role: 'admin' });
  await accounts.createUser({ username: 'staff', password: 'staff-pass-123', role: 'user' });
  bossId = accounts.listUsers().find((u) => u.username === 'boss').id;
  staffId = accounts.listUsers().find((u) => u.username === 'staff').id;
});

/** 假 ws：可覆盖 _userId / _channelSource 以模拟握手后状态。 */
function fakeWS(role, extra) {
  return {
    _role: role,
    _userId: null,
    readyState: 1,
    sent: [],
    send(s) { this.sent.push(JSON.parse(s)); },
    ...extra,
  };
}

/** 最小 ctx：只关心 meshHub 是否被调用（与 comms-rbac.test.js 同构）。 */
function fakeCtx() {
  const calls = [];
  return {
    ctx: {
      meshHub: { handleMessage(ws, msg) { calls.push(msg.type); } },
      activePTYs: new Map(),
      orphanedTabs: new Map(),
      counters: { tabId: 0 },
      ptyPolicy: { checkInputAllowed: () => ({ allowed: true }) },
      agentManager: {},
      workflowEngine: { sendMessage() { calls.push('workflow.sendMessage'); } },
      digitalEmployeeTeam: {},
      contextStore: {},
      broadcast() {},
      killTab() {},
      killAllTabs() {},
      createPTY() { return null; },
    },
    calls,
  };
}

/** 假 res：requireAuth 成功路径不写响应，仅需 status/json/cookie 占位。 */
function fakeRes() {
  return {
    status() { return this; },
    json() { return this; },
    cookie() {},
  };
}

test('channelPolicyEnabled: 仅 lan-downgrade 启用（trim 容忍）', () => {
  delete process.env.HESI_CHANNEL_POLICY;
  assert.strictEqual(channelPolicy.channelPolicyEnabled(), false, '未设置 → 关');

  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  assert.strictEqual(channelPolicy.channelPolicyEnabled(), true, '精确值 → 开');

  process.env.HESI_CHANNEL_POLICY = 'something-else';
  assert.strictEqual(channelPolicy.channelPolicyEnabled(), false, '其他值 → 关');

  process.env.HESI_CHANNEL_POLICY = '  lan-downgrade  ';
  assert.strictEqual(channelPolicy.channelPolicyEnabled(), true, '首尾空白应容忍');

  delete process.env.HESI_CHANNEL_POLICY;
});

test('sourceOf: 回环 → loopback，非回环 / 代理头 → lan', () => {
  assert.strictEqual(channelPolicy.sourceOf({ socket: { remoteAddress: '127.0.0.1' } }), 'loopback');
  assert.strictEqual(channelPolicy.sourceOf({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), 'loopback');
  assert.strictEqual(channelPolicy.sourceOf({ socket: { remoteAddress: '::1' } }), 'loopback');

  assert.strictEqual(channelPolicy.sourceOf({ socket: { remoteAddress: '192.168.1.50' } }), 'lan');
  assert.strictEqual(channelPolicy.sourceOf({ socket: { remoteAddress: '10.0.0.9' } }), 'lan');

  // 代理头伪造：即使回环 IP 带 x-forwarded-* 也一律非本机（防反代绕过）
  assert.strictEqual(
    channelPolicy.sourceOf({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '10.0.0.9' } }),
    'lan'
  );
});

test('effectiveRoleForSource: 策略开时 lan+admin → user，回环 / 非 admin 原样', () => {
  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  try {
    // 只降不升：回环来源保持原角色
    assert.strictEqual(channelPolicy.effectiveRoleForSource('loopback', 'admin'), 'admin');
    assert.strictEqual(channelPolicy.effectiveRoleForSource('loopback', 'user'), 'user');
    // 非回环：admin 强制降 user
    assert.strictEqual(channelPolicy.effectiveRoleForSource('lan', 'admin'), 'user');
    // 非回环 + 非 admin：原样（不升级也不改动）
    assert.strictEqual(channelPolicy.effectiveRoleForSource('lan', 'user'), 'user');
    assert.strictEqual(channelPolicy.effectiveRoleForSource('lan', 'viewer'), 'viewer');
    // 无来源信息（如 wsCan 的 ws._channelSource 缺失）：按最保守非回环处理
    assert.strictEqual(channelPolicy.effectiveRoleForSource(undefined, 'admin'), 'user');
  } finally {
    delete process.env.HESI_CHANNEL_POLICY;
  }
});

test('effectiveRoleFor: 按 req 来源委托降级', () => {
  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  try {
    assert.strictEqual(
      channelPolicy.effectiveRoleFor({ socket: { remoteAddress: '127.0.0.1' } }, 'admin'),
      'admin',
      '回环 req 保留 admin'
    );
    assert.strictEqual(
      channelPolicy.effectiveRoleFor({ socket: { remoteAddress: '192.168.1.50' } }, 'admin'),
      'user',
      'LAN req 降级 user'
    );
  } finally {
    delete process.env.HESI_CHANNEL_POLICY;
  }
});

test('策略关闭时零行为变化：lan admin 保持 admin（默认部署不受影响）', () => {
  delete process.env.HESI_CHANNEL_POLICY;
  assert.strictEqual(channelPolicy.effectiveRoleForSource('lan', 'admin'), 'admin');
  assert.strictEqual(channelPolicy.effectiveRoleFor({ socket: { remoteAddress: '192.168.1.50' } }, 'admin'), 'admin');
});

test('wsCan 来源封顶: LAN admin 实时账号不得恢复 admin 权（绕过窗口封死）', () => {
  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  try {
    // 组成断言（钉死修复）：实时账号是 admin，但来源为 lan → 有效角色 user
    const liveAdmin = accounts.getUserById(bossId);
    assert.strictEqual(liveAdmin.role, 'admin', '前置：账号库里 boss 是 admin');
    const effective = channelPolicy.effectiveRoleForSource('lan', liveAdmin.role);
    assert.strictEqual(effective, 'user', 'lan 来源下 admin 降级为 user');
    assert.strictEqual(rbac.can(effective, 'users:write'), false, '降级后 admin 专属权限必须拒绝');
    assert.strictEqual(rbac.can('admin', 'users:write'), true, '原始 admin 角色持有该权限（未修复会绕过）');

    // 集成：握手已降级为 user 的 LAN 连接（_role=user, _userId=实时admin, _channelSource=lan）
    // 发 mesh:hello（comms:read）—— user 拥有该权限 → 放行到 MeshHub（工具均可用）
    const ws = fakeWS('user', { _userId: bossId, _channelSource: 'lan' });
    const { ctx, calls } = fakeCtx();
    dispatchWSMessage(ctx, ws, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
    assert.deepStrictEqual(calls, ['mesh:hello'], 'user 级权限应放行（降级后工具可用）');
    assert.strictEqual(ws.sent.length, 0, '不应产生拒绝回包');

    // 对照：同账号回环来源保持 admin（本机可用高级操作）
    const wsLo = fakeWS('admin', { _userId: bossId, _channelSource: 'loopback' });
    const r2 = fakeCtx();
    dispatchWSMessage(r2.ctx, wsLo, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
    assert.deepStrictEqual(r2.calls, ['mesh:hello'], '回环来源不受降级影响');
  } finally {
    delete process.env.HESI_CHANNEL_POLICY;
  }
});

test('requireAuth: LAN 会话降级 user，回环会话保留 admin', () => {
  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  try {
    const token = createSession({ id: bossId, username: 'boss', role: 'admin' });

    // LAN 来源 + 有效会话 → req.user.role = user
    const reqLan = {
      headers: { authorization: 'Bearer ' + token },
      socket: { remoteAddress: '192.168.1.50' },
      cookies: {},
      query: {},
    };
    let lanUser = null;
    requireAuth(reqLan, fakeRes(), () => { lanUser = reqLan.user; });
    assert.ok(lanUser, 'LAN 持有效会话应通过鉴权');
    assert.strictEqual(lanUser.role, 'user', 'LAN admin 会话降级为 user');
    assert.strictEqual(lanUser.id, bossId, '身份不变');

    // 回环来源 + 同一会话 → req.user.role = admin（本机保留高级操作）
    const reqLo = {
      headers: { authorization: 'Bearer ' + token },
      socket: { remoteAddress: '127.0.0.1' },
      cookies: {},
      query: {},
    };
    let loUser = null;
    requireAuth(reqLo, fakeRes(), () => { loUser = reqLo.user; });
    assert.strictEqual(loUser.role, 'admin', '回环会话保留 admin');
  } finally {
    delete process.env.HESI_CHANNEL_POLICY;
  }
});

test('wsCan 实时重查: 停用账号即使来源回环也即时失效（实时语义保留）', () => {
  process.env.HESI_CHANNEL_POLICY = 'lan-downgrade';
  try {
    accounts.setActive(staffId, false);
    try {
      const ws = fakeWS('user', { _userId: staffId, _channelSource: 'lan' });
      const { ctx, calls } = fakeCtx();
      dispatchWSMessage(ctx, ws, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
      assert.deepStrictEqual(calls, [], '停用账号不得放行');
      assert.strictEqual(ws.sent.length, 1);
      assert.strictEqual(ws.sent[0].type, 'mesh:error');
    } finally {
      accounts.setActive(staffId, true);
    }
  } finally {
    delete process.env.HESI_CHANNEL_POLICY;
  }
});