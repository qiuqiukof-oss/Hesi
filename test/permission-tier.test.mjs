import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../lib/permission-tier.js');
const U = require('../lib/url-guard.js');

// 本文件多数用例校验「各档自身语义」（含 open 档全开行为），默认在 local 模式下
// 客户端 open 可直达；企业模式会封顶为 default，故全局 enterprise 环境下这些用例会红。
// 与服务端 P0-1 修复一致：用 before/after 把本文件拨回 local，封顶行为由下方
// 「⑨ 服务端档位封顶」用例显式切 AUTH_MODE=enterprise 单独验证（不依赖全局 enterprise）。
const _origAuthMode = process.env.AUTH_MODE;
before(() => { process.env.AUTH_MODE = 'local'; });
after(() => {
  if (_origAuthMode === undefined) delete process.env.AUTH_MODE;
  else process.env.AUTH_MODE = _origAuthMode;
});

// ============================================================
// 权限三档 —— 行为锁定测试
//
// 最高优先级的两条不变量：
//   ① default 档 == 历史行为（升级零变化）
//   ② HARD_CORE 任何档位不可卸（open 档也拦云元数据）
// ============================================================

// ── ① 档位归一化：历史 mode 一律折叠到 default ──

test('历史 mode（ask/auto/strict）与非法值一律折叠到 default 档', () => {
  for (const m of ['ask', 'auto', 'strict', 'AUTO', '', undefined, null, 'bogus', 123]) {
    assert.equal(P.normalizeTier(m), 'default', `mode=${String(m)} 应折叠为 default`);
  }
});

test('新档位 ID 原样识别（大小写不敏感）', () => {
  assert.equal(P.normalizeTier('default'), 'default');
  assert.equal(P.normalizeTier('deny'), 'deny');
  assert.equal(P.normalizeTier('open'), 'open');
  assert.equal(P.normalizeTier('  OPEN '), 'open');
});

// ── ② default 档 = 历史行为基线（任何改动都必须先改这里）──

test('default 档限流参数等于现网实际值（chat/tools.js TokenBucketMap(300,100,30s)）', () => {
  const rl = P.rateLimitPolicy(P.resolveTier({ mode: 'auto' }));
  assert.equal(rl.toolMaxTokens, 300);
  assert.equal(rl.toolRefillRate, 100);
  assert.equal(rl.toolRefillIntervalMs, 30000);
  assert.equal(rl.httpLoopbackMultiplier, 10); // rate-limiter.js loopbackMultiplier
});

test('default 档上下文限额等于现网实际值（chat/utils.js）', () => {
  const ctx = P.contextPolicy(P.resolveTier({ mode: 'auto' }));
  assert.equal(ctx.maxHistoryTokens, 100000);  // trimHistory MAX_HISTORY_TOKENS
  assert.equal(ctx.historyTailKeep, 20);       // trimHistory msgs.slice(-20)
  assert.equal(ctx.keepRecentRounds, 6);       // capToolRounds 默认
  assert.equal(ctx.capMaxTokens, 60000);       // capToolRounds 默认
  assert.equal(ctx.maxToolResultChars, 6000);  // capToolRounds 默认
  assert.equal(ctx.tierLevel, 0);
});

test('default 档审批/网络策略保持保守', () => {
  const cfg = P.resolveTier({ mode: 'auto' });
  const ap = P.approvalPolicy(cfg);
  assert.equal(ap.skipNormal, false);
  assert.equal(ap.enforceSensitiveWrite, true);
  assert.deepEqual(ap.denyCommands, []);
  assert.equal(P.ssrfPolicy(cfg).blockInternal, true);
  assert.equal(P.scopePolicy(cfg).enforceScopePaths, true);
});

test('fullAuto 只表示允许外部副作用，不提升档位、不跳过审批', () => {
  const cfg = P.resolveTier({ mode: 'auto', fullAuto: true });
  assert.equal(cfg.tier, 'default');
  assert.equal(cfg.allowExternal, true);
  assert.equal(P.approvalPolicy(cfg).skipNormal, false);
  assert.equal(P.approvalPolicy(cfg).enforceSensitiveWrite, true);
});

