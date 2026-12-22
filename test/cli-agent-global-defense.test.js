/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase 1 全量补缺回归测试：CLI Agent 全局修改防御（L1 扩面 + L2 命令过滤 + L3 env + L7 审计）
// 对应 CLI_AGENT_GLOBAL_DEFENSE.md 的 Phase 1（纯代码层）。

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  buildAgentDenyConfig,
  serverDenyGlobs,
  isAgentAllowed,
} = require('../lib/agent-sandbox');
const { createPTYPolicy } = require('../ws/pty-policy');
const { filterSensitiveEnv } = require('../lib/env-filter');
const audit = require('../lib/audit');
const { checkCommand } = require('../mcp/security/policy');

function tmpSandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-deny-'));
}

// ───────────────────────── L1 扩面：deny 注入覆盖 opencode/claude/codex/aider ─────────────────────────
test('L1 opencode: writes opencode.json with v1.18 permission model', () => {
  const sb = tmpSandbox();
  const r = buildAgentDenyConfig({ id: 'opencode', name: 'opencode' }, 'u1', sb);
  assert.ok(r, 'should return config');
  assert.ok(r.configPath.endsWith('opencode.json'), 'configPath should be opencode.json');
  assert.strictEqual(r.nativeDenySupported, true);
  const cfg = JSON.parse(fs.readFileSync(r.configPath, 'utf-8'));
  // v1.18 模型：permission 按工具键(read/edit/bash/external_directory) → 模式 → allow/ask/deny。
  // 严禁旧 `permission.deny` 字符串数组（会让 opencode 配置解析失败回退默认全 allow）。
  assert.ok(!('deny' in (cfg.permission || {})), 'must NOT use legacy permission.deny');
  // 软约束纵深：instructions 注入「不暴露/不修改」提示（v1.18 要求数组）
  assert.ok(Array.isArray(cfg.instructions) && cfg.instructions.length >= 3, 'instructions must be a non-empty array');
  assert.ok(cfg.instructions.join('').includes('不得'), 'instructions should forbid exposure/modification');
  assert.ok(cfg.permission.edit, 'permission.edit must exist');
  // 白名单式：默认拒绝 + 显式放行 cwd（最后匹配生效，../** 在 allow 之后）
  assert.strictEqual(cfg.permission.edit['**'], 'deny', '默认拒绝一切');
  assert.strictEqual(cfg.permission.edit['*'], 'allow', '放行 cwd 直接文件');
  assert.strictEqual(cfg.permission.edit['*/**'], 'allow', '放行 cwd 子目录（递归）');
  assert.strictEqual(cfg.permission.edit['../**'], 'deny', 'cwd 外禁写（须在 allow 之后）');
  assert.strictEqual(cfg.permission.edit['**/data/accounts.json'], 'deny', '凭证禁写');
  assert.strictEqual(cfg.permission.read['*'], 'allow', '其他位置可读');
  assert.strictEqual(cfg.permission.read['**/data/accounts.json'], 'deny', '凭证禁读');
  // bash：自动拒绝（不弹窗）+ 只读白名单放行 + 越界路径读 deny
  assert.strictEqual(cfg.permission.bash['*'], 'deny', 'bash 默认自动拒绝');
  assert.strictEqual(cfg.permission.bash['ls *'], 'allow', '只读命令白名单放行');
  assert.strictEqual(cfg.permission.bash['cat ../*'], 'deny', '经 bash 读沙箱外文件自动拒绝');
  assert.strictEqual(cfg.permission.bash['cat /etc/*'], 'deny', '经 bash 读系统目录自动拒绝');
  // npm run/test 不放行（子进程逃逸面：npm 内部跑 package.json 脚本不经 opencode 权限）
  assert.notStrictEqual(cfg.permission.bash['npm run *'], 'allow', 'npm run 不得放行（子进程逃逸）');
  assert.notStrictEqual(cfg.permission.bash['npm test *'], 'allow', 'npm test 不得放行（子进程逃逸）');
  assert.strictEqual(cfg.permission.external_directory['*'], 'allow', 'external dir read-through allowed');
});

