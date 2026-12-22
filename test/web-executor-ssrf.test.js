/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次B-3（审查v4 #3）：web-executor SSRF 防护回归——
// 内网/回环/云元数据 endpoint 一律拒绝（不发起 fetch），https 合法 URL 放行路径正常。
const test = require('node:test');
const assert = require('assert');
const { runWebEndpoint } = require('../ws/web-executor');

test('web-executor: 云元数据/内网/回环 endpoint 被 URL 防护拒绝（不发请求）', async () => {
  let fetchCalls = 0;
  const origFetch = global.fetch;
  global.fetch = async () => { fetchCalls++; throw new Error('should not fetch'); };

  const blocked = [
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:4264/api/accounts',
    'http://localhost:4264/api/clis',
    'http://metadata.tencentyun.com/',
    'http://100.100.100.200/',
  ];
  try {
    for (const endpoint of blocked) {
      const r = await runWebEndpoint({ executor: { endpoint }, task: 't' }, 'prompt');
      assert.strictEqual(r.exitCode, -1, `${endpoint} 应被拒绝`);
      assert.ok(/URL 防护拒绝/.test(r.output), `${endpoint} 输出应含拒绝原因: ${r.output}`);
    }
  } finally {
    global.fetch = origFetch;
  }
  assert.strictEqual(fetchCalls, 0, '被拒 endpoint 不得触发真实 fetch');
});

test('web-executor: 合法 https endpoint 放行（mock fetch 200）', async () => {
  const origFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, text: async () => '{"content":"ok"}' });
  try {
    const r = await runWebEndpoint({ executor: { endpoint: 'https://example.com/api' }, task: 't' }, 'prompt');
    assert.strictEqual(r.exitCode, 0, '合法 https 应放行');
    assert.strictEqual(r.output, 'ok');
  } finally {
    global.fetch = origFetch;
  }
});