test('请求级 fullAccess 只放宽常规审批，敏感写入护栏仍生效（与 plan-turn.js 现行一致）', () => {
  const cfg = P.resolveTier({ mode: 'auto' }, { fullAccess: true });
  const ap = P.approvalPolicy(cfg);
  assert.equal(ap.skipNormal, true);
  assert.equal(ap.enforceSensitiveWrite, true);
});

test('autoReview=false 映射为跳过可验证性闸门', () => {
  assert.equal(P.resolveTier({ autoReview: false }).skipVerifiabilityGate, true);
  assert.equal(P.resolveTier({ autoReview: true }).skipVerifiabilityGate, false);
  assert.equal(P.resolveTier({}).skipVerifiabilityGate, false);
});

// ── ③ deny 档：默认放行 + 用户禁区 ──

test('deny 档跳过常规审批但保留敏感写入护栏与禁区命令', () => {
  const cfg = P.resolveTier({ mode: 'deny', denyList: { commands: ['rm -rf /'] } });
  const ap = P.approvalPolicy(cfg);
  assert.equal(ap.skipNormal, true);
  assert.equal(ap.enforceSensitiveWrite, true);
  assert.deepEqual(ap.denyCommands, ['rm -rf /']);
  assert.equal(P.scopePolicy(cfg).enforceScopePaths, false, 'deny 档不再强制 scope_paths（跨盘可用）');
  assert.equal(P.scopePolicy(cfg).mode, 'denylist');
});

test('deny 档禁区主机进入 SSRF 策略；default/open 档不消费禁区', () => {
  const dl = { hosts: ['*.corp.internal'] };
  assert.deepEqual(P.ssrfPolicy(P.resolveTier({ mode: 'deny', denyList: dl })).denyHosts, ['*.corp.internal']);
  assert.deepEqual(P.ssrfPolicy(P.resolveTier({ mode: 'default', denyList: dl })).denyHosts, []);
  assert.deepEqual(P.ssrfPolicy(P.resolveTier({ mode: 'open', denyList: dl })).denyHosts, []);
});

// ── ④ open 档：全开但硬核心不可卸 ──

test('open 档放行回环、跳过审批与敏感写入护栏', () => {
  const cfg = P.resolveTier({ mode: 'open' });
  assert.equal(P.approvalPolicy(cfg).skipNormal, true);
  assert.equal(P.approvalPolicy(cfg).enforceSensitiveWrite, false);
  assert.equal(P.ssrfPolicy(cfg).blockInternal, false);
  assert.equal(P.scopePolicy(cfg).mode, 'open');
});

test('open 档上下文上限按模型窗口派生（window × 0.9）', () => {
  const cfg = P.resolveTier({ mode: 'open' });
  const ctx = P.contextPolicy(cfg, { effectiveContext: 1000000 });
  assert.equal(ctx.maxHistoryTokens, 900000);
  assert.equal(ctx.capMaxTokens, 900000);
  assert.equal(ctx.tierLevel, 2);
  // 未知窗口 → 回落保守常量，不得为 0/NaN
  const fallback = P.contextPolicy(cfg);
  assert.equal(fallback.maxHistoryTokens, 400000);
  assert.ok(!('windowRatio' in fallback), 'windowRatio 属内部字段，不应外泄给消费方');
});

test('档位越高，限额单调不降（不得出现放宽档位反而更严）', () => {
  const tiers = ['default', 'deny', 'open'].map((t) => P.resolveTier({ mode: t }));
  const rl = tiers.map((c) => P.rateLimitPolicy(c).toolMaxTokens);
  const ctx = tiers.map((c) => P.contextPolicy(c).maxHistoryTokens);
  assert.ok(rl[0] < rl[1] && rl[1] < rl[2], `限流额度应递增: ${rl}`);
  assert.ok(ctx[0] < ctx[1] && ctx[1] < ctx[2], `上下文额度应递增: ${ctx}`);
});

