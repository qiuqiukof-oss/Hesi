/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 通讯（mesh）与 WS 执行面的角色闸回归
//
// 背景：mesh:* 消息此前在 dispatchWSMessage 里被「提前 return」直接交给 MeshHub，
// 排在所有 wsCanWrite 之前 —— 等于完全无闸。而 mesh:hello 的应答里带 channelKey
// （频道对称密钥），任何能建立 WS 的连接拿到即可解密全部频道通讯。
//
// 本测试钉死：
//   1) comms:read / comms:write 的角色矩阵
//   2) guest 发 mesh:* 一律被拒（拿不到 channelKey）
//   3) viewer 可收不可发
//   4) user/admin 收发俱全
//   5) agent:msg（执行面写）对只读角色关闭
// ============================================================
const test = require('node:test');
const assert = require('node:assert');

const rbac = require('../lib/auth/rbac');
const { dispatchWSMessage } = require('../ws/message-dispatch');

/** 构造一个最小可用的假 ws，记录服务端回给它的消息。 */
function fakeWS(role) {
  return {
    _role: role,
    _userId: null,
    readyState: 1,
    sent: [],
    send(s) { this.sent.push(JSON.parse(s)); },
  };
}

/** 构造最小 ctx：只关心 meshHub 是否被调用。 */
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

test('comms 权限矩阵：guest 无收发，viewer 可收不可发，user/admin 收发俱全', () => {
  assert.strictEqual(rbac.can('guest', 'comms:read'), false, 'guest 不得拿到频道密钥');
  assert.strictEqual(rbac.can('guest', 'comms:write'), false, 'guest 不得发消息');

  assert.strictEqual(rbac.can('viewer', 'comms:read'), true, 'viewer 是内部只读员工，可收');
  assert.strictEqual(rbac.can('viewer', 'comms:write'), false, 'viewer 只读，不可发');

  assert.strictEqual(rbac.can('user', 'comms:read'), true);
  assert.strictEqual(rbac.can('user', 'comms:write'), true);

  assert.strictEqual(rbac.can('admin', 'comms:read'), true);
  assert.strictEqual(rbac.can('admin', 'comms:write'), true);
});

test('guest 的 mesh:hello 被拒绝，MeshHub 不被调用（拿不到 channelKey）', () => {
  const ws = fakeWS('guest');
  const { ctx, calls } = fakeCtx();
  dispatchWSMessage(ctx, ws, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
  assert.deepStrictEqual(calls, [], 'MeshHub 不应被调用');
  assert.strictEqual(ws.sent.length, 1);
  assert.strictEqual(ws.sent[0].type, 'mesh:error');
});

test('guest 的 mesh:msg 同样被拒绝', () => {
  const ws = fakeWS('guest');
  const { ctx, calls } = fakeCtx();
  dispatchWSMessage(ctx, ws, { type: 'mesh:msg', channel: '#mesh' });
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(ws.sent[0].type, 'mesh:error');
});

test('viewer 可以 mesh:hello / mesh:join（收），但 mesh:msg / mesh:nick 被拒（发）', () => {
  const wsRead = fakeWS('viewer');
  const r1 = fakeCtx();
  dispatchWSMessage(r1.ctx, wsRead, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
  dispatchWSMessage(r1.ctx, wsRead, { type: 'mesh:join', channel: '#dev' });
  assert.deepStrictEqual(r1.calls, ['mesh:hello', 'mesh:join']);
  assert.strictEqual(wsRead.sent.length, 0, '读操作不应产生拒绝回包');

  const wsWrite = fakeWS('viewer');
  const r2 = fakeCtx();
  dispatchWSMessage(r2.ctx, wsWrite, { type: 'mesh:msg', channel: '#mesh' });
  dispatchWSMessage(r2.ctx, wsWrite, { type: 'mesh:nick', nick: 'spoof' });
  assert.deepStrictEqual(r2.calls, [], '写操作不应到达 MeshHub');
  assert.strictEqual(wsWrite.sent.length, 2);
  assert.ok(wsWrite.sent.every((m) => m.type === 'mesh:error'));
});

test('user（成员）mesh 收发均放行', () => {
  const ws = fakeWS('user');
  const { ctx, calls } = fakeCtx();
  dispatchWSMessage(ctx, ws, { type: 'mesh:hello', xPub: 'x', edPub: 'e' });
  dispatchWSMessage(ctx, ws, { type: 'mesh:msg', channel: '#mesh' });
  dispatchWSMessage(ctx, ws, { type: 'mesh:nick', nick: 'bob' });
  assert.deepStrictEqual(calls, ['mesh:hello', 'mesh:msg', 'mesh:nick']);
  assert.strictEqual(ws.sent.length, 0);
});

test('agent:msg 对只读角色关闭，对成员放行', () => {
  const wsViewer = fakeWS('viewer');
  const rv = fakeCtx();
  dispatchWSMessage(rv.ctx, wsViewer, { type: 'agent:msg', kind: 'ask', to: 'a1' });
  assert.deepStrictEqual(rv.calls, [], 'viewer 不应能向运行中的 agent 投递消息');
  assert.strictEqual(wsViewer.sent[0].type, 'agent:error');

  const wsUser = fakeWS('user');
  const ru = fakeCtx();
  dispatchWSMessage(ru.ctx, wsUser, { type: 'agent:msg', kind: 'ask', to: 'a1' });
  assert.deepStrictEqual(ru.calls, ['workflow.sendMessage']);
});

test('成员（user）持有多维表格 / 内容工作区所需的 workspaces:write', () => {
  // 回归钉子：这三块的挂载点写档都是 workspaces:write，
  // 若哪天被误改成 config:write，成员会瞬间全线 403。
  assert.strictEqual(rbac.can('user', 'workspaces:write'), true);
  assert.strictEqual(rbac.can('user', 'workspaces:read'), true);
  assert.strictEqual(rbac.can('viewer', 'workspaces:write'), false);
  assert.strictEqual(rbac.can('guest', 'workspaces:write'), false);
  // 成员不该拿到系统配置写权（CLI / 设置 / 模型供应商 / 技能 / 专家）
  assert.strictEqual(rbac.can('user', 'config:write'), false);
});
