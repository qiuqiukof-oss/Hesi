/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次 B 守卫：LOOP 韧性
//   B1 跨步上下文继承 —— nonStreamingChat 必须回传（已裁剪/封顶的）messages；
//                        runStepViaChatLLM 必须能以 priorMessages 为起点继续。
//   B4 anti-loop 提示   —— Plan 步骤 system prompt 必须包含「勿机械重试相同命令」条款。
//   C  语义 compact     —— 必须由 HESI_PLAN_SEMANTIC_COMPACT 控制且默认关闭（零行为变更）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// ── B1（行为）：非流式返回值必须带 messages ──

test('B1 行为：nonStreamingChat(openai) 返回 messages，含 system/user/assistant 全链', async () => {
  const origFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { role: 'assistant', content: '已完成步骤一' } }],
      usage: { total_tokens: 10 },
    }),
  });
  try {
    const { nonStreamingChat } = require('../routes/chat');
    const res = await nonStreamingChat(
      [{ role: 'system', content: 'SYS' }, { role: 'user', content: '步骤一' }],
      'test-key', 'gpt-4o-mini', 'openai', 'https://example.invalid/v1', null, 'sess-b1', [],
    );
    assert.equal(res.content, '已完成步骤一');
    assert.ok(Array.isArray(res.messages), 'B1：必须回传 messages 数组供跨步继承');
    assert.equal(res.messages.length, 3, 'system + user + assistant');
    assert.equal(res.messages[0].role, 'system');
    assert.equal(res.messages[2].role, 'assistant');
    assert.equal(res.messages[2].content, '已完成步骤一');
  } finally {
    global.fetch = origFetch;
  }
});

test('B1 行为：nonStreamingChat(anthropic) 同样回传 messages', async () => {
  const origFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ content: [{ type: 'text', text: 'done-a' }], usage: {} }),
  });
  try {
    const { nonStreamingChat } = require('../routes/chat');
    const res = await nonStreamingChat(
      [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'go' }],
      'test-key', 'claude-sonnet-4-20250514', 'anthropic', 'https://example.invalid/v1', null, 'sess-b1a', [],
    );
    assert.equal(res.content, 'done-a');
    assert.ok(Array.isArray(res.messages), 'B1：anthropic 分支也必须回传 messages');
    assert.equal(res.messages[0].role, 'system', 'system 必须保留在数组内（跨步继承时不丢系统提示）');
  } finally {
    global.fetch = origFetch;
  }
});

// ── B1（行为）：runStepViaChatLLM 以 priorMessages 为起点 ──

test('B1 行为：runStepViaChatLLM 继承 priorMessages（不再每步失忆重建）', async () => {
  const origFetch = global.fetch;
  let sentMessages = null;
  global.fetch = async (_url, init) => {
    sentMessages = JSON.parse(init.body).messages;
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { role: 'assistant', content: '步骤二完成' } }], usage: null }),
    };
  };
  try {
    const { runStepViaChatLLM } = require('../routes/ai-tools/run-plan');
    const prior = [
      { role: 'system', content: 'PLAN-SYS' },
      { role: 'user', content: '步骤一：建目录' },
      { role: 'assistant', content: '已建目录，但 npm install 失败（Exit code: 1）' },
    ];
    const res = await runStepViaChatLLM(
      { id: 't2' }, { goal: '步骤二：装依赖', action: 'npm ci' }, { scope_paths: [], forbidden: [] },
      { apiKey: 'k', model: 'gpt-4o-mini', provider: 'openai', baseUrl: 'https://example.invalid/v1' },
      { priorMessages: prior },
    );
    assert.equal(res.status, 'done');
    assert.ok(sentMessages, '应已发出请求');
    assert.equal(sentMessages[0].content, 'PLAN-SYS', '首条仍为 system');
    assert.ok(
      sentMessages.some((m) => String(m.content || '').includes('npm install 失败')),
      'B1：前序失败指纹必须随上下文继承进来，供 LLM 学习避免重复踩坑',
    );
    assert.ok(
      String(sentMessages[sentMessages.length - 1].content).includes('步骤二'),
      '本步 user 追加在末尾',
    );
    assert.ok(Array.isArray(res.messages), '本步应回传 messages 供下一步继承');
  } finally {
    global.fetch = origFetch;
  }
});

test('B1 行为：无 priorMessages 时退回原行为 [system, user]', async () => {
  const origFetch = global.fetch;
  let sentMessages = null;
  global.fetch = async (_url, init) => {
    sentMessages = JSON.parse(init.body).messages;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }) };
  };
  try {
    const { runStepViaChatLLM } = require('../routes/ai-tools/run-plan');
    await runStepViaChatLLM(
      { id: 't1' }, { goal: '首步' }, {},
      { apiKey: 'k', model: 'gpt-4o-mini', provider: 'openai', baseUrl: 'https://example.invalid/v1' },
      {},
    );
    assert.equal(sentMessages.length, 2, '首步仍为 [system, user] 两条（零回归）');
    assert.equal(sentMessages[0].role, 'system');
    assert.equal(sentMessages[1].role, 'user');
  } finally {
    global.fetch = origFetch;
  }
});

