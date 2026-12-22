/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// CLI 控制方案（方案 A + 白名单 + 启动即注入）回归测试：
//  - §3.3 非 admin 档位封顶（resolveTier 强制 default）
//  - 执行面白名单 HESI_EXEC_AGENTS_ALLOWLIST（仅 headless CLI Agent 可启动）
//  - 启动即注入 deny 配置（opencode 从 cwd 自动加载，保护 data/ 凭证 / 其它用户沙箱）
//  - 执行面 cwd 收敛单一事实源 resolveAgentCwd（admin→全局 / 非 admin→本人沙箱）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const P = require('../lib/permission-tier');
const { isAgentAllowed, getAgentAllowlist, buildAgentDenyConfig, serverDenyGlobs } = require('../lib/agent-sandbox');
const W = require('../lib/workspace');

// ── §3.3 档位封顶 ──
test('§3.3 非 admin 自请 deny 档被强制回落 default', () => {
  const cfg = P.resolveTier({ mode: 'deny' }, { role: 'user' });
  assert.strictEqual(cfg.tier, 'default');
  assert.strictEqual(cfg.tierCapped, true);
});

test('§3.3 非 admin 自请 open 档被强制回落 default', () => {
  const cfg = P.resolveTier({ mode: 'open' }, { role: 'user' });
  assert.strictEqual(cfg.tier, 'default');
  assert.strictEqual(cfg.tierCapped, true);
});

test('§3.3 admin 自请 open 档不受封顶影响', () => {
  const cfg = P.resolveTier({ mode: 'open' }, { role: 'admin' });
  assert.strictEqual(cfg.tier, 'open');
  assert.strictEqual(cfg.tierCapped, false);
});

test('§3.3 服务端强制档位（HESI_PERM_TIER）对非 admin 仍优先生效', () => {
  const prev = process.env.HESI_PERM_TIER;
  process.env.HESI_PERM_TIER = 'open';
  try {
    const cfg = P.resolveTier({ mode: 'deny' }, { role: 'user' });
    assert.strictEqual(cfg.tier, 'open');
  } finally {
    if (prev === undefined) delete process.env.HESI_PERM_TIER;
    else process.env.HESI_PERM_TIER = prev;
  }
});

test('§3.3 不传 role 时不触发封顶（保持历史默认行为）', () => {
  const cfg = P.resolveTier({ mode: 'open' });
  assert.strictEqual(cfg.tier, 'open');
});

// ── 执行面白名单 ──
test('白名单默认仅含 headless CLI Agent；裸 bash/cmd 不在内', () => {
  assert.strictEqual(isAgentAllowed('opencode'), true);
  assert.strictEqual(isAgentAllowed('claude'), true);
  assert.strictEqual(isAgentAllowed('codex'), true);
  assert.strictEqual(isAgentAllowed('aider'), true);
  assert.strictEqual(isAgentAllowed('bash'), false);
  assert.strictEqual(isAgentAllowed('cmd'), false);
  assert.strictEqual(isAgentAllowed('node'), false);
});

test('HESI_EXEC_AGENTS_ALLOWLIST 可覆盖默认白名单', () => {
  const prev = process.env.HESI_EXEC_AGENTS_ALLOWLIST;
  process.env.HESI_EXEC_AGENTS_ALLOWLIST = 'opencode,myagent';
  try {
    const list = getAgentAllowlist();
    assert.ok(list.includes('opencode'));
    assert.ok(list.includes('myagent'));
    assert.strictEqual(list.includes('claude'), false);
    assert.strictEqual(isAgentAllowed('myagent'), true);
    assert.strictEqual(isAgentAllowed('claude'), false);
  } finally {
    if (prev === undefined) delete process.env.HESI_EXEC_AGENTS_ALLOWLIST;
    else process.env.HESI_EXEC_AGENTS_ALLOWLIST = prev;
  }
});

