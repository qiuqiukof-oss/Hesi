/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
const assert = require('assert');
const express = require('express');
const test = require('node:test');

const { requireRoleByMethod } = require('../lib/auth/session');
const { mountGuard } = require('../lib/auth/mount-guard');

// 在 require routes/clis 之前桩掉持久化层（in-memory），避免污染真实 cli-registry.json，
// 且让 PATCH/GET 可在内存注册表上断言。注意 routes/clis 在加载时即解构这些函数，
// 因此桩必须在 require 之前完成。
const cliDiscovery = require('../cli-discovery');
const BASE_REG = {
  clis: [
    { id: 'node', name: 'node', nonAdmin: true },
    { id: 'bash', name: 'bash', nonAdmin: false },
    { id: 'git', name: 'git' }, // undefined → 视为 false（fail-closed）
  ],
  folders: [{ id: 'f1', name: 'Folder', cliIds: ['node', 'bash', 'git'] }],
};
let memReg = JSON.parse(JSON.stringify(BASE_REG));
cliDiscovery.loadRegistry = () => JSON.parse(JSON.stringify(memReg));
cliDiscovery.saveRegistry = (r) => { memReg = JSON.parse(JSON.stringify(r)); };
cliDiscovery.withRegistry = (fn) => fn();
cliDiscovery.discoverCLIsAsync = async () => ({ registry: JSON.parse(JSON.stringify(memReg)), discovered: [] });

const { createRouter: createCLIRouter } = require('../routes/clis');
const { createRouter: createFoldersRouter } = require('../routes/folders');

// ── 纯函数单测 ──
test('filterRegistryByRole: admin 全可见，非 admin 仅 nonAdmin:true', () => {
  const reg = {
    clis: [
      { id: 'a', name: 'a', nonAdmin: true },
      { id: 'b', name: 'b', nonAdmin: false },
      { id: 'c', name: 'c' },
    ],
    folders: [{ id: 'f', name: 'F', cliIds: ['a', 'b', 'c'] }],
  };
  const admin = cliDiscovery.filterRegistryByRole(reg, 'admin');
  assert.strictEqual(admin.clis.length, 3, 'admin 应见全部 3 条');

  const user = cliDiscovery.filterRegistryByRole(reg, 'user');
  assert.strictEqual(user.clis.length, 1, '非 admin 仅见 nonAdmin:true 的 1 条');
  assert.strictEqual(user.clis[0].id, 'a');
  // folder 同步过滤到仅含可见 CLI，空 folder 丢弃
  assert.strictEqual(user.folders.length, 1);
  assert.deepStrictEqual(user.folders[0].cliIds, ['a']);
});

test('filterRegistryByRole: 无角色按 admin 处理（全可见，fail-open 仅限未鉴权兜底）', () => {
  const reg = { clis: [{ id: 'a', name: 'a' }], folders: [] };
  const r = cliDiscovery.filterRegistryByRole(reg, undefined);
  assert.strictEqual(r.clis.length, 1);
});

test('mergeNonAdmin: 用实时 registry 回填目标 registry 的 nonAdmin', () => {
  const target = { clis: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] };
  const live = { clis: [{ id: 'a', name: 'a', nonAdmin: true }, { id: 'b', name: 'b', nonAdmin: false }] };
  cliDiscovery.mergeNonAdmin(target, live);
  assert.strictEqual(target.clis[0].nonAdmin, true);
  assert.strictEqual(target.clis[1].nonAdmin, false);
});

// ── 路由集成（in-memory）──
// 注意：createRouter 里 router.get('/discover', discoverLimiter, ...) 直接把 discoverLimiter
// 当 express 中间件用（且第198行会调用 discoverLimiter.reset(...)），因此桩必须是「可直接调用的
// 中间件函数」并带 .reset，不能是「返回中间件的工厂函数」（否则 next() 永不调用 → 挂起超时）。
const passthroughLimiter = (req, res, next) => next();
passthroughLimiter.reset = () => {};

