import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TierTokenBucketMap } = require('../routes/ai-tools/rate-limit.js');
const P = require('../lib/permission-tier.js');

// P0-1 隔离：本文件断言各档容量/速率按 rateLimitPolicy 预设生效（含 open 档）；生产在
// enterprise 下会把客户端自请求的 open 封顶到 default（安全策略，不可改）。用
// HESI_PERM_TIER_MAX=open 显式放行以验证 open 档定义；运行后还原，避免污染后续测试。
const _origTierMax = process.env.HESI_PERM_TIER_MAX;
before(() => { process.env.HESI_PERM_TIER_MAX = 'open'; });
after(() => {
  if (_origTierMax === undefined) delete process.env.HESI_PERM_TIER_MAX;
  else process.env.HESI_PERM_TIER_MAX = _origTierMax;
});

// G7 —— 工具调用频率档位化
// 各档令牌桶容量/补充速率取 rateLimitPolicy（单一事实源），与默认档现网实际值一致。

test('各档容量/补充速率按 rateLimitPolicy 预设生效', () => {
  function paramsFor(tier) {
    const p = P.rateLimitPolicy(P.resolveTier({ mode: tier }));
    return { max: p.toolMaxTokens, refill: p.toolRefillRate, interval: p.toolRefillIntervalMs };
  }
  const lim = new TierTokenBucketMap({
    default: paramsFor('default'),
    deny: paramsFor('deny'),
    open: paramsFor('open'),
  });
  // default 档实际运行值（chat/tools.js 历史 TokenBucketMap(300,100,30s)），零行为变化
  let dOk = 0; while (lim.tryConsume('d', 1, 'default')) dOk++;
  assert.equal(dOk, 300);
  // open 档容量远大于 default（用户机器全权，长任务不被限流打断）
  let oOk = 0; while (lim.tryConsume('o', 1, 'open')) oOk++;
  assert.ok(oOk > dOk, `open 档容量(${oOk}) 应大于 default(${dOk})`);
});

test('同 key 在不同档位独立计数（多会话/多档位互不饿死）', () => {
  const lim = new TierTokenBucketMap({
    default: { max: 1, refill: 1, interval: 30_000 },
    open: { max: 100, refill: 100, interval: 30_000 },
  });
  assert.equal(lim.tryConsume('req-1', 1, 'default'), true);
  assert.equal(lim.tryConsume('req-1', 1, 'default'), false, 'default 桶容量 1 耗尽');
  // 同一 key 在 open 桶仍独立、不受影响
  assert.equal(lim.tryConsume('req-1', 1, 'open'), true);
});

test('缺少 tier 参数时回退 default 桶（向后兼容旧调用方）', () => {
  const lim = new TierTokenBucketMap({
    default: { max: 1, refill: 1, interval: 30_000 },
    open: { max: 100, refill: 100, interval: 30_000 },
  });
  assert.equal(lim.tryConsume('k', 1), true);
  assert.equal(lim.tryConsume('k', 1), false, '回退 default 桶容量 1 耗尽');
});

test('reset(key) 清空所有档位桶中该 key 的额度（每轮开始重置）', () => {
  const lim = new TierTokenBucketMap({
    default: { max: 1, refill: 1, interval: 30_000 },
    open: { max: 1, refill: 1, interval: 30_000 },
  });
  lim.tryConsume('k', 1, 'default');
  lim.tryConsume('k', 1, 'open');
  lim.reset('k');
  assert.equal(lim.tryConsume('k', 1, 'default'), true);
  assert.equal(lim.tryConsume('k', 1, 'open'), true);
});
