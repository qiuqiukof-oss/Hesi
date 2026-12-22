/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Mesh×AI 桥接：工作区消息持久化 + 同线程让 AI 接话（人-AI 讨论 / 存档一处）。
// 通过 HESI_DATA_DIR 隔离真实数据；以 require.cache 桩替换 session 与 provider 依赖。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-mesh-ai-'));
process.env.HESI_DATA_DIR = TMP;
for (const k of Object.keys(require.cache)) {
  if (k.includes(`${path.sep}lib${path.sep}config`)) delete require.cache[k];
}

const teams = require('../lib/teams');

// 桩：session.requireAuth 直接塞一个测试用户；providerClient.chat 返回确定性回复
const sessionPath = require.resolve('../lib/auth/session');
require.cache[sessionPath] = {
  id: sessionPath, filename: sessionPath, loaded: true,
  exports: { requireAuth: (req, res, next) => { req.user = { id: 'u1', username: 'tester' }; next(); } },
};
const providerPath = require.resolve('../lib/llm-provider/provider-client');
require.cache[providerPath] = {
  id: providerPath, filename: providerPath, loaded: true,
  exports: {
    chat: async ({ messages }) => ({
      ok: true,
      text: `AI 回复：${messages[messages.length - 1].content}`,
      providerId: 'mock',
    }),
  },
};

const { createRouter } = require('../routes/teams');
const router = createRouter();

function startServer() {
  const app = express();
  app.use(express.json());
  app.use(router);
  return new Promise((resolve) => {
    const srv = app.listen(0, () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}
const jpost = (base, p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async (r) => ({ status: r.status, json: await r.json() }));
const jget = (base, p) => fetch(base + p).then(async (r) => ({ status: r.status, json: await r.json() }));

test('teams: addMessage/listMessages 落盘并可在同线程读取', () => {
  const ws = teams.createWorkspace({ name: 'mesh-ai-test', ownerId: 'u1' });
  const m1 = teams.addMessage(ws.id, { role: 'user', content: '你好', userId: 'u1', name: 'tester' });
  const m2 = teams.addMessage(ws.id, { role: 'assistant', content: '你好呀', userId: null, name: 'AI' });
  assert.ok(m1 && m2, '两条消息应写入');
  const msgs = teams.listMessages(ws.id);
  assert.strictEqual(msgs.length, 2);
  assert.strictEqual(msgs[0].content, '你好');
  assert.strictEqual(msgs[1].role, 'assistant');
});

test('teams: 消息超过上限被裁剪到最近 MAX_MESSAGES 条', () => {
  const ws = teams.createWorkspace({ name: 'mesh-cap', ownerId: 'u1' });
  for (let i = 0; i < teams.MAX_MESSAGES + 10; i++) teams.addMessage(ws.id, { role: 'user', content: `m${i}` });
  const msgs = teams.listMessages(ws.id, teams.MAX_MESSAGES + 10);
  assert.strictEqual(msgs.length, teams.MAX_MESSAGES, '应裁剪到上限');
  assert.strictEqual(msgs[msgs.length - 1].content, `m${teams.MAX_MESSAGES + 9}`, '保留最近一条');
});

test('mesh×AI: POST /:id/agent 在同线程让 AI 接话并持久化', async () => {
  const { srv, base } = await startServer();
  try {
    const ws = teams.createWorkspace({ name: 'mesh-bridge', ownerId: 'u1' });
    // 人先发言
    const post = await jpost(base, `/${ws.id}/messages`, { content: '帮我总结一下' });
    assert.strictEqual(post.status, 200, '人发言应成功');
    // AI 接话
    const agent = await jpost(base, `/${ws.id}/agent`, {});
    assert.strictEqual(agent.status, 200, 'AI 接话应成功');
    assert.match(agent.json.text, /AI 回复：帮我总结一下/, '应基于上文回答');
    // 线程里现在有 人 + AI 两条消息
    const got = await jget(base, `/${ws.id}/messages`);
    assert.strictEqual(got.json.messages.length, 2);
    assert.strictEqual(got.json.messages[1].role, 'assistant');
    assert.strictEqual(got.json.messages[1].name, 'AI');
  } finally {
    srv.close();
  }
});

test('mesh×AI: 无可回答内容时返回 400', async () => {
  const { srv, base } = await startServer();
  try {
    const ws = teams.createWorkspace({ name: 'mesh-empty', ownerId: 'u1' });
    const agent = await jpost(base, `/${ws.id}/agent`, {});
    assert.strictEqual(agent.status, 400, '空线程应 400');
  } finally {
    srv.close();
  }
});
