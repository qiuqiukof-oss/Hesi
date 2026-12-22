/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Phase 5：权限三档「可见性」接口测试
//   GET  /api/permissions/tiers    三档描述（面板渲染 + 对比表）
//   POST /api/permissions/preview  传 permissions → 生效画像
// 重点验证：档位单调性（open ⊇ deny ⊇ default）、输入清洗（限量/限长/类型）、
//           env 追加禁区可被区分出来、锁档字段可见。
// ============================================================
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createRouter, sanitizePermissions, projectPolicies } from '../routes/permissions.js';
import { resolveTier } from '../lib/permission-tier.js';

// P0-1 隔离：本文件断言「开放档(open)」策略本身的行为；生产在 enterprise 下会把
// 客户端自请求的 open 封顶到 default（安全策略，不可改）。用 HESI_PERM_TIER_MAX=open
// 显式放行，让单测能直接验证 open 档定义，而不被服务端的封顶逻辑干扰。运行后还原，
// 避免污染同进程后续测试。
const _origTierMax = process.env.HESI_PERM_TIER_MAX;
before(() => { process.env.HESI_PERM_TIER_MAX = 'open'; });
after(() => {
  if (_origTierMax === undefined) delete process.env.HESI_PERM_TIER_MAX;
  else process.env.HESI_PERM_TIER_MAX = _origTierMax;
});

function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createRouter());
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, () => resolve({ srv, port: srv.address().port }));
  });
}

async function withServer(fn) {
  const { srv, port } = await startServer();
  try {
    await fn(port);
  } finally {
    srv.close();
  }
}

const postPreview = async (port, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/permissions/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  return res.json();
};

// ── sanitizePermissions（纯函数，先单测再打网络）──────────────

test('sanitizePermissions：非对象输入回落安全默认', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    const p = sanitizePermissions(bad);
    assert.equal(p.mode, '');
    assert.equal(p.autoReview, true);
    assert.equal(p.fullAuto, false);
    assert.deepEqual(p.denyList, { paths: [], hosts: [], commands: [] });
  }
});

test('sanitizePermissions：空白/超长条目被剔除，非数组回落空列表', () => {
  const p = sanitizePermissions({
    denyList: {
      paths: ['  D:\\私密  ', '', '   ', 'x'.repeat(501), 'C:\\ok'],
      hosts: 'not-an-array',
      commands: [null, undefined, 'rm -rf'],
    },
  });
  assert.deepEqual(p.denyList.paths, ['D:\\私密', 'C:\\ok']);
  assert.deepEqual(p.denyList.hosts, []);
  assert.deepEqual(p.denyList.commands, ['rm -rf']);
});

test('sanitizePermissions：单栏规则数量封顶 500（防超大 payload）', () => {
  const many = Array.from({ length: 900 }, (_, i) => `p${i}`);
  const p = sanitizePermissions({ denyList: { paths: many } });
  assert.equal(p.denyList.paths.length, 500);
  assert.equal(p.denyList.paths[0], 'p0');
});

test('sanitizePermissions：autoReview 默认 true，仅显式 false 关闭；fullAuto 仅显式 true 开启', () => {
  assert.equal(sanitizePermissions({}).autoReview, true);
  assert.equal(sanitizePermissions({ autoReview: false }).autoReview, false);
  assert.equal(sanitizePermissions({ autoReview: 'no' }).autoReview, true);
  assert.equal(sanitizePermissions({ fullAuto: 'true' }).fullAuto, false);
  assert.equal(sanitizePermissions({ fullAuto: true }).fullAuto, true);
});

// ── projectPolicies（档位投影）────────────────────────────────

test('projectPolicies：三档在作用域/审批/网络上单调放宽', () => {
  const d = projectPolicies(resolveTier({ mode: 'default' }));
  const y = projectPolicies(resolveTier({ mode: 'deny' }));
  const o = projectPolicies(resolveTier({ mode: 'open' }));

  assert.equal(d.scope.mode, 'workspace');
  assert.equal(y.scope.mode, 'denylist');
  assert.equal(o.scope.mode, 'open');

  assert.equal(d.approval.skipNormal, false);
  assert.equal(y.approval.skipNormal, true);
  assert.equal(o.approval.skipNormal, true);

  // 敏感写：默认/禁区档仍强制审批，只有 open 档整体放开
  assert.equal(d.approval.enforceSensitiveWrite, true);
  assert.equal(y.approval.enforceSensitiveWrite, true);
  assert.equal(o.approval.enforceSensitiveWrite, false);

  assert.equal(d.network.blockInternal, true);
  assert.equal(y.network.blockInternal, true);
  assert.equal(o.network.blockInternal, false);
});

