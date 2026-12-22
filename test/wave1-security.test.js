/**
 * Wave 1 安全修复单测（P0-1 / P2-1）。
 *
 * 覆盖：
 *  - P0-1 跨用户终端/Agent 劫持：孤儿 Agent 会话仅 owner/admin 可重挂；
 *    顺序 ID 已替换为不可预测的 UUID。
 *  - P2-1 数字员工 owner 语义：非 owner 且非 admin 不能删除他人 bot。
 *
 * 不依赖真实 WebSocket / PTY，直接驱动 manager 的纯逻辑。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createAgentSessionManager } = require('../ws/agent');
const { createDigitalEmployee, createDigitalEmployeeTeam } = require('../ws/digital-employee');

function makeAgentManager() {
  return createAgentSessionManager({
    createHeadlessPTY: () => ({ pid: 1, kill() {}, onData() {}, onExit() {}, process: {} }),
    resolveCommand: () => null,
    contextStore: null,
  });
}

/**
 * 造一个属于 u1 的孤儿 Agent 会话。
 *
 * 注意：reattachAgent 成功后会把条目从 orphanedAgents 移除（会话已交还给新
 * 连接），所以每个待测身份都必须用**独立的 sessionId**，否则后一个用例会因
 * 前一个用例消费掉孤儿而误判为「被拒」。
 */
function makeOrphan(mgr, sessionId, ownerId) {
  const ws = { _userId: ownerId, _role: 'user', readyState: 1, send() {} };
  mgr.initSessionMap(ws);
  const session = mgr.createAgentPTY('cmd', [], ws, sessionId, 'agentX');
  assert.ok(session, 'createAgentPTY 应返回 session');
  assert.strictEqual(session.ownerId, ownerId, 'session 应记录 ownerId');
  mgr.agentSessions.get(ws).set(sessionId, session);
  mgr.orphanAllAgentSessions(ws); // 模拟断线 → 进孤儿表
  const orphan = mgr.orphanedAgents.get(sessionId);
  assert.ok(orphan, '会话应进入孤儿表');
  assert.strictEqual(orphan.ownerId, ownerId);
  return orphan;
}

test('P0-1 reattachAgent: 非 owner 返回 null，owner / admin 可重挂', () => {
  const mgr = makeAgentManager();
  try {
    // ① 攻击者（不同用户）尝试重挂 → 必须被拒，且孤儿不被消费
    const orphan1 = makeOrphan(mgr, 's1', 'u1');
    const wsAttacker = { _userId: 'u2', _role: 'user', readyState: 1, send() {} };
    assert.strictEqual(mgr.reattachAgent(wsAttacker, 's1'), null, '攻击者不得重挂他人活体 Agent 会话');
    assert.strictEqual(mgr.orphanedAgents.get('s1'), orphan1, '被拒后孤儿应仍在表中（不被攻击者消费）');

    // ② owner 自己的另一连接重挂 → 成功（复用 s1，验证被拒后 owner 仍能拿回）
    const wsOwner2 = { _userId: 'u1', _role: 'user', readyState: 1, send() {} };
    assert.strictEqual(mgr.reattachAgent(wsOwner2, 's1'), orphan1, 'owner 应能重挂自己的会话');
    assert.strictEqual(mgr.orphanedAgents.has('s1'), false, '重挂成功后孤儿应出表');

    // ③ admin 可重挂他人会话（运维兜底）—— 用独立会话，避免被 ② 消费
    const orphan2 = makeOrphan(mgr, 's2', 'u1');
    const wsAdmin = { _userId: 'admin1', _role: 'admin', readyState: 1, send() {} };
    assert.strictEqual(mgr.reattachAgent(wsAdmin, 's2'), orphan2, 'admin 应能重挂任意会话');

    // ④ 遗留会话（ownerId 为空，升级前创建）保持旧行为，任何人可重挂（向后兼容）
    const orphan3 = makeOrphan(mgr, 's3', 'u1');
    orphan3.ownerId = null;
    const wsAny = { _userId: 'u2', _role: 'user', readyState: 1, send() {} };
    assert.strictEqual(mgr.reattachAgent(wsAny, 's3'), orphan3, '无 owner 的遗留会话应可重挂');
  } finally {
    mgr.close();
  }
});