// ── ⑤ HARD_CORE 不可卸（R2 风险锁定）──

test('HARD_CORE 在三档中恒等且被冻结', () => {
  for (const t of ['default', 'deny', 'open']) {
    const cfg = P.resolveTier({ mode: t });
    assert.equal(cfg.hardCore.blockCloudMetadata, true);
    assert.equal(cfg.hardCore.authAlwaysOn, true);
    assert.equal(cfg.hardCore.auditAlwaysOn, true);
    assert.equal(cfg.hardCore.contentPolicyImmutable, true);
  }
  assert.ok(Object.isFrozen(P.HARD_CORE), 'HARD_CORE 必须冻结，防运行时篡改');
});

test('云元数据端点在 open 档（blockInternal=false）仍被拦截', () => {
  const openSsrf = P.ssrfPolicy(P.resolveTier({ mode: 'open' }));
  for (const url of [
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://100.100.100.200/latest/meta-data/',
    'http://metadata.tencentyun.com/meta-data/',
  ]) {
    const r = U.validateUrl(url, openSsrf);
    assert.equal(r.valid, false, `${url} 必须被拦截`);
    assert.equal(r.hardCore, true, `${url} 应标记为硬核心拦截`);
  }
});

test('用户禁区无法覆盖硬核心（把元数据端点写进 denyList 也不改变结论）', () => {
  const cfg = P.resolveTier({ mode: 'open', denyList: { hosts: ['example.com'] } });
  const r = U.validateUrl('http://169.254.169.254/', P.ssrfPolicy(cfg));
  assert.equal(r.hardCore, true);
});

// ── ⑥ URL 守卫：默认行为与原 browser/helpers.js 等价 ──

test('默认（blockInternal=true）拦截回环/内网，等价原 browser SSRF 行为', () => {
  for (const h of ['http://127.0.0.1:4264/api', 'http://localhost:3000', 'http://0.0.0.0/', 'http://[::1]/']) {
    assert.equal(U.validateUrl(h).valid, false, `${h} 应被拦截`);
  }
  assert.equal(U.validateUrl('https://example.com/a').valid, true);
  assert.equal(U.validateUrl('ftp://example.com').valid, false, '协议白名单仅 http/https');
  assert.equal(U.validateUrl(`https://example.com/${'a'.repeat(3000)}`).valid, false, 'URL 长度上限');
});

test('open 档放行本机回环（Hesi 自测常需访问 127.0.0.1）', () => {
  const openSsrf = P.ssrfPolicy(P.resolveTier({ mode: 'open' }));
  assert.equal(U.validateUrl('http://127.0.0.1:4264/api/health', openSsrf).valid, true);
  assert.equal(U.validateUrl('http://localhost:3000', openSsrf).valid, true);
});

test('禁区主机通配匹配（*.corp.internal 同时命中裸域与子域）', () => {
  const opts = { denyHosts: ['*.corp.internal'] };
  assert.equal(U.validateUrl('https://a.corp.internal/x', opts).valid, false);
  assert.equal(U.validateUrl('https://corp.internal/x', opts).valid, false);
  assert.equal(U.validateUrl('https://corp.internal.evil.com/x', opts).valid, true);
});

// ── ⑦ 禁区路径 / 命令匹配 ──