test('projectPolicies：频率与上下文额度随档位递增', () => {
  const d = projectPolicies(resolveTier({ mode: 'default' }));
  const y = projectPolicies(resolveTier({ mode: 'deny' }));
  const o = projectPolicies(resolveTier({ mode: 'open' }));
  assert.ok(d.rateLimit.toolMaxTokens < y.rateLimit.toolMaxTokens);
  assert.ok(y.rateLimit.toolMaxTokens < o.rateLimit.toolMaxTokens);
  assert.ok(d.context.maxHistoryTokens < y.context.maxHistoryTokens);
  assert.ok(y.context.maxHistoryTokens < o.context.maxHistoryTokens);
  assert.ok(d.context.keepRecentRounds < o.context.keepRecentRounds);
});

// ── GET /permissions/tiers ───────────────────────────────────

test('GET /api/permissions/tiers：返回三档 + 硬核心清单', async () => {
  await withServer(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/permissions/tiers`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.tiers.map((t) => t.id), ['default', 'deny', 'open']);
    for (const t of data.tiers) {
      assert.ok(t.icon && t.text && t.label, `${t.id} 缺盾牌描述`);
      assert.ok(t.policies && t.policies.scope && t.policies.context);
    }
    // 硬核心：任何档位都关不掉，接口必须明示（前端渲染给用户看）
    assert.ok(data.hardCore.includes('blockCloudMetadata'));
    assert.ok(data.hardCore.includes('authAlwaysOn'));
    assert.ok(data.hardCore.includes('auditAlwaysOn'));
    assert.equal(data.hardCoreLabels.length, 4);
    assert.equal(data.forcedTier, null); // 未设 HESI_PERM_TIER
  });
});

// ── POST /permissions/preview ────────────────────────────────

test('POST /api/permissions/preview：历史 mode(ask/auto/strict) 折叠到 default 档', async () => {
  await withServer(async (port) => {
    for (const legacy of ['ask', 'auto', 'strict', '', 'nonsense']) {
      const data = await postPreview(port, { permissions: { mode: legacy } });
      assert.equal(data.tier, 'default', `mode=${legacy} 应折叠为 default`);
      assert.equal(data.shield.icon, '🟡');
    }
  });
});

test('POST /api/permissions/preview：deny 档回显禁区并计数', async () => {
  await withServer(async (port) => {
    const data = await postPreview(port, {
      permissions: {
        mode: 'deny',
        denyList: { paths: ['D:\\私密\\**'], hosts: ['*.corp'], commands: ['rm -rf'] },
      },
    });
    assert.equal(data.tier, 'deny');
    assert.equal(data.shield.icon, '🟢');
    assert.ok(data.denyList.paths.includes('D:\\私密\\**'));
    assert.ok(data.denyList.hosts.includes('*.corp'));
    assert.ok(data.denyList.commands.includes('rm -rf'));
    assert.ok(data.shield.denyCount >= 3);
    // 用户自己提交的规则不应被算作 env 追加
    assert.equal(data.envAppended.paths.includes('D:\\私密\\**'), false);
  });
});

test('POST /api/permissions/preview：open 档放开内网与敏感写，但不改硬核心', async () => {
  await withServer(async (port) => {
    const data = await postPreview(port, { permissions: { mode: 'open' } });
    assert.equal(data.tier, 'open');
    assert.equal(data.shield.icon, '🔴');
    assert.equal(data.policies.network.blockInternal, false);
    assert.equal(data.policies.approval.enforceSensitiveWrite, false);
    assert.ok(data.shield.hardCore.length === 4, '硬核心清单必须随盾牌一起下发');
  });
});

test('POST /api/permissions/preview：请求级 fullAccess 只跳常规审批，不关敏感写闸门', async () => {
  await withServer(async (port) => {
    const data = await postPreview(port, { permissions: { mode: 'default' }, fullAccess: true });
    assert.equal(data.fullAccess, true);
    assert.equal(data.policies.approval.skipNormal, true);
    // 与 plan-turn.js 现行行为逐字节一致：fullAccess 不得关闭敏感写强制审批
    assert.equal(data.policies.approval.enforceSensitiveWrite, true);
  });
});

test('POST /api/permissions/preview：空 body 不崩，回落 default', async () => {
  await withServer(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/permissions/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.tier, 'default');
  });
});
