import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../lib/permission-tier.js');

// ============================================================
// 权限档位封顶行为 —— 全组合锁定测试（审查 P0-1 修复 #6）
//
// 锁定 HESI_PERM_TIER_MAX（服务端封顶）× AUTH_MODE（企业强制 default）×
// 客户端 mode 三者组合的封顶/降级结果，防止测试耦合或回归导致
// 「UI 显示 open、后端实则 default」这类静默降级再次出现。
//
// 关键不变量：
//   ① 封顶只作用于客户端自请求 open 档；deny/default 客户端档永不被视为「被封顶」。
//   ② HESI_PERM_TIER_MAX 未设置时：local→open、enterprise→default（默认最宽松档）。
//   ③ HESI_PERM_TIER_MAX 显式设置时（open/default/deny）两种 AUTH_MODE 下都生效。
//   ④ HESI_PERM_TIER 强制锁档优先于一切，且不算「封顶」（forcedByEnv）。
// ============================================================

const TIERS = ['local', 'enterprise'];
const MAX_TIERS = ['open', 'default', 'deny'];
const CLIENT_MODES = ['open', 'default', 'deny'];

/** 应用一组 env，返回还原函数 */
function withEnv(envPatch) {
  const saved = {};
  for (const k of ['AUTH_MODE', 'HESI_PERM_TIER_MAX', 'HESI_PERM_TIER']) {
    saved[k] = k in process.env ? process.env[k] : undefined;
  }
  for (const [k, v] of Object.entries(envPatch)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

/**
 * 计算给定组合的期望结果（单一事实源，与 lib/permission-tier.js 语义逐行对齐）。
 * @returns {{tier:string, capped:boolean}}
 */
function expected(authMode, maxRaw, clientMode) {
  const maxTier = MAX_TIERS.includes(maxRaw)
    ? maxRaw
    : (authMode === 'enterprise' ? 'default' : 'open');
  if (clientMode === 'open' && maxTier !== 'open') {
    return { tier: maxTier, capped: true };
  }
  return { tier: clientMode, capped: false };
}

// ① 全组合：封顶/降级结果必须与期望逐一对齐
for (const authMode of TIERS) {
  for (const maxRaw of [undefined, ...MAX_TIERS]) {
    for (const clientMode of CLIENT_MODES) {
      test(`封顶组合 [${authMode} | HESI_PERM_TIER_MAX=${maxRaw ?? 'unset'} | client=${clientMode}]`, () => {
        const restore = withEnv({ AUTH_MODE: authMode, HESI_PERM_TIER_MAX: maxRaw });
        try {
          const cfg = P.resolveTier({ mode: clientMode });
          const exp = expected(authMode, maxRaw, clientMode);
          assert.equal(cfg.tier, exp.tier, `tier 不符（${authMode}/${maxRaw}/${clientMode}）`);
          assert.equal(cfg.tierCapped, exp.capped, `tierCapped 不符（${authMode}/${maxRaw}/${clientMode}）`);
          assert.equal(cfg.enforcedMaxTier, MAX_TIERS.includes(maxRaw) ? maxRaw : (authMode === 'enterprise' ? 'default' : 'open'));
        } finally {
          restore();
        }
      });
    }
  }
}

// ② HESI_PERM_TIER 强制锁档优先于封顶，且不算「被封顶」
for (const forced of ['default', 'deny', 'open']) {
  for (const authMode of TIERS) {
    test(`强制锁档 HESI_PERM_TIER=${forced} 优先（${authMode}），且 forcedByEnv/capped 正确`, () => {
      const restore = withEnv({ AUTH_MODE: authMode, HESI_PERM_TIER: forced, HESI_PERM_TIER_MAX: 'default' });
      try {
        const cfg = P.resolveTier({ mode: 'open' });
        assert.equal(cfg.tier, forced);
        assert.equal(cfg.forcedByEnv, true, '应标记为 env 强制');
        assert.equal(cfg.tierCapped, false, '强制锁档不算「封顶降级」');
      } finally {
        restore();
      }
    });
  }
}

// ③ 默认封顶（AUTH_MODE=enterprise 未设 MAX）：open 被压回 default 但 deny 不受影响
test('enterprise 默认封顶：open→default(capped)，deny 仍 deny(未封顶)', () => {
  const restore = withEnv({ AUTH_MODE: 'enterprise' });
  try {
    const open = P.resolveTier({ mode: 'open' });
    assert.equal(open.tier, 'default');
    assert.equal(open.tierCapped, true);
    const deny = P.resolveTier({ mode: 'deny' });
    assert.equal(deny.tier, 'deny');
    assert.equal(deny.tierCapped, false);
  } finally {
    restore();
  }
});

// ④ 显式放行：HESI_PERM_TIER_MAX=open 在 enterprise 下允许 open 真实生效
test('enterprise + HESI_PERM_TIER_MAX=open：客户端 open 真实生效（未封顶）', () => {
  const restore = withEnv({ AUTH_MODE: 'enterprise', HESI_PERM_TIER_MAX: 'open' });
  try {
    const cfg = P.resolveTier({ mode: 'open' });
    assert.equal(cfg.tier, 'open');
    assert.equal(cfg.tierCapped, false);
  } finally {
    restore();
  }
});