function makeCLIApp(role) {
  const app = express();
  app.use(express.json());
  app.use('/api', mountGuard(
    (req, res, next) => next(),
    (req, res, next) => { req.user = { id: 'u', username: 'qqq', role }; next(); },
    requireRoleByMethod('config:write', 'config:read'),
    createCLIRouter({ discoverLimiter: passthroughLimiter }),
  ));
  // folders 路由挂独立闸（files:read / workspaces:write），测试直接注入角色
  app.use('/api', mountGuard(
    (req, res, next) => next(),
    (req, res, next) => { req.user = { id: 'u', username: 'qqq', role }; next(); },
    (req, res, next) => next(),
    createFoldersRouter(),
  ));
  return app;
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => resolve(server));
    server.on('error', reject);
  });
}
async function withServer(app, fn) {
  const server = await listen(app);
  const port = server.address().port;
  try { return await fn('http://127.0.0.1:' + port); }
  finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}
async function jsonReq(url, opts = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 5000);
  try { return await fetch(url, { ...opts, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

test('GET /api/clis: 非 admin 仅见 nonAdmin:true（白名单模式）', async () => {
  await withServer(makeCLIApp('user'), async (base) => {
    const resp = await jsonReq(base + '/api/clis');
    assert.strictEqual(resp.status, 200);
    const data = await resp.json();
    assert.strictEqual(data.clis.length, 1, '员工应只见 1 条白名单 CLI');
    assert.strictEqual(data.clis[0].id, 'node');
    assert.deepStrictEqual(data.folders[0].cliIds, ['node']);
  });
});

test('GET /api/clis: admin 见全部', async () => {
  await withServer(makeCLIApp('admin'), async (base) => {
    const resp = await jsonReq(base + '/api/clis');
    const data = await resp.json();
    assert.strictEqual(data.clis.length, 3);
  });
});

test('GET /api/clis/health: 非 admin 仅见白名单内（防绝对路径/存在性枚举）', async () => {
  await withServer(makeCLIApp('user'), async (base) => {
    const resp = await jsonReq(base + '/api/clis/health');
    assert.strictEqual(resp.status, 200);
    const data = await resp.json();
    assert.strictEqual(data.results.length, 1, '员工 health 应仅白名单 CLI');
    assert.strictEqual(data.results[0].id, 'node');
  });
  await withServer(makeCLIApp('admin'), async (base) => {
    const resp = await jsonReq(base + '/api/clis/health');
    const data = await resp.json();
    assert.strictEqual(data.results.length, 3, 'admin health 全量');
  });
});

test('GET /api/folders: 非 admin 仅见白名单内 cliIds', async () => {
  await withServer(makeCLIApp('user'), async (base) => {
    const resp = await jsonReq(base + '/api/folders');
    assert.strictEqual(resp.status, 200);
    const folders = await resp.json();
    assert.strictEqual(folders.length, 1);
    assert.deepStrictEqual(folders[0].cliIds, ['node'], '员工 folder 仅含白名单 CLI id');
  });
});

test('GET /api/discover: 非 admin 仅见白名单内 + discovered 同步过滤', async () => {
  await withServer(makeCLIApp('user'), async (base) => {
    const resp = await jsonReq(base + '/api/discover');
    assert.strictEqual(resp.status, 200);
    const data = await resp.json();
    assert.strictEqual(data.clis.length, 1, '员工 discover 应仅 1 条');
    assert.strictEqual(data.clis[0].id, 'node');
  });
});

test('PATCH /api/clis/:id 改 nonAdmin: admin 成功、员工 403', async () => {
  // admin 收回 node 的白名单（memReg 被改为 false，模块级共享状态）
  await withServer(makeCLIApp('admin'), async (base) => {
    const p = await jsonReq(base + '/api/clis/node', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonAdmin: false }),
    });
    assert.strictEqual(p.status, 200, 'admin PATCH 应 200');
    const body = await p.json();
    assert.strictEqual(body.nonAdmin, false);
  });

  // 收回后用「user 实例」列表验证员工应看不到任何 CLI（不能用 admin 实例，否则见 3 条）
  await withServer(makeCLIApp('user'), async (base) => {
    const list = await jsonReq(base + '/api/clis');
    const data = await list.json();
    assert.strictEqual(data.clis.length, 0, '收回后员工应看不到任何 CLI');
  });

  // 员工尝试 PATCH 应被 config:write 闸挡下（403）
  await withServer(makeCLIApp('user'), async (base) => {
    const p = await jsonReq(base + '/api/clis/node', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonAdmin: true }),
    });
    assert.strictEqual(p.status, 403, '员工 PATCH 应 403（config:write 保护）');
  });
});

