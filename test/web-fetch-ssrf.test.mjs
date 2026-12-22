import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ToolRegistry } = require('../routes/ai-tools/registry.js');
const webFetch = require('../routes/ai-tools/builtin/web-fetch.js');
const P = require('../lib/permission-tier.js');

// P0-1 隔离：本文件断言「open 档放行回环地址」等行为；生产在 enterprise 下会把客户端
// 自请求的 open 封顶到 default（安全策略，不可改）。用 HESI_PERM_TIER_MAX=open 显式
// 放行以验证 open 档定义；运行后还原，避免污染后续测试。
const _origTierMax = process.env.HESI_PERM_TIER_MAX;
before(() => { process.env.HESI_PERM_TIER_MAX = 'open'; });
after(() => {
  if (_origTierMax === undefined) delete process.env.HESI_PERM_TIER_MAX;
  else process.env.HESI_PERM_TIER_MAX = _origTierMax;
});

function makeRegistry() {
  const reg = new ToolRegistry();
  webFetch.register(reg);
  return reg;
}

// 在 web-fetch 的 execute 路径上拦截全局 fetch，记录是否真正发起请求，
// 并返回可控的假响应（text/html）。
// 注意：global.fetch 是进程级共享全局，子测试并发运行会互相踩踏，故本组测试
// 统一在 concurrency:false 的父测试下串行执行（见底部 test 包裹）。
function installFetchStub(bodyHtml, onCall) {
  const orig = global.fetch;
  global.fetch = async (url, opts) => {
    if (onCall) onCall(url, opts);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      text: async () => bodyHtml,
      json: async () => ({}),
    };
  };
  return { restore: () => { global.fetch = orig; } };
}

test('web-fetch SSRF 护栏（G6）：档位化拦截内网/云元数据，open 放行回环', { concurrency: false }, async (t) => {
  await t.test('default 档拦截内网地址且不发起真实请求', async () => {
    const reg = makeRegistry();
    let calls = 0;
    const stub = installFetchStub('<p>secret</p>', () => calls++);
    try {
      const tier = P.resolveTier({ mode: 'default' });
      const res = await reg.execute('web_fetch', { url: 'http://127.0.0.1:4264/api/health' }, null, 'r1', null, tier);
      assert.match(res, /^Error:/, '内网地址应被拦截');
      assert.equal(calls, 0, '不应发起真实 fetch');
    } finally {
      stub.restore();
    }
  });

  await t.test('任何档位都拦截云元数据端点（硬核心不可卸）', async () => {
    const reg = makeRegistry();
    let calls = 0;
    const stub = installFetchStub('<p>x</p>', () => calls++);
    try {
      // 即便 open 档（blockInternal=false），169.254.169.254 仍属硬核心
      const tier = P.resolveTier({ mode: 'open' });
      const res = await reg.execute('web_fetch', { url: 'http://169.254.169.254/latest/meta-data/' }, null, 'r2', null, tier);
      assert.match(res, /^Error:/, '云元数据端点应被硬核心拦截');
      assert.equal(calls, 0, '不应发起真实 fetch');
    } finally {
      stub.restore();
    }
  });

  await t.test('open 档放行回环地址并发起请求（用户机器自测）', async () => {
    const reg = makeRegistry();
    let calls = 0;
    const stub = installFetchStub('<p>' + 'hello'.repeat(50) + '</p>', () => calls++);
    try {
      const tier = P.resolveTier({ mode: 'open' });
      const res = await reg.execute('web_fetch', { url: 'http://127.0.0.1:4264/api/health' }, null, 'r3', null, tier);
      assert.equal(calls, 1, '应发起真实 fetch');
      // 注：stub 返回 >200 字符，避免触发 web-fetch 的「内容过短自动 Playwright 渲染」回退路径
      assert.match(res, /hello/, '应返回抓取内容');
    } finally {
      stub.restore();
    }
  });

  await t.test('default 档放行外网地址并抓取内容', async () => {
    const reg = makeRegistry();
    let calls = 0;
    const stub = installFetchStub('<p>' + 'public'.repeat(50) + '</p>', () => calls++);
    try {
      const tier = P.resolveTier({ mode: 'default' });
      const res = await reg.execute('web_fetch', { url: 'https://example.com/page' }, null, 'r4', null, tier);
      assert.equal(calls, 1, '应发起真实 fetch');
      assert.match(res, /public/, '应返回抓取内容');
    } finally {
      stub.restore();
    }
  });
});
