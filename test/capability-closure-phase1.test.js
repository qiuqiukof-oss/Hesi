/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 能力补全 Phase 1 回归测试：RBAC(guest/offboarding) + 读审计 + 人设持久化 + 连接器开箱即用。
// 通过 HESI_DATA_DIR / QCLI_AUDIT_LOG 重定向到临时目录，不污染真实 data/。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-closure-p1-'));
process.env.HESI_DATA_DIR = TMP;
process.env.QCLI_AUDIT_LOG = path.join(TMP, 'audit.jsonl');
// 读审计仅在 enterprise 模式生效（见 lib/audit.js read()）；本文件验证企业模式下的记录行为。
process.env.AUTH_MODE = 'enterprise';

// 清掉可能已被其它测试加载的 config 缓存，确保本文件的 env 生效
for (const k of Object.keys(require.cache)) {
  if (k.includes(`${path.sep}lib${path.sep}config`)) delete require.cache[k];
}

const rbac = require('../lib/auth/rbac');
const audit = require('../lib/audit');
const accounts = require('../lib/auth/accounts');
const profile = require('../lib/assistant-profile');
const hub = require('../mcp/hub');
const config = require('../lib/config');

const STORE_PATH = path.join(config.DATA_DIR, 'mcp-clients.json');

const flushAudit = () => new Promise((r) => setTimeout(r, 40));

// ── RBAC: guest 角色 + 权限模型 ───────────────────────────────────────────
test('rbac: 四角色含 guest，且 guest 仅有最小只读集', () => {
  assert.deepStrictEqual(rbac.ROLES, ['admin', 'leader', 'user', 'viewer', 'guest']);
  assert.deepStrictEqual(rbac.ROLE_PERMISSIONS.guest, ['workspaces:read', 'license:read', 'config:read']);
});

test('rbac: guest 无写/无会话控制/无审计导出能力', () => {
  assert.strictEqual(rbac.can('guest', 'admin:all'), false);
  assert.strictEqual(rbac.can('guest', 'sessions:control'), false);
  assert.strictEqual(rbac.can('guest', 'audit:export'), false);
  assert.strictEqual(rbac.can('guest', 'workspaces:write'), false);
});

test('rbac: admin 隐式拥有全部；非法角色归一为 viewer', () => {
  assert.strictEqual(rbac.can('admin', 'workspaces:write'), true);
  assert.strictEqual(rbac.can('admin', 'audit:export'), true);
  assert.strictEqual(rbac.normalizeRole('garbage'), 'viewer');
  assert.strictEqual(rbac.can('garbage', 'workspaces:read'), false, '非法角色 deny-by-default');
});

// ── 审计: "谁看了什么" 读审计 ──────────────────────────────────────────────
test('audit: read() 记录 resource_read 事件到审计日志', async () => {
  audit.read('alice', 'tables', 't-123');
  await flushAudit();
  const raw = fs.readFileSync(process.env.QCLI_AUDIT_LOG, 'utf-8').trim();
  const lines = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const rec = lines.find((l) => l.type === 'resource_read' && l.user === 'alice');
  assert.ok(rec, '应存在 alice 读 tables 的审计记录');
  assert.strictEqual(rec.resource, 'tables');
  assert.strictEqual(rec.id, 't-123');
});

// ── 账户: 离职回收（disable 后无法登录，enable 后恢复）────────────────────
test('accounts: setActive(false) 后 authenticate 返回 null；恢复后可登录', async () => {
  accounts.ensureBootstrap();
  const u = await accounts.createUser({ username: 'bob', password: 'secret123', role: 'user' });
  assert.ok(u && u.id, '应创建 bob');
  assert.ok(accounts.authenticate('bob', 'secret123'), '启用时可登录');

  accounts.setActive(u.id, false);
  assert.strictEqual(accounts.authenticate('bob', 'secret123'), null, '离职回收后应无法登录');

  accounts.setActive(u.id, true);
  assert.ok(accounts.authenticate('bob', 'secret123'), '恢复后应可登录');
});

test('accounts: updateRole 接受 guest 角色', async () => {
  accounts.ensureBootstrap();
  const u = await accounts.createUser({ username: 'carol', password: 'secret123', role: 'user' });
  const updated = accounts.updateRole(u.id, 'guest');
  assert.strictEqual(updated.role, 'guest');
});

// ── 人设持久化: 设定一次、全域生效 ────────────────────────────────────────
test('assistant-profile: set/get 落盘；sanitize 丢弃非法字段', () => {
  assert.strictEqual(profile.get(), null, '空档应返回 null');
  const saved = profile.set({ persona: 'rigorous', role: 'default', customInstructions: '用中文回复', language: 'zh', evil: 'x' });
  assert.strictEqual(saved.persona, 'rigorous');
  assert.strictEqual(saved.role, 'default');
  assert.strictEqual(saved.evil, undefined, '非法字段应被丢弃');

  const reread = profile.get();
  assert.strictEqual(reread.persona, 'rigorous', '应可从磁盘读回');
  assert.strictEqual(reread.customInstructions, '用中文回复');
});

test('assistant-profile: sanitize 拒绝非法 persona / language', () => {
  const clean = profile.sanitize({ persona: 'bogus-style', language: 'klingon', customInstructions: 'hi' });
  assert.strictEqual(clean.persona, undefined, '非法 persona 不写入');
  assert.strictEqual(clean.language, undefined, '非法 language 不写入');
  assert.strictEqual(clean.customInstructions, 'hi');
});

// ── 连接器: 开箱即用（免授权连接器可一键导入）─────────────────────────────
test('hub: _requiresEnv 正确识别依赖 env 的连接器', () => {
  assert.strictEqual(hub._requiresEnv('{"mcpServers":{"x":{"command":"npx","env":{"TOKEN":"${API_KEY}"}}}}', { env: { TOKEN: '${API_KEY}' } }), true);
  assert.strictEqual(hub._requiresEnv('{"mcpServers":{"x":{"command":"npx"}}}', {}), false);
  assert.strictEqual(hub._requiresEnv('plain text no placeholder', {}), false);
});

test('hub: availableFromCache 扫描到仓库内置连接器（仅在存在 vendor/connectors 时）', (t) => {
  const vendorDir = path.join(__dirname, '..', 'vendor', 'connectors');
  if (!fs.existsSync(vendorDir)) {
    t.skip('开源仓库不包含 vendor/connectors（第三方连接器需自行导入）');
    return;
  }
  const avail = hub.availableFromCache();
  assert.ok(Array.isArray(avail) && avail.length > 0, '应能扫描到内置连接器');
});

test('hub: onboardFree 把免授权连接器导入临时 store（不污染真实数据），且幂等', () => {
  const imported = hub.onboardFree({ enabled: false });
  assert.ok(Array.isArray(imported), '应返回导入 id 数组');
  assert.ok(fs.existsSync(STORE_PATH), '临时 store 应被创建');
  const after = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')).clients.length;
  if (imported.length > 0) assert.strictEqual(after, imported.length, 'store 条目数应与导入数一致');

  // 幂等：再次 onboard 不重复导入
  const imported2 = hub.onboardFree({ enabled: false });
  const after2 = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')).clients.length;
  assert.strictEqual(after2, after, '再次 onboard 不应重复导入');
  assert.ok(imported2.every((id) => imported.includes(id)), '幂等集合应不变');
});