// ── 启动即注入 deny 配置 ──
test('buildAgentDenyConfig 为 opencode 在本人沙箱写入 deny 配置（不堵本人目录）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-sb-'));
  try {
    const userId = 'u_test_' + Date.now().toString(36);
    const cfg = buildAgentDenyConfig({ id: 'opencode', name: 'opencode' }, userId, tmp);
    assert.ok(cfg, 'opencode 应生成 deny 配置');
    const file = path.join(tmp, 'opencode.json');
    assert.ok(fs.existsSync(file), '应写入 <cwd>/opencode.json（opencode 从 cwd 自动加载）');
    const json = JSON.parse(fs.readFileSync(file, 'utf-8'));
    // v1.18 模型：edit 用相对 cwd 路径匹配（cwd 内可写、出 cwd 禁写），read 全放行+凭证禁读
    const edit = json.permission && json.permission.edit;
    assert.ok(edit && typeof edit === 'object', 'permission.edit 应为模式映射对象');
    assert.ok(!('deny' in json.permission), '不得使用旧 permission.deny 数组（opencode 会解析失败回退全 allow）');
    assert.strictEqual(edit['**'], 'deny', '默认拒绝一切');
    assert.strictEqual(edit['*'], 'allow', '放行 cwd 直接文件');
    assert.strictEqual(edit['*/**'], 'allow', '放行 cwd 子目录');
    assert.strictEqual(edit['../**'], 'deny', 'cwd 外禁写（须在 allow 之后）');
    assert.strictEqual(edit['**/data/accounts.json'], 'deny', '凭证禁写');
    assert.strictEqual(json.permission.read['*'], 'allow', '其他位置可读');
    assert.strictEqual(json.permission.read['**/data/accounts.json'], 'deny', '凭证禁读');
    assert.strictEqual(json.permission.bash['*'], 'deny', 'bash 默认自动拒绝（不弹窗）');
    assert.strictEqual(json.permission.bash['ls *'], 'allow', '只读命令白名单放行');
    assert.strictEqual(json.permission.bash['cat ../*'], 'deny', '经 bash 读沙箱外自动拒绝');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildAgentDenyConfig：claude/codex 注入原生 deny 配置，aider/bash 无适配返回 null', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-sb-'));
  try {
    // claude：写 <cwd>/.claude/settings.json（Edit-only deny + defaultMode reject），返回非 null
    const claudeCfg = buildAgentDenyConfig({ id: 'claude' }, 'u1', tmp);
    assert.ok(claudeCfg, 'claude 应生成 deny 配置');
    assert.strictEqual(claudeCfg.nativeDenySupported, true, 'claude nativeDenySupported 应为 true');
    const claudeFile = path.join(tmp, '.claude', 'settings.json');
    assert.ok(fs.existsSync(claudeFile), '应写入 <cwd>/.claude/settings.json');
    const claudeJson = JSON.parse(fs.readFileSync(claudeFile, 'utf-8'));
    assert.ok(Array.isArray(claudeJson.permissions && claudeJson.permissions.deny), 'claude settings 应有 permissions.deny 数组');
    assert.strictEqual(claudeJson.permissions.defaultMode, 'reject', 'claude defaultMode 应为 reject');

    // codex：写 <cwd>/.codex/config.toml（TOML，:workspace profile + filesystem deny），返回非 null
    const codexCfg = buildAgentDenyConfig({ id: 'codex' }, 'u1', tmp);
    assert.ok(codexCfg, 'codex 应生成 deny 配置');
    const codexFile = path.join(tmp, '.codex', 'config.toml');
    assert.ok(fs.existsSync(codexFile), '应写入 <cwd>/.codex/config.toml');
    const codexToml = fs.readFileSync(codexFile, 'utf-8');
    assert.ok(codexToml.includes('default_permissions = "hesi"'), 'codex 应设 default_permissions');
    assert.ok(codexToml.includes('extends = ":workspace"'), 'codex 应 extends :workspace');

    // aider/bash：无原生 deny 适配，返回 null（依赖 cwd 沙箱 + L2 命令过滤兜底）
    assert.strictEqual(buildAgentDenyConfig({ id: 'aider' }, 'u1', tmp), null, 'aider 无原生 deny 适配应返回 null');
    assert.strictEqual(buildAgentDenyConfig({ id: 'bash' }, 'u1', tmp), null, 'bash 非白名单 agent 应返回 null');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('serverDenyGlobs 精确排除其它用户沙箱、不堵本人', () => {
  // 用临时目录模拟 user-workspaces 根：避免污染真实 data/，且绕过安全删除 shim 对真实 data/ 路径的拦截
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-ws-'));
  const other = 'u_other_' + Date.now().toString(36);
  const self = 'u_self_' + Date.now().toString(36);
  fs.mkdirSync(path.join(wsRoot, other), { recursive: true });
  fs.mkdirSync(path.join(wsRoot, self), { recursive: true });
  try {
    const globs = serverDenyGlobs({ userId: self, workspacesRoot: wsRoot });
    assert.ok(globs.some((g) => g.includes(other)), '应封其它用户沙箱');
    assert.strictEqual(globs.some((g) => g.includes(self)), false, '不应封本人沙箱');
  } finally {
    fs.rmSync(wsRoot, { recursive: true, force: true });
  }
});

// ── 执行面 cwd 收敛单一事实源 ──
test('resolveAgentCwd：admin/本机→全局工作区，非 admin→本人沙箱', () => {
  assert.strictEqual(W.resolveAgentCwd({ role: 'admin', userId: 'x' }), W.getWorkspace());
  assert.strictEqual(W.resolveAgentCwd({ role: 'guest', userId: 'local' }), W.getWorkspace());
  assert.strictEqual(W.resolveAgentCwd({ role: 'guest', userId: 'system' }), W.getWorkspace());
  const sandbox = W.resolveAgentCwd({ role: 'user', userId: 'u_cwd_1' });
  assert.strictEqual(sandbox, W.getUserWorkspace('u_cwd_1'));
  assert.notStrictEqual(sandbox, W.getWorkspace());
});

test('resolveAgentCwd fail-closed：非 admin 沙箱解析失败不回退全局（净化路径，宁可拒绝不越权）', () => {
  // ../evil 会触发 safeUserId 抛错；不应回退全局，而应返回净化后的沙箱路径（目录不存在→拒绝）
  const r = W.resolveAgentCwd({ role: 'user', userId: '../evil' });
  assert.notStrictEqual(r, W.getWorkspace(), '不得回退全局工作区（fail-closed）');
  assert.ok(r.includes('user-workspaces'), `应仍在 user-workspaces 下，实际=${r}`);
  assert.ok(!r.includes('..\\') && !r.includes('../'), '净化路径不得含穿越片段');
  // 净化后目录不存在 → 模拟 spawn 行为：statSync 应为 false（调用方将拒绝）
  assert.strictEqual(require('fs').existsSync(r), false, '净化路径目录不应存在（触发拒绝）');
});

test('resolveToolBaseDir fail-closed：非 admin 沙箱解析失败不回退全局', () => {
  const r = W.resolveToolBaseDir({ role: 'user', userId: '../evil' });
  assert.notStrictEqual(r, W.getWorkspace(), '不得回退全局工作区（fail-closed）');
  assert.ok(r.includes('user-workspaces'), `应仍在 user-workspaces 下，实际=${r}`);
});