test('PATCH /api/clis/:id 校验 nonAdmin 必须为布尔', async () => {
  await withServer(makeCLIApp('admin'), async (base) => {
    const p = await jsonReq(base + '/api/clis/node', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonAdmin: 'yes' }),
    });
    assert.strictEqual(p.status, 400, 'nonAdmin 非布尔应 400');
  });
});

// ── HESI_NONADMIN_AGENTS 默认白名单（env 显式声明，新部署开箱即见）──
test('isDefaultNonAdmin: env 名单内命中，名单外不命中', () => {
  const saved = process.env.HESI_NONADMIN_AGENTS;
  try {
    process.env.HESI_NONADMIN_AGENTS = 'opencode,codex';
    for (const k of Object.keys(require.cache)) {
      if (k.includes('cli-discovery')) delete require.cache[k];
    }
    const fresh = require('../cli-discovery');
    assert.strictEqual(fresh.isDefaultNonAdmin('opencode'), true);
    assert.strictEqual(fresh.isDefaultNonAdmin('codex'), true);
    assert.strictEqual(fresh.isDefaultNonAdmin('claude'), false, '名单外不命中');
    assert.strictEqual(fresh.isDefaultNonAdmin('bash'), false);
  } finally {
    process.env.HESI_NONADMIN_AGENTS = saved;
    for (const k of Object.keys(require.cache)) {
      if (k.includes('cli-discovery')) delete require.cache[k];
    }
    require('../cli-discovery');
  }
});

test('applyDefaultNonAdmin: env 名单强制标记（只升不降、空名单 no-op）', () => {
  const saved = process.env.HESI_NONADMIN_AGENTS;
  try {
    process.env.HESI_NONADMIN_AGENTS = 'opencode,claude';
    for (const k of Object.keys(require.cache)) {
      if (k.includes('cli-discovery')) delete require.cache[k];
    }
    const fresh = require('../cli-discovery');
    const reg = {
      clis: [
        { id: 'opencode', name: 'opencode', nonAdmin: false },   // env 命中 → true
        { id: 'claude', name: 'claude' },                        // env 命中 → true（undefined）
        { id: 'codex', name: 'codex', nonAdmin: true },          // 名单外但已标 → 保留 true（只升不降）
        { id: 'bash', name: 'bash', nonAdmin: false },           // 名单外 → 不变
      ],
      folders: [],
    };
    fresh.applyDefaultNonAdmin(reg);
    assert.strictEqual(reg.clis[0].nonAdmin, true, 'env 名单内 false → true');
    assert.strictEqual(reg.clis[1].nonAdmin, true, 'env 名单内 undefined → true');
    assert.strictEqual(reg.clis[2].nonAdmin, true, '名单外已标 true 保留');
    assert.strictEqual(reg.clis[3].nonAdmin, false, '名单外 false 不变');
  } finally {
    process.env.HESI_NONADMIN_AGENTS = saved;
    for (const k of Object.keys(require.cache)) {
      if (k.includes('cli-discovery')) delete require.cache[k];
    }
    require('../cli-discovery');
  }
});
