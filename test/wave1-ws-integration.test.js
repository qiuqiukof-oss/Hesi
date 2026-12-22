/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Phase2 (P1-3) context 读写分离 —— 直接驱动 dispatchWSMessage 的真实分发逻辑。
//
// 为什么直接调 dispatchWSMessage + 带 _role 的假 ws，而不是再走一遍真实握手：
//   Phase2 P1-3 改的只是「闸的条件」——读操作从 wsCanWrite(workspaces:write)
//   降为 wsCanRead(workspaces:read)。这个判定是纯 rbac 计算，取决于 ws._role。
//   鉴权链路（cookie → _role 挂载）本轮未改动，已由 ws-auth.test.js 覆盖。
//   用假 ws 把 _role 钉死，能把测试精确锁定在「读写分离」这一改动上，
//   既确定又不依赖测试环境下回环/企业模式的握手细节（旧 wave1 测试就曾因
//   回环来源把 viewer cookie 兜底成 guest，假阴性地「通过」）。
//
// 覆盖：
//   - viewer（持 workspaces:read，无 workspaces:write）：context:get/query/snapshot/stats 全部放行；context:clear 拒绝
//   - guest（持 workspaces:read，无 workspaces:write）：context:get 放行；context:clear 拒绝
//   - user（持 workspaces:write）：context:clear 放行
//   - admin：读 + 写 全部放行（admin 直通）
'use strict';

const assert = require('node:assert');
const test = require('node:test');
const { dispatchWSMessage } = require('../ws/message-dispatch');

// 最小 ctx：context 系列操作只用得到 contextStore，其余字段给桩即可。
function makeCtx(store) {
  return {
    activePTYs: new Map(), orphanedTabs: new Map(), ptyPolicy: {}, agentManager: {},
    workflowEngine: {}, digitalEmployeeTeam: {}, contextStore: store,
    broadcast() {}, killTab() {}, killAllTabs() {}, createPTY() {},
  };
}

// 桩 contextStore：返回值供 dispatch 组装响应（值是否被截断不影响闸判定）。
function makeStore() {
  return {
    get: () => null,
    query: () => [],
    findByTag: () => [],
    getAllByType: () => [],
    snapshot: () => [],
    get stats() { return { count: 0 }; },
    clear: () => {},
  };
}

function fakeWs(role) {
  const sent = [];
  return {
    _role: role, _userId: null, readyState: 1,
    send: (d) => sent.push(JSON.parse(d)),
    sent,
  };
}

function dispatch(role, type, extra = {}) {
  const ws = fakeWs(role);
  dispatchWSMessage(makeCtx(makeStore()), ws, { type, ...extra });
  return ws.sent[0];
}

test('P1-3 viewer：context 读放行、写（clear）拒绝', () => {
  for (const t of ['context:get', 'context:query', 'context:snapshot', 'context:stats']) {
    const r = dispatch('viewer', t, t === 'context:get' ? { key: 'k' } : {});
    assert.notStrictEqual(r && r.type, 'error', `viewer 应读到 ${t}`);
  }
  const c = dispatch('viewer', 'context:clear');
  assert.strictEqual(c.type, 'error', 'viewer 不应能 context:clear（缺 workspaces:write）');
  assert.match(c.error, /Insufficient permissions/);
});

test('P1-3 guest：context 读放行、写（clear）拒绝', () => {
  const g = dispatch('guest', 'context:stats');
  assert.notStrictEqual(g && g.type, 'error', 'guest 应读到 context:stats（持 workspaces:read）');
  const c = dispatch('guest', 'context:clear');
  assert.strictEqual(c.type, 'error', 'guest 不应能 context:clear');
  assert.match(c.error, /Insufficient permissions/);
});

test('P1-3 user：context 读放行；clear 收敛为 admin（审查v4 批次A-8）', () => {
  for (const t of ['context:get', 'context:query', 'context:snapshot', 'context:stats']) {
    const r = dispatch('user', t, t === 'context:get' ? { key: 'k' } : {});
    assert.notStrictEqual(r && r.type, 'error', `user 应读到 ${t}`);
  }
  const c = dispatch('user', 'context:clear');
  assert.strictEqual(c.type, 'error', 'user 不应能 context:clear（全局清空仅 admin）');
  assert.match(c.error, /仅管理员/);
});

test('P1-3 admin：context 读 + 写 全部放行（admin 直通）', () => {
  const c = dispatch('admin', 'context:clear');
  assert.strictEqual(c.type, 'context:cleared', 'admin 应能 context:clear');
  const s = dispatch('admin', 'context:stats');
  assert.notStrictEqual(s && s.type, 'error', 'admin 应读到 context:stats');
});