test('禁区路径 glob：未锚定模式自动匹配任意层级', () => {
  const deny = ['*/Desktop/**', 'C:/Windows', '**/node_modules/**', 'Documents'];
  const hit = (p) => !!P.matchDenyPath(p, deny);
  assert.ok(hit('C:/Users/Bob/Desktop/secret.txt'));
  assert.ok(hit('C:\\Windows\\System32\\cmd.exe'), '反斜杠路径需归一化后匹配');
  assert.ok(hit('C:\\\\Windows\\\\System32'), '重复斜杠不得绕过禁区');
  assert.ok(hit('C:/Windows'), '目录型模式匹配目录自身');
  assert.ok(hit('C:/Users/Bob/Documents/tax.xlsx'));
  assert.ok(hit('H:/Hesi/node_modules/x/y.js'));
  // 工作目录与跨盘测试副本不得被误伤
  assert.ok(!hit('H:/Hesi/lib/a.js'));
  assert.ok(!hit('F:/Hesi-0.8.3/server.js'));
  assert.ok(!hit('C:/Users/Bob/DesktopBackup/a.txt'), '前缀相似目录不应误命中');
});

test('禁区命令：子串与通配两种语义，空白归一化', () => {
  const deny = ['rm -rf /', 'format *'];
  assert.ok(P.matchDenyCommand('rm -rf /', deny));
  assert.ok(P.matchDenyCommand('sudo  rm   -rf /   --no-preserve-root', deny), '多空白应归一化后命中');
  assert.ok(P.matchDenyCommand('FORMAT C:', deny), '大小写不敏感');
  assert.equal(P.matchDenyCommand('git status', deny), null);
  assert.equal(P.matchDenyCommand('', deny), null);
  assert.equal(P.matchDenyCommand('rm -rf /', []), null);
});

// ── 执行作用域（execScopeDecision：exec_terminal / /tools/exec 消费）──

test('execScopeDecision: 默认档限制在 workspace 内', () => {
  const tier = P.resolveTier(null);
  const ws = 'C:/proj';
  const inWs = P.execScopeDecision(tier, { cwd: 'sub', workspace: ws });
  assert.equal(inWs.allowed, true, '工作区内子目录放行');
  const outWs = P.execScopeDecision(tier, { cwd: 'C:/other', workspace: ws });
  assert.equal(outWs.allowed, false, '工作区外目录被拦（路径越界）');
});

test('execScopeDecision: 开放档不限目录', () => {
  const tier = P.resolveTier({ mode: 'open' });
  const ws = 'C:/proj';
  const outWs = P.execScopeDecision(tier, { cwd: 'C:/other', workspace: ws });
  assert.equal(outWs.allowed, true, '开放档可指向任意目录（跨盘协作）');
  assert.equal(outWs.resolvedCwd, path.resolve('C:/other'));
});

test('execScopeDecision: 禁用区域档只拦禁区路径，其余放行', () => {
  const tier = P.resolveTier({ mode: 'deny', denyList: { paths: ['C:/Users/Bob/Desktop'] } });
  const ws = 'C:/proj';
  const hit = P.execScopeDecision(tier, { cwd: 'C:/Users/Bob/Desktop/x', workspace: ws });
  assert.equal(hit.allowed, false, '命中禁区目录被拦');
  const ok = P.execScopeDecision(tier, { cwd: 'C:/other', workspace: ws });
  assert.equal(ok.allowed, true, '非禁区的工作区外目录放行（跨盘协作）');
  const cmdHit = P.execScopeDecision(tier, { command: 'echo x > C:/Users/Bob/Desktop/secret.txt', workspace: ws });
  assert.equal(cmdHit.allowed, false, '命令写禁区路径被拦');
});

test('execScopeDecision: 无 tierCfg 退化为默认档（workspace 限制）', () => {
  const ws = 'C:/proj';
  const outWs = P.execScopeDecision(null, { cwd: 'C:/other', workspace: ws });
  assert.equal(outWs.allowed, false, '缺档位时沿用 workspace 限制（向后兼容）');
});

// ── ⑧ 盾牌描述（前端可见性）──

test('describeTier 输出三档各自的盾牌与禁区计数', () => {
  const d = P.describeTier(P.resolveTier({ mode: 'default' }));
  assert.equal(d.tier, 'default');
  assert.equal(d.tone, 'warn');
  const dn = P.describeTier(P.resolveTier({
    mode: 'deny',
    denyList: { paths: ['a', 'b'], hosts: ['c'], commands: [] },
  }));
  assert.equal(dn.tier, 'deny');
  assert.equal(dn.denyCount, 3);
  const o = P.describeTier(P.resolveTier({ mode: 'open' }));
  assert.equal(o.tone, 'danger');
  assert.ok(o.hardCore.length >= 4, '盾牌须始终列出不可卸硬核心');
});

