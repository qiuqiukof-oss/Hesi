/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// leader（部门领导）角色能力闭环回归。
// 设计边界（与讨论结论一致）：
//   - leader 拥有成员(user)全部业务权 + 管理层增量 users:read / users:create / users:approve
//   - leader 刻意不拿：config:write（系统配置）、users:write（成员启停/删/改密/提权）、
//     audit:*（审计导出）、admin:all
//   - leader 仍是 non-admin → AI 工具走自己的沙箱（data/user-workspaces/<uid>/），不碰全局工作区
//   - 审批闸：企业模式下 leader 本人发起的公共记录变更直接执行；成员(user)发起的进队列，由 admin/leader 审批
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-leader-'));
process.env.HESI_DATA_DIR = TMP;
process.env.AUTH_MODE = 'enterprise';
// 让 config 重新读取 env（AUTH_MODE 在企业模式下影响审批闸阈值）
for (const k of Object.keys(require.cache)) {
  if (k.includes(`${path.sep}lib${path.sep}config`)) delete require.cache[k];
}

const rbac = require('../lib/auth/rbac');
const approvals = require('../lib/approvals');
const { ensureManager } = require('../routes/approvals');

test('rbac: leader 在角色列表中，且不是 admin', () => {
  assert.ok(rbac.ROLES.includes('leader'), 'leader 应存在于 ROLES');
  assert.strictEqual(rbac.can('leader', 'admin:all'), false, 'leader 非 admin，无 admin:all');
});

test('rbac: leader 拥有成员全部业务权', () => {
  const memberCaps = [
    'sessions:read', 'sessions:control', 'workspaces:read', 'workspaces:write',
    'metrics:read', 'license:read', 'config:read', 'files:read',
    'comms:read', 'comms:write',
  ];
  for (const p of memberCaps) {
    assert.strictEqual(rbac.can('leader', p), true, `leader 应持有成员能力 ${p}`);
  }
});

test('rbac: leader 拥有管理层增量 users:read / users:create / users:approve', () => {
  assert.strictEqual(rbac.can('leader', 'users:read'), true);
  assert.strictEqual(rbac.can('leader', 'users:create'), true);
  assert.strictEqual(rbac.can('leader', 'users:approve'), true);
});

test('rbac: leader 刻意不拿系统配置 / 审计 / 成员管理 / 提权', () => {
  const denied = ['config:write', 'users:write', 'audit:read', 'audit:export', 'admin:all'];
  for (const p of denied) {
    assert.strictEqual(rbac.can('leader', p), false, `leader 不应持有 ${p}`);
  }
});

test('rbac: leader 不能自我提权——normalizeRole 不赋予额外能力', () => {
  // leader 是合法角色，但不含 admin:all；任何"把 leader 当 admin 用"的路径都必须显式校验 role==='admin'
  assert.strictEqual(rbac.normalizeRole('leader'), 'leader');
  assert.strictEqual(rbac.can('leader', 'users:write'), false);
});

test('approvals: 企业模式下 leader 直接执行，user 进审批队列', () => {
  const reqLeader = { user: { id: 'L1', username: 'lead', role: 'leader' } };
  const reqUser = { user: { id: 'U1', username: 'mem', role: 'user' } };

  const r1 = approvals.withOwnerApproval({
    req: reqLeader, type: 't', summary: 's', action: 'connector:onboard', params: { enabled: false },
  });
  assert.strictEqual(r1.executed, true, 'leader 应直接执行公共记录变更（不进队列）');

  const r2 = approvals.withOwnerApproval({
    req: reqUser, type: 't', summary: 's', action: 'connector:onboard', params: { enabled: false },
  });
  assert.strictEqual(r2.pending, true, 'user 应进审批队列，由 admin/leader 审批');
  assert.ok(r2.approvalId, 'pending 应返回 approvalId');
});

test('审批闸 ensureManager: leader 可访问，非管理层 403', () => {
  // 企业模式 + leader → 放行
  let nexted = false;
  ensureManager(
    { user: { role: 'leader' } },
    { status() { return this; }, json() {} },
    () => { nexted = true; },
  );
  assert.strictEqual(nexted, true, '企业模式下 leader 应能访问待审批');

  // 企业模式 + user → 403
  let code = 0;
  ensureManager(
    { user: { role: 'user' } },
    { status(c) { code = c; return this; }, json() {} },
    () => {},
  );
  assert.strictEqual(code, 403, '企业模式下普通成员不应访问待审批');
});

test('审批闸 ensureManager: 非企业模式恒放行（requireAuth 短路为 admin）', () => {
  // config.AUTH_MODE 在加载期已缓存，需清 config + routes/approvals 缓存后重读 env
  process.env.AUTH_MODE = 'local';
  for (const k of Object.keys(require.cache)) {
    if (k.includes(`${path.sep}lib${path.sep}config`) || k.includes(`${path.sep}routes${path.sep}approvals`)) delete require.cache[k];
  }
  const { ensureManager: emLocal } = require('../routes/approvals');
  let nexted = false;
  emLocal(
    { user: { role: 'guest' } },
    { status() { return this; }, json() {} },
    () => { nexted = true; },
  );
  assert.strictEqual(nexted, true, '非企业模式应恒放行');

  // 还原企业模式缓存，避免影响同进程后续测试
  process.env.AUTH_MODE = 'enterprise';
  for (const k of Object.keys(require.cache)) {
    if (k.includes(`${path.sep}lib${path.sep}config`) || k.includes(`${path.sep}routes${path.sep}approvals`)) delete require.cache[k];
  }
  require('../routes/approvals');
});
