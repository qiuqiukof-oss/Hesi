/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Agent 并发配额（wave2 C1）专属测试。
//
// 背景：同步委派路径（builtin/agent.js）与异步 AgentPoolManager 原本各维护一套
// 并发计数，文档写"最多 3 个"实际却允许 6 个；且 delegate 超时分支会重复递减
// 导致计数变负、限流永久失效。wave2 进一步把配额拆成「per-user + 全局硬顶」：
//   - 单用户最多占 QCLI_MAX_AGENTS_PER_USER（默认 4），避免一人拖垮他人；
//   - 全局最多 QCLI_MAX_AGENTS_GLOBAL（默认 24），防 fd/内存耗尽整服崩；
//   - userId 由调用方透传，缺失降级 'system' 共享桶（同样受 per-user 约束）。
//
// 本测试锁定修复后的契约：
//   1. per-user 达到上限后，同一用户再获取被拒（不再是无上限的全局 24）；
//   2. 多用户叠加达到全局硬顶后，新用户也被拒；
//   3. 单用户占满自身配额不影响他人获取（隔离性）；
//   4. release 幂等——超额释放不把计数减到负数（旧 bug 回归）；
//   5. 释放后名额真正回补，立即可重新获取；
//   6. 缺省 userId 落入 'system' 桶，受 per-user 上限约束（不再是全局 24）。
//
// 注意：配额是模块级单例，7 个用例共享同一份计数。node:test 默认会并发执行
// 同文件内的顶层用例，导致 acquire/release 交错、计数互相污染。因此用 describe
// 包一层并显式 concurrency:false，强制串行，保证每个用例看到干净的基线。
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');

const {
  MAX_GLOBAL_AGENTS,
  MAX_AGENTS_PER_USER,
  tryAcquireAgent,
  releaseAgent,
  getActiveAgentCount,
  getActiveAgentCountForUser,
} = require('../routes/ai-tools/agent-concurrency.js');

// 信号量是模块级单例：每个用例结束把所有已知桶清零，避免污染同进程其它测试。
// 注意 resetAll 必须按「每个用户的实际计数」释放——releaseAgent 每调用一次都会
// 递减 _globalActive（即便该用户自身已无名额），所以不能简单对每个用户各 release
// 一次（那会让全局先归零、而各用户 per-user 计数残留）。逐用户按其 _perUser 计数
// 精确释放，全局与 per-user 同步归零。
const KNOWN_USERS = [
  'system', 'alice', 'bob', 'carol', 'dave', 'eve',
  'u1', 'u2', 'u3', 'u4', 'u5', 'u6',
];

function resetAll() {
  for (const u of KNOWN_USERS) {
    let n = getActiveAgentCountForUser(u);
    while (n-- > 0) releaseAgent(u);
  }
}

