// @ts-check
// 里程碑 Layer1：BYOK per-user 模型覆盖（lib/user-settings llm 键 + /settings/llm 路由）
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-llm-settings-'));
process.env.HESI_DATA_DIR = tmpRoot;
for (const k of Object.keys(require.cache)) {
  if (k.includes('lib' + path.sep)) delete require.cache[k];
}
const userSettings = require('../lib/user-settings');

const UID_A = 'user-a-0001';
const UID_B = 'user-b-0002';

test('Layer1: setLLM/getLLM 存取、apiKey 保留语义、按账号隔离', () => {
  // 设置个人 provider（openai 为注册表已知 id）
  const saved = userSettings.setLLM(UID_A, { provider: 'openai', apiKey: 'sk-aaa', model: 'gpt-4o-mini' });
  assert.strictEqual(saved.provider, 'openai');
  assert.strictEqual(saved.hasKey, true);
  assert.strictEqual(saved.model, 'gpt-4o-mini');

  const got = userSettings.getLLM(UID_A);
  assert.strictEqual(got.provider, 'openai');
  assert.strictEqual(got.apiKey, 'sk-aaa', '服务端明文保存（与 llm-providers.json 同级别）');
  assert.strictEqual(got.model, 'gpt-4o-mini');

  // B 账号无配置
  assert.strictEqual(userSettings.getLLM(UID_B), null, 'B 读不到 A 的个人配置');

  // apiKey 留空 → 保留原值；provider 缺省 → 沿用原值
  const keep = userSettings.setLLM(UID_A, { model: 'gpt-4o' });
  assert.strictEqual(keep.provider, 'openai', '缺省 provider 沿用原值');
  assert.strictEqual(keep.hasKey, true, 'apiKey 留空应保留');
  assert.strictEqual(keep.model, 'gpt-4o');
});

test('Layer1: 非法 provider 拒绝；自定义 http(s) 地址接受；reset 清空', () => {
  assert.strictEqual(userSettings.setLLM(UID_A, { provider: 'not-a-provider', apiKey: 'x' }), null, '未知 provider 应拒');

  // 自定义 baseUrl（Layer2 预留：个人 baseUrl 指向本机/第三方）
  const custom = userSettings.setLLM(UID_A, { provider: 'http://127.0.0.1:11434/v1', apiKey: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' });
  assert.ok(custom, 'http(s) provider 应接受');
  assert.strictEqual(custom.provider, 'http://127.0.0.1:11434/v1');

  userSettings.clearLLM(UID_A);
  assert.strictEqual(userSettings.getLLM(UID_A), null, 'clear 后回到无个人配置');
});

test('Layer1: /settings/llm 路由——GET 不回显 key、PUT 保存、reset 清除', async () => {
  const express = require('express');
  const http = require('http');
  const { createUserSettingsRouter } = require('../routes/user-settings');

  const app = express();
  app.use(express.json());
  // 假登录中间件（与 memory-routes 测试范式一致：注入 req.user）
  app.use((req, res, next) => { req.user = { id: UID_A, username: 'user-a', role: 'user' }; next(); });
  app.use('/api', createUserSettingsRouter());
  const server = await new Promise((resolve) => {
    const s = http.createServer(app);
    s.listen(0, () => resolve(s));
  });

  const req = (method, p, body) => new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': data ? Buffer.byteLength(data) : 0 } }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); } catch { resolve({ status: res.statusCode, json: {} }); } });
    });
    if (data) r.write(data);
    r.end();
  });

  try {
    // 初始为空
    const init = await req('GET', '/api/settings/llm');
    assert.strictEqual(init.status, 200);
    assert.strictEqual(init.json.hasKey, false);
    assert.ok(Array.isArray(init.json.providers) && init.json.providers.length > 0, 'GET 附注册表 provider 列表（成员个人模型下拉用，不落 config:write 闸）');
    assert.ok(init.json.providers.every((p) => p.id && p.name), 'provider 条目含 id+name');

    // PUT 保存（带 key）
    const put = await req('PUT', '/api/settings/llm', { llm: { provider: 'deepseek', apiKey: 'sk-ds', model: 'deepseek-chat' } });
    assert.strictEqual(put.status, 200);
    assert.strictEqual(put.json.llm.hasKey, true);

    // GET 不回显 key 明文
    const got = await req('GET', '/api/settings/llm');
    assert.strictEqual(got.status, 200);
    assert.strictEqual(got.json.provider, 'deepseek');
    assert.strictEqual(got.json.hasKey, true);
    assert.ok(!('apiKey' in got.json), 'GET 绝不返回 apiKey 明文');

    // 非法 provider → 400
    const bad = await req('PUT', '/api/settings/llm', { llm: { provider: 'bogus', apiKey: 'x' } });
    assert.strictEqual(bad.status, 400);

    // reset → 清除
    const reset = await req('PUT', '/api/settings/llm', { llm: { reset: true } });
    assert.strictEqual(reset.json.cleared, true);
    const after = await req('GET', '/api/settings/llm');
    assert.strictEqual(after.json.hasKey, false);
  } finally {
    server.close();
  }
});