test('L1 claude: writes .claude/settings.json with Edit-only deny + defaultMode reject', () => {
  const sb = tmpSandbox();
  const r = buildAgentDenyConfig({ id: 'claude', name: 'claude' }, 'u1', sb);
  assert.ok(r, 'should return config');
  assert.ok(r.configPath.endsWith(path.join('.claude', 'settings.json')), 'configPath should be .claude/settings.json');
  assert.strictEqual(r.nativeDenySupported, true);
  const cfg = JSON.parse(fs.readFileSync(r.configPath, 'utf-8'));
  const deny = cfg.permissions && cfg.permissions.deny;
  assert.ok(Array.isArray(deny) && deny.length > 0, 'permissions.deny non-empty');
  // 只禁写：每条都应是 Edit(//...绝对路径...) 形式（Write 前缀会被 Claude Code 忽略+警告）
  for (const e of deny) {
    assert.ok(/^Edit\(\/\//.test(e), `claude deny must be Edit(//abs): ${e}`);
  }
  assert.ok(!deny.some((e) => /^Write\(/.test(e)), 'must NOT use Write() prefix (ignored by Claude Code)');
  assert.strictEqual(cfg.permissions.defaultMode, 'reject', 'defaultMode=reject: cwd 外操作自动拒绝');
  assert.ok(deny.some((e) => e.includes('accounts.json')), 'should deny accounts.json');
});

test('L1 claude: merges with existing .claude/settings.json without clobbering', () => {
  const sb = tmpSandbox();
  const dir = path.join(sb, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { deny: ['Edit(/already.json)'] }, other: 1 }), 'utf-8');
  const r = buildAgentDenyConfig({ id: 'claude', name: 'claude' }, 'u1', sb);
  const cfg = JSON.parse(fs.readFileSync(r.configPath, 'utf-8'));
  assert.strictEqual(cfg.other, 1, 'unrelated keys preserved');
  assert.ok(cfg.permissions.deny.includes('Edit(/already.json)'), 'pre-existing deny preserved');
});

test('L1 codex: writes .codex/config.toml with :workspace profile + filesystem deny', () => {
  const sb = tmpSandbox();
  const r = buildAgentDenyConfig({ id: 'codex', name: 'codex' }, 'u1', sb);
  assert.ok(r, 'should return config');
  // codex 配置是 TOML（.codex/config.toml 项目级）；codex.json 不是 codex 的配置文件
  assert.ok(r.configPath.endsWith(path.join('.codex', 'config.toml')), 'configPath should be .codex/config.toml');
  assert.strictEqual(r.nativeDenySupported, true);
  const toml = fs.readFileSync(r.configPath, 'utf-8');
  assert.ok(toml.includes('default_permissions = "hesi"'), 'should set default_permissions');
  assert.ok(toml.includes('extends = ":workspace"'), 'should extend :workspace (write locked to cwd)');
  assert.ok(toml.includes('= "deny"'), 'should contain filesystem deny rules');
  assert.ok(toml.includes('accounts.json'), 'should deny accounts.json');
});

test('L1 aider: no native deny config (relies on cwd sandbox + L2)', () => {
  const sb = tmpSandbox();
  const r = buildAgentDenyConfig({ id: 'aider', name: 'aider' }, 'u1', sb);
  assert.strictEqual(r, null, 'aider returns null (native deny unsupported)');
});

test('L1 serverDenyGlobs 扩面：data 直接子文件整体只读', () => {
  const globs = serverDenyGlobs({ userId: 'u1' });
  assert.ok(globs.includes('**/data/*.json'), 'should deny data/*.json');
  assert.ok(globs.includes('**/data/*.token'), 'should deny data/*.token');
  // 不应把本人沙箱堵死：user-workspaces/<uid> 不在拒绝列表
  assert.ok(!globs.includes('**/user-workspaces/u1/**'), 'own sandbox must stay writable');
});

test('L1 serverDenyGlobs 扩面：Hesi 安装根代码目录 + OS 系统目录整体只读', () => {
  const globs = serverDenyGlobs({ userId: 'u1' });
  // 安装根代码/运行目录
  for (const d of ['bin', 'lib', 'routes', 'ws', 'scripts', 'mcp', 'local-agent', 'kb-bridge', 'test', 'vendor']) {
    assert.ok(globs.includes(`**/${d}/**`), `should deny install-root **/${d}/**`);
  }
  assert.ok(globs.includes('**/Dockerfile'), 'should deny Dockerfile');
  assert.ok(globs.includes('**/start.bat'), 'should deny start.bat');
  // OS 系统目录（Unix + Windows 风格）
  for (const g of ['/etc/**', '/usr/**', '/opt/**', '/var/**', 'C:/Windows/**', 'C:/Program Files/**', 'C:/ProgramData/**']) {
    assert.ok(globs.includes(g), `should deny OS system glob ${g}`);
  }
  // data 精确保护不扩散：不应出现覆盖整棵 data 树的条目（会堵死本人沙箱）
  assert.ok(!globs.includes('**/data/**'), 'must NOT deny entire data tree (own sandbox lives under data/)');
});

// ───────────────────────── L2 命令级过滤：破坏性 / 服务控制 / 源码篡改 / 依赖投毒 ─────────────────────────
test('L2 checkAgentCommand blocks destructive/service-control commands', () => {
  const p = createPTYPolicy();
  const blocked = [
    'systemctl stop nginx',
    'service apache2 restart',
    'sc stop spooler',
    'net stop spooler',
    'crontab -r',
    'schtasks /create /tn x',
    'useradd evil',
    'passwd root',
    'git push origin main',
    'git reset --hard HEAD~3',
    'git checkout -- .',
    'git clean -fdx',
    'npm publish',
    'npm install -g malicious',
    'pip install --user pkg',
    'icacls C:\\ /grant Everyone:F',
    'takeown /f C:\\',
    'docker run -v /:/host alpine',
    'rm -rf /',
  ];
  for (const c of blocked) {
    const r = p.checkAgentCommand(c);
    assert.strictEqual(r.allowed, false, `should block: ${c} -> ${JSON.stringify(r)}`);
  }
});

test('L2 checkAgentCommand allows normal agent workflow commands', () => {
  const p = createPTYPolicy();
  const allowed = [
    'git status',
    'git log',
    'ls -la',
    'npm run build',
    'npm test',
    'cat ./README.md',
    'node index.js',
  ];
  for (const c of allowed) {
    const r = p.checkAgentCommand(c);
    assert.strictEqual(r.allowed, true, `should allow: ${c} -> ${JSON.stringify(r)}`);
  }
});

test('L2 extended blocklist also via checkCommand(destructiveOnly)', () => {
  assert.strictEqual(checkCommand('git push origin main', { profile: 'destructiveOnly' }).allowed, false);
  assert.strictEqual(checkCommand('systemctl reboot', { profile: 'destructiveOnly' }).allowed, false);
  assert.strictEqual(checkCommand('npm publish', { profile: 'destructiveOnly' }).allowed, false);
  assert.strictEqual(checkCommand('passwd root', { profile: 'destructiveOnly' }).allowed, false);
  assert.strictEqual(checkCommand('git status', { profile: 'destructiveOnly' }).allowed, true);
  assert.strictEqual(checkCommand('ls -la', { profile: 'destructiveOnly' }).allowed, true);
});

// ───────────────────────── checkAgent 白名单豁免：AI_EXEC allowlist 不含 headless agent ─────────────────────────
test('checkAgent: 白名单 agent 经 agentKey 自校验豁免 AI_EXEC 严格档，非白名单仍拦截', () => {
  const p = createPTYPolicy();
  // opencode 不在 AI_EXEC_ALLOWLIST → 无 agentKey 时被严格档拒绝；传白名单 agentKey 放行
  assert.strictEqual(p.checkAgent('opencode', []).allowed, false, 'opencode 默认被 AI_EXEC 严格档拦');
  assert.strictEqual(p.checkAgent('opencode', [], { agentKey: 'opencode' }).allowed, true, '白名单 agentKey 自校验放行');
  assert.strictEqual(p.checkAgent('claude', ['-p', 'hi'], { agentKey: 'claude' }).allowed, true);
  // 非白名单 agent：agentKey 不在白名单 → 仍走严格档（node -e 拦死）
  assert.strictEqual(p.checkAgent('node', ['-e', '1'], { agentKey: 'node' }).allowed, false, 'node 不在白名单，node -e 仍被拦');
  assert.strictEqual(p.checkAgent('bash', ['-c', 'id'], { agentKey: 'bash' }).allowed, false, 'bash 不在白名单，-c 仍被拦');
});

// ───────────────────────── L3 敏感 env 不注入 Agent 进程 ─────────────────────────
test('L3 filterSensitiveEnv strips Hesi credentials', () => {
  const env = {
    HESI_SESSION_SECRET: 'sec',
    HESI_BRIDGE_TOKEN: 'tok',
    MY_TOKEN: 'leak',
    OPENAI_API_KEY: 'sk-xxx',
    PATH: '/usr/bin',
    NODE_ENV: 'test',
  };
  const safe = filterSensitiveEnv(env);
  assert.strictEqual(safe.HESI_SESSION_SECRET, undefined, 'must strip HESI_SESSION_SECRET');
  assert.strictEqual(safe.HESI_BRIDGE_TOKEN, undefined, 'must strip HESI_BRIDGE_TOKEN');
  assert.strictEqual(safe.MY_TOKEN, undefined, 'must strip MY_TOKEN');
  assert.strictEqual(safe.OPENAI_API_KEY, undefined, 'must strip OPENAI_API_KEY');
  assert.strictEqual(safe.PATH, '/usr/bin', 'PATH preserved');
  assert.strictEqual(safe.NODE_ENV, 'test', 'NODE_ENV preserved');
});

// ───────────────────────── L7 审计 + 熔断事件 ─────────────────────────
test('L7 audit.agentModifyAttempt records agent_global_modify_attempt', () => {
  const rec = audit.agentModifyAttempt({
    user: 'u1', agentId: 'opencode', command: 'systemctl stop nginx',
    reason: 'matches destructive pattern', channel: 'agent:launch',
  });
  assert.ok(rec, 'returns a record');
  assert.strictEqual(rec.type, 'agent_global_modify_attempt');
  assert.strictEqual(rec.user, 'u1');
  assert.strictEqual(rec.command, 'systemctl stop nginx');
});

// ───────────────────────── 白名单基线不变 ─────────────────────────
test('whitelist baseline unchanged (opencode/claude/codex/aider allowed)', () => {
  for (const a of ['opencode', 'claude', 'codex', 'aider']) {
    assert.strictEqual(isAgentAllowed(a), true, `${a} should be allowed`);
  }
  assert.strictEqual(isAgentAllowed('bash'), false, 'bare bash must stay blocked');
});