describe('Agent 并发配额（C1）', { concurrency: false }, () => {
  test('per-user：单用户达到 MAX_AGENTS_PER_USER 上限后拒绝，计数封顶不越界', () => {
    try {
      let acquired = 0;
      while (tryAcquireAgent('alice')) acquired++;
      assert.strictEqual(getActiveAgentCountForUser('alice'), MAX_AGENTS_PER_USER, '用户计数封顶于 per-user');
      assert.strictEqual(acquired, MAX_AGENTS_PER_USER, '仅能获取 per-user 个名额');
      assert.strictEqual(tryAcquireAgent('alice'), false, '超过 per-user 上限应被拒绝');
      assert.strictEqual(getActiveAgentCountForUser('alice'), MAX_AGENTS_PER_USER, '拒绝不改变计数');
    } finally {
      resetAll();
    }
  });

  test('global：多用户叠加达全局硬顶后，新用户也被拒绝', () => {
    const users = ['alice', 'bob', 'carol', 'dave', 'eve', 'u1'];
    try {
      for (const u of users) {
        while (tryAcquireAgent(u)) { /* 填满直至命中全局硬顶 */ }
      }
      // (默认) 6 × 4 = 24 = 全局硬顶
      assert.strictEqual(getActiveAgentCount(), MAX_GLOBAL_AGENTS, '多用户叠加命中全局硬顶');
      for (const u of users) {
        assert.ok(getActiveAgentCountForUser(u) <= MAX_AGENTS_PER_USER, `${u} 不超过 per-user`);
      }
      assert.strictEqual(tryAcquireAgent('u2'), false, '全局满后新用户被拒');
      assert.strictEqual(getActiveAgentCount(), MAX_GLOBAL_AGENTS);
    } finally {
      resetAll();
    }
  });

  test('isolation：单用户占满自身配额不影响他人获取', () => {
    try {
      let a = 0;
      while (tryAcquireAgent('alice')) a++;
      assert.strictEqual(a, MAX_AGENTS_PER_USER, 'alice 占满自身 4');
      assert.strictEqual(tryAcquireAgent('alice'), false, 'alice 自身被拒');

      let b = 0;
      while (tryAcquireAgent('bob')) b++;
      assert.strictEqual(b, MAX_AGENTS_PER_USER, 'bob 不受 alice 占满影响，仍可取满 4');
      assert.strictEqual(getActiveAgentCount(), MAX_AGENTS_PER_USER * 2, '两人共占 8');
    } finally {
      resetAll();
    }
  });

  test('release 幂等：超额释放不把计数减到负数（旧 bug 回归）', () => {
    try {
      assert.strictEqual(tryAcquireAgent('alice'), true, '基线可再获取一个名额');
      releaseAgent('alice');
      releaseAgent('alice');
      releaseAgent('alice'); // 多放 2 次 → 幂等，计数不得为负
      assert.strictEqual(getActiveAgentCountForUser('alice'), 0, '重复释放后回到 0（不为负）');
      assert.strictEqual(getActiveAgentCount(), 0);
    } finally {
      resetAll();
    }
  });

  test('配额：释放后立即可重新获取（名额真正回补）', () => {
    try {
      let a = 0;
      while (tryAcquireAgent('alice')) a++;
      assert.strictEqual(a, MAX_AGENTS_PER_USER);
      releaseAgent('alice');
      assert.strictEqual(getActiveAgentCountForUser('alice'), MAX_AGENTS_PER_USER - 1);
      assert.strictEqual(tryAcquireAgent('alice'), true, '释放后名额回补，可再次获取');
      assert.strictEqual(getActiveAgentCountForUser('alice'), MAX_AGENTS_PER_USER);
    } finally {
      resetAll();
    }
  });

  test('缺省 userId 落入 system 桶，受 per-user 上限约束（不再是全局 24）', () => {
    try {
      let acquired = 0;
      while (tryAcquireAgent()) acquired++; // 不传 userId
      assert.strictEqual(acquired, MAX_AGENTS_PER_USER, 'system 桶上限 = per-user (4)，非全局 24');
      assert.strictEqual(getActiveAgentCountForUser('system'), MAX_AGENTS_PER_USER);
      assert.strictEqual(getActiveAgentCount(), MAX_AGENTS_PER_USER);
      assert.strictEqual(tryAcquireAgent(), false, 'system 桶满后拒绝');
    } finally {
      resetAll();
    }
  });

  test('混合并发：任意获取/释放交错下计数单调不越界', () => {
    const users = ['alice', 'bob', 'carol'];
    try {
      for (let i = 0; i < 60; i++) {
        const u = users[i % users.length];
        if (tryAcquireAgent(u)) {
          assert.ok(getActiveAgentCountForUser(u) <= MAX_AGENTS_PER_USER, `用户 ${u} 不超 per-user`);
          assert.ok(getActiveAgentCount() <= MAX_GLOBAL_AGENTS, `全局不超 ${MAX_GLOBAL_AGENTS}`);
        } else {
          const atPerUser = getActiveAgentCountForUser(u) >= MAX_AGENTS_PER_USER;
          const atGlobal = getActiveAgentCount() >= MAX_GLOBAL_AGENTS;
          assert.ok(atPerUser || atGlobal, '拒绝时必因达某上限');
        }
        if (i % 4 === 0) releaseAgent(u);
      }
    } finally {
      resetAll();
    }
  });
});