test('P0-1 nextSessionId 随机化（不可预测、不可枚举）', () => {
  const mgr = makeAgentManager();
  const ids = new Set();
  for (let i = 0; i < 20; i++) {
    const id = mgr.nextSessionId();
    assert.match(id, /^agent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, '应为 UUID v4 形态');
    ids.add(id);
  }
  assert.strictEqual(ids.size, 20, '20 次生成的 ID 应全部唯一');
});

test('P2-2 de:task-* 按 owner 定向广播（不再全员扇出）', async () => {
  const { createTaskRunner } = require('../ws/digital-employee-worker');
  const global_ = [];          // 走全局 broadcast 的事件（应为空）
  const directed = [];         // 走定向 broadcastTo 的事件
  const pool = {
    async start() { return JSON.stringify({ ok: true, sessionId: 'sid-1' }); },
    async poll() { return JSON.stringify({ ok: true, status: 'done', output: 'hi', pendingCallbackCount: 0 }); },
    async cancel() { return JSON.stringify({ ok: true }); },
  };
  const runner = createTaskRunner({
    agentPool: pool,
    broadcast: (d) => global_.push(d),
    broadcastTo: (userId, d) => directed.push({ userId, d }),
    pollIntervalMs: 1,
  });
  const emp = createDigitalEmployee({ role: 'assistant', agentId: 'a1' });
  emp.ownerId = 'u1';

  await runner.runOne(emp, { id: 't1', label: 'demo', task: 'hi' });

  const taskEvents = directed.filter(e => e.d && String(e.d.type).startsWith('de:'));
  assert.ok(taskEvents.length > 0, 'de:* 事件应走定向广播');
  assert.ok(taskEvents.every(e => e.userId === 'u1'), '定向广播的收件人应是 bot 的 owner');
  assert.ok(taskEvents.some(e => e.d.type === 'de:task-start'), '应含 de:task-start');
  assert.ok(taskEvents.some(e => e.d.type === 'de:task-done'), '应含 de:task-done');
  assert.strictEqual(global_.length, 0, '有 broadcastTo 时不应再走全局 broadcast（防跨用户泄露）');
});

test('P2-2 无 broadcastTo 时回退全局广播（向后兼容，不炸）', async () => {
  const { createTaskRunner } = require('../ws/digital-employee-worker');
  const events = [];
  const pool = {
    async start() { return JSON.stringify({ ok: true, sessionId: 'sid-1' }); },
    async poll() { return JSON.stringify({ ok: true, status: 'done', output: 'hi', pendingCallbackCount: 0 }); },
    async cancel() { return JSON.stringify({ ok: true }); },
  };
  const runner = createTaskRunner({ agentPool: pool, broadcast: (d) => events.push(d), pollIntervalMs: 1 });
  const emp = createDigitalEmployee({ role: 'assistant', agentId: 'a1' });

  await runner.runOne(emp, { id: 't1', label: 'demo', task: 'hi' });
  assert.ok(events.some(e => e.type === 'de:task-done'), '缺省 broadcastTo 时应退回全局 broadcast');
});

test('P2-1 unregister: 非 owner 且非 admin 返回 false（防跨用户删除）', () => {
  const team = createDigitalEmployeeTeam({ contextStore: null });
  const emp = createDigitalEmployee({ role: 'coder', agentId: 'a1' });
  const id = emp.id;
  emp.ownerId = 'u1';
  team.register(emp);
  assert.ok(team.findById(id), '注册后应存在');

  // 攻击者删除 → 失败，bot 仍在
  assert.strictEqual(team.unregister(id, 'u2', 'user'), false);
  assert.ok(team.findById(id), '被拒后 bot 应仍在');

  // owner 删除 → 成功
  assert.strictEqual(team.unregister(id, 'u1', 'user'), true);
  assert.strictEqual(team.findById(id), null, 'owner 删除后 bot 应消失');

  // admin 可删除他人 bot（运维兜底）
  const emp2 = createDigitalEmployee({ role: 'pm', agentId: 'a2' });
  const id2 = emp2.id;
  emp2.ownerId = 'u1';
  team.register(emp2);
  assert.strictEqual(team.unregister(id2, 'admin', 'admin'), true, 'admin 应能删除他人 bot');
  assert.strictEqual(team.findById(id2), null);

  // 无 owner 的遗留 bot（ownerId 空）仍可按旧行为删除（向后兼容）
  const emp3 = createDigitalEmployee({ role: 'sales', agentId: 'a3' });
  const id3 = emp3.id;
  team.register(emp3);
  assert.strictEqual(team.unregister(id3, 'u9', 'user'), true, '无 owner 的遗留 bot 应可删除');
});