// ── B2/B4（行为）：STALL retryHint 注入本步提示 ──

test('B4 行为：retryHint 存在时注入「勿重复相同操作」告警到本步 user', async () => {
  const origFetch = global.fetch;
  let sentMessages = null;
  global.fetch = async (_url, init) => {
    sentMessages = JSON.parse(init.body).messages;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }) };
  };
  try {
    const { runStepViaChatLLM } = require('../routes/ai-tools/run-plan');
    await runStepViaChatLLM(
      { id: 't3' }, { goal: '重试步骤' }, {},
      { apiKey: 'k', model: 'gpt-4o-mini', provider: 'openai', baseUrl: 'https://example.invalid/v1' },
      { retryHint: '原地重复（连续两轮签名相同）' },
    );
    const last = String(sentMessages[sentMessages.length - 1].content);
    assert.match(last, /原地重复/, 'B4：STALL 原因必须注入本步提示');
    assert.match(last, /更换参数或思路/, 'B4：必须明确要求换思路而非机械重试');
  } finally {
    global.fetch = origFetch;
  }
});

// ── B4（源码）：system prompt anti-loop 条款 ──

test('B4 源码：PLAN_STEP_SYSTEM_PROMPT 含 anti-loop 条款', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/ai-tools/run-plan.js'), 'utf8');
  const promptIdx = src.indexOf('PLAN_STEP_SYSTEM_PROMPT');
  assert.ok(promptIdx > 0, '应存在 PLAN_STEP_SYSTEM_PROMPT');
  const promptBlock = src.slice(promptIdx, promptIdx + 1500);
  assert.match(promptBlock, /不要机械地重试完全相同的命令|不要机械地重试|机械/, 'anti-loop 条款缺失');
  assert.match(promptBlock, /更换参数或思路/, '必须要求换参/换思路');
});

// ── C（源码）：语义 compact 由 env 控制且默认关 ──

test('C 源码：语义 compact 受 HESI_PLAN_SEMANTIC_COMPACT 控制，默认关闭', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/chat/index.js'), 'utf8');
  assert.ok(src.includes('maybeSemanticCompact'), '应存在 maybeSemanticCompact');
  assert.ok(
    src.includes("process.env.HESI_PLAN_SEMANTIC_COMPACT !== '1'"),
    'C：必须由 HESI_PLAN_SEMANTIC_COMPACT 显式开启（默认关，零行为变更）',
  );
});

test('C 行为：开启后触发摘要，旧历史被 [历史摘要] 替换（开关不是死代码）', async () => {
  process.env.HESI_PLAN_SEMANTIC_COMPACT = '1';
  const origFetch = global.fetch;
  const bodies = [];
  global.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      // 第 1 次调用 = 摘要器
      return { ok: true, json: async () => ({ choices: [{ message: { content: '要点：前 24 轮已建目录并 3 次安装失败' } }] }) };
    }
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: '最终答复' } }] }) };
  };
  try {
    const { nonStreamingChat } = require('../routes/chat');
    // 构造 30 轮工具历史（远超窗口 70%），确保命中摘要条件
    const msgs = [{ role: 'system', content: 'S' }];
    for (let i = 0; i < 30; i++) {
      msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'exec_terminal', arguments: '{}' } }] });
      msgs.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(20000) });
    }
    const res = await nonStreamingChat(msgs, 'k', 'gpt-4o-mini', 'openai', 'https://example.invalid/v1', null, 's-c', []);
    assert.equal(res.content, '最终答复');
    assert.equal(bodies.length, 2, '开启后应多出一次摘要 LLM 调用');
    const sent = bodies[1].messages;
    assert.ok(
      sent.some((m) => String(m.content || '').includes('[历史摘要]')),
      'C：旧历史应被压缩为 [历史摘要] 消息',
    );
    assert.equal(sent[0].role, 'system', 'system 头必须保留');
    assert.ok(sent.length < msgs.length, '摘要后消息条数应显著减少');
  } finally {
    global.fetch = origFetch;
    delete process.env.HESI_PLAN_SEMANTIC_COMPACT;
  }
});

test('C 行为：默认关闭时 maybeSemanticCompact 不改变消息（零回归）', async () => {
  delete process.env.HESI_PLAN_SEMANTIC_COMPACT;
  const origFetch = global.fetch;
  let callCount = 0;
  global.fetch = async () => {
    callCount++;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'x' } }] }) };
  };
  try {
    const { nonStreamingChat } = require('../routes/chat');
    const msgs = [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }];
    const res = await nonStreamingChat(msgs, 'k', 'gpt-4o-mini', 'openai', 'https://example.invalid/v1', null, 's', []);
    assert.equal(callCount, 1, '默认关闭时不得额外发起摘要 LLM 调用');
    assert.equal(res.messages.length, 3);
  } finally {
    global.fetch = origFetch;
  }
});
