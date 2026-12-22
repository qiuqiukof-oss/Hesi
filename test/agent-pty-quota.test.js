/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Agent PTY 会话配额（wave2 C2/C4）专属测试。
//
// 背景：agent PTY（headless AI 终端）原本无全局上限，单个用户可无限开 PTY
// 拖垮整服。wave2 加「per-user + 全局」双护栏，且刻意用**派生计数**——
// 实时遍历 agentSessions + orphanedAgents 中仍持有 .pty 的会话，不维护独立
// 计数器（避免手动增删泄露导致永久锁用户）。
//
// C4 关键：孤儿（orphanedAgents，客户端断线但 PTY 仍存活）按 ownerId 计入其
// 主人配额 —— 反复断线堆积的孤儿 PTY 也占用 owner 额度，不会悄悄占满全局。
//
// 测试用 mock createHeadlessPTY（不真正 spawn 进程），仅验证配额闸的拒否逻辑。
// 依赖 config 默认上限：per-user = QCLI_MAX_PTY_PER_USER(8)，global = QCLI_MAX_PTY_GLOBAL(40)。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const config = require('../lib/config');
const { createAgentSessionManager } = require('../ws/agent');

function makeFakePty() {
  return {
    pid: 9999,
    exitCode: null,
    process: true,
    _startTime: Date.now(),
    kill() { /* noop */ },
    on() { /* noop */ },
    write() { /* noop */ },
    resize() { /* noop */ },
  };
}

function makeWs(userId) {
  return { _userId: userId, _role: 'user', readyState: 1, send() {} };
}

function register(mgr, ws, sessionId, session) {
  if (!mgr.agentSessions.has(ws)) mgr.agentSessions.set(ws, new Map());
  mgr.agentSessions.get(ws).set(sessionId, session);
}

test('C2 per-user PTY 配额：单用户达上限后 createAgentPTY 返回 null', () => {
  const mgr = createAgentSessionManager({
    createHeadlessPTY: () => makeFakePty(),
    resolveCommand: () => true,
    contextStore: null,
  });
  const ws = makeWs('alice');
  try {
    let created = 0;
    for (let i = 0; i < config.QCLI_MAX_PTY_PER_USER + 2; i++) {
      const s = mgr.createAgentPTY('sh', [], ws, `s${i}`, `a${i}`);
      if (s) { created++; register(mgr, ws, `s${i}`, s); }
    }
    assert.strictEqual(created, config.QCLI_MAX_PTY_PER_USER, '仅创建 per-user 上限数');
    // 已占满，再建一个必须被拒（返回 null）
    const blocked = mgr.createAgentPTY('sh', [], ws, 'overflow', 'of');
    assert.strictEqual(blocked, null, 'per-user 满后拒绝');
  } finally {
    mgr.close();
  }
});

test('C2 全局 PTY 配额：跨用户叠加达全局硬顶后新请求被拒', () => {
  const mgr = createAgentSessionManager({
    createHeadlessPTY: () => makeFakePty(),
    resolveCommand: () => true,
    contextStore: null,
  });
  try {
    const perUser = config.QCLI_MAX_PTY_PER_USER;
    const global = config.QCLI_MAX_PTY_GLOBAL;
    const userCount = Math.ceil(global / perUser);
    let total = 0;
    for (let u = 0; u < userCount; u++) {
      const ws = makeWs(`u${u}`);
      for (let i = 0; i < perUser; i++) {
        const s = mgr.createAgentPTY('sh', [], ws, `u${u}-${i}`, `ua${u}-${i}`);
        if (s) { total++; register(mgr, ws, `u${u}-${i}`, s); }
      }
    }
    assert.strictEqual(total, global, `全局恰好打满 ${global}`);
    // 任意新用户再建 → 全局满，拒绝
    const wsNew = makeWs('newguy');
    const blocked = mgr.createAgentPTY('sh', [], wsNew, 'x', 'x');
    assert.strictEqual(blocked, null, '全局满后新用户被拒');
  } finally {
    mgr.close();
  }
});

test('C4 孤儿 PTY 计入 owner 配额：孤儿占用后活体创建被限额拦截', () => {
  const mgr = createAgentSessionManager({
    createHeadlessPTY: () => makeFakePty(),
    resolveCommand: () => true,
    contextStore: null,
  });
  const ws = makeWs('bob');
  try {
    // 预先放一个 bob 的孤儿 PTY（客户端断线但 PTY 仍存活）
    mgr.orphanedAgents.set('orphan-1', { pty: makeFakePty(), ownerId: 'bob', _orphaned: true });

    // bob 还能建 (per-user - 1) 个活体；孤儿(1) + 活体(per-user-1) = 上限
    let created = 0;
    for (let i = 0; i < config.QCLI_MAX_PTY_PER_USER; i++) {
      const s = mgr.createAgentPTY('sh', [], ws, `b${i}`, `ba${i}`);
      if (s) { created++; register(mgr, ws, `b${i}`, s); }
    }
    assert.strictEqual(created, config.QCLI_MAX_PTY_PER_USER - 1, '孤儿已占 1 个名额');
    const blocked = mgr.createAgentPTY('sh', [], ws, 'bover', 'bo');
    assert.strictEqual(blocked, null, '孤儿占额后活体达上限被拒');
  } finally {
    mgr.close();
  }
});

test('C4 孤儿不计入他人配额：bob 的孤儿不影响 alice 正常创建', () => {
  const mgr = createAgentSessionManager({
    createHeadlessPTY: () => makeFakePty(),
    resolveCommand: () => true,
    contextStore: null,
  });
  try {
    mgr.orphanedAgents.set('orphan-bob', { pty: makeFakePty(), ownerId: 'bob', _orphaned: true });
    const wsAlice = makeWs('alice');
    let created = 0;
    for (let i = 0; i < config.QCLI_MAX_PTY_PER_USER; i++) {
      const s = mgr.createAgentPTY('sh', [], wsAlice, `a${i}`, `aa${i}`);
      if (s) { created++; register(mgr, wsAlice, `a${i}`, s); }
    }
    assert.strictEqual(created, config.QCLI_MAX_PTY_PER_USER, 'alice 不受 bob 孤儿影响，可取满自身 per-user');
    // alice 第 per-user+1 个才被拒（因她自己的活体已满，与 bob 孤儿无关）
    const blocked = mgr.createAgentPTY('sh', [], wsAlice, 'aover', 'ao');
    assert.strictEqual(blocked, null, 'alice 自身活体满后被拒');
  } finally {
    mgr.close();
  }
});
