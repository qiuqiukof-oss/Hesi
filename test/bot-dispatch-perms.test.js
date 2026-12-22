/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase6 (P0-2/P1-5)：bot buildRequest 权限注入回归测试
//  - 恒注入受限 permissions（默认 default 档），不信任上游/用户配置
//  - 群消息（chatType=2）默认 disableTools（只读），HESI_BOT_GROUP_TOOLS=1 放宽
//  - HESI_BOT_PERM_MODE 可放宽（个人自用），非法值回退 default

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRequest } = require('../routes/bots/dispatch');

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  try { fn(); } finally {
    for (const k of Object.keys(vars)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

const inbound = { platform: 'qq', chatId: 'c1', userId: 'u1', text: 'hi', chatType: 1 };

test('Phase6: bot 请求恒注入受限 permissions（default）', () => {
  const req = buildRequest(inbound, {});
  assert.deepEqual(req.permissions, { mode: 'default' });
});

test('Phase6: HESI_BOT_PERM_MODE 可放宽，非法值回退 default', () => {
  withEnv({ HESI_BOT_PERM_MODE: 'open' }, () => {
    assert.deepEqual(buildRequest(inbound, {}).permissions, { mode: 'open' });
  });
  withEnv({ HESI_BOT_PERM_MODE: 'bogus-tier' }, () => {
    assert.deepEqual(buildRequest(inbound, {}).permissions, { mode: 'default' });
  });
  withEnv({ HESI_BOT_PERM_MODE: 'deny' }, () => {
    assert.deepEqual(buildRequest(inbound, {}).permissions, { mode: 'deny' });
  });
});

test('Phase6: 群消息（chatType=2）默认只读，单聊不受影响', () => {
  const group = { ...inbound, chatType: 2 };
  assert.equal(buildRequest(group, {}).disableTools, true, '群消息默认 disableTools');
  assert.equal(buildRequest(inbound, {}).disableTools, false, '单聊默认放行工具');
});

test('Phase6: HESI_BOT_GROUP_TOOLS=1 放宽群只读，opts.disableTools 仍生效', () => {
  const group = { ...inbound, chatType: 2 };
  withEnv({ HESI_BOT_GROUP_TOOLS: '1' }, () => {
    assert.equal(buildRequest(group, {}).disableTools, false, '放宽后群消息不强制只读');
  });
  assert.equal(buildRequest(inbound, { disableTools: true }).disableTools, true, '显式 disableTools 恒生效');
});