test('resolveTier 对空输入安全（无 permissions 时返回 default 档）', () => {
  for (const input of [undefined, null, {}, 'not-an-object', 42]) {
    const cfg = P.resolveTier(input);
    assert.equal(cfg.tier, 'default');
    assert.deepEqual(cfg.denyList.paths, []);
  }
});

// ── ⑨ 服务端档位封顶（P0-1#1：客户端不得自提 open 档 RCE 升级）──

test('HESI_PERM_TIER_MAX 默认：enterprise 模式客户端 open 被降级为 default', () => {
  const prevMode = process.env.AUTH_MODE;
  process.env.AUTH_MODE = 'enterprise';
  try {
    const cfg = P.resolveTier({ mode: 'open' });
    assert.equal(cfg.tier, 'default', '企业模式客户端 open 必须被封顶');
    assert.equal(cfg.tierCapped, true);
    assert.equal(cfg.enforcedMaxTier, 'default');
  } finally {
    if (prevMode === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevMode;
  }
});

test('HESI_PERM_TIER_MAX 默认：本地/个人模式保留客户端 open 自由度', () => {
  const prevMode = process.env.AUTH_MODE;
  delete process.env.AUTH_MODE;
  try {
    const cfg = P.resolveTier({ mode: 'open' });
    assert.equal(cfg.tier, 'open', '非企业模式 maxTier=open，客户端 open 保留');
    assert.equal(cfg.tierCapped, false);
  } finally {
    if (prevMode !== undefined) process.env.AUTH_MODE = prevMode;
  }
});

test('HESI_PERM_TIER_MAX 显式设为 open 时，企业模式也允许客户端 open', () => {
  const prevMode = process.env.AUTH_MODE;
  const prevMax = process.env.HESI_PERM_TIER_MAX;
  process.env.AUTH_MODE = 'enterprise';
  process.env.HESI_PERM_TIER_MAX = 'open';
  try {
    const cfg = P.resolveTier({ mode: 'open' });
    assert.equal(cfg.tier, 'open');
    assert.equal(cfg.tierCapped, false);
  } finally {
    if (prevMode === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevMode;
    if (prevMax === undefined) delete process.env.HESI_PERM_TIER_MAX; else process.env.HESI_PERM_TIER_MAX = prevMax;
  }
});

test('deny 档不被封顶（仅 open 档跳过命令黑名单，是 RCE 升级路径）', () => {
  const prevMode = process.env.AUTH_MODE;
  process.env.AUTH_MODE = 'enterprise';
  try {
    const cfg = P.resolveTier({ mode: 'deny' });
    assert.equal(cfg.tier, 'deny', 'deny 仍走命令黑名单，不应被封顶');
    assert.equal(cfg.tierCapped, false);
  } finally {
    if (prevMode === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevMode;
  }
});

test('HESI_PERM_TIER 硬覆盖优先级高于封顶（管理员显式指定仍生效）', () => {
  const prevTier = process.env.HESI_PERM_TIER;
  const prevMode = process.env.AUTH_MODE;
  process.env.HESI_PERM_TIER = 'open';
  process.env.AUTH_MODE = 'enterprise';
  try {
    const cfg = P.resolveTier({ mode: 'default' });
    assert.equal(cfg.tier, 'open', 'HESI_PERM_TIER 硬覆盖优先');
    assert.equal(cfg.forcedByEnv, true);
    assert.equal(cfg.tierCapped, false);
  } finally {
    if (prevTier === undefined) delete process.env.HESI_PERM_TIER; else process.env.HESI_PERM_TIER = prevTier;
    if (prevMode === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevMode;
  }
});
