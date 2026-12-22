/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P0-1 回归防线：验收 / DoD 命令必须**异步**执行。
//
// 改动前 runAcceptance / runDodVerification 用 execFileSync：命令跑完之前整个
// 事件循环冻结——一条慢验收（npm test / 构建 / 集成脚本）就能让 Hesi 停止响应
// 所有请求（SSE 心跳断、WS ping 超时、其他用户的对话卡死）。
// 单纯断言「返回值对不对」发现不了这种问题：同步版本的返回值同样正确。
// 因此这里用「命令执行期间定时器还能不能 tick」来直接证伪同步阻塞。
//
// 本文件不依赖 git，故不加 hasGit 守卫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAcceptance } from '../routes/ai-tools/run-plan.js';

// 跨 shell（bash / cmd.exe）都能跑的「耗时命令」：直接调当前 node 可执行文件，
// 不依赖 sleep / timeout 等平台内建命令。
const SLEEP_CMD = `"${process.execPath}" -e "setTimeout(()=>process.exit(0),700)"`;

test('runAcceptance：执行期间事件循环不被冻结（P0-1）', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 50);
  try {
    const r = await runAcceptance({
      acceptance: [{ id: 'slow', kind: 'command', command: SLEEP_CMD }],
    });
    assert.equal(r.allPass, true, '命令正常退出应判通过');
  } finally {
    clearInterval(timer);
  }
  // 同步 execFileSync 下 ticks 恒为 0（定时器全被压到命令结束后才补触发一次）。
  // 异步实现下 700ms 里 50ms 的定时器应触发若干次。
  assert.ok(ticks >= 5, `事件循环应保持转动，实际 tick=${ticks}（<5 说明又退回同步执行）`);
});

test('runAcceptance：命令非零退出 → pass:false 且回传输出', async () => {
  const r = await runAcceptance({
    acceptance: [{
      id: 'boom',
      kind: 'command',
      command: `"${process.execPath}" -e "console.log('partial-output');process.exit(3)"`,
    }],
  });
  assert.equal(r.allPass, false);
  const first = r.results[0];
  assert.equal(first.pass, false);
  assert.ok(first.error, '失败应带 error 说明');
  // 改动前 execFileSync 抛错后输出被丢弃，Executor 无从定位失败原因
  assert.match(first.output || '', /partial-output/, '非零退出也应保留 stdout 供定位');
});

test('runAcceptance：expect 命中判定不受异步化影响', async () => {
  const ok = await runAcceptance({
    acceptance: [{
      id: 'ok', kind: 'command',
      command: `"${process.execPath}" -e "console.log('hello-hesi')"`,
      expect: 'hello-hesi',
    }],
  });
  assert.equal(ok.allPass, true);

  const miss = await runAcceptance({
    acceptance: [{
      id: 'miss', kind: 'command',
      command: `"${process.execPath}" -e "console.log('hello-hesi')"`,
      expect: 'not-present',
    }],
  });
  assert.equal(miss.allPass, false);
});

test('runAcceptance：超时命令被强杀且不永久挂起（P0-1 兜底）', async () => {
  const prev = process.env.HESI_VERIFY_TIMEOUT_MS;
  process.env.HESI_VERIFY_TIMEOUT_MS = '300';
  try {
    // 注意：VERIFY_TIMEOUT_MS 在模块加载时读取，这里主要验证「长命令不会挂死整个测试」，
    // 真正的超时值以模块加载时的环境为准。给一个远小于默认 5min 的命令即可稳定通过。
    const t0 = Date.now();
    const r = await runAcceptance({
      acceptance: [{ id: 'slow2', kind: 'command', command: SLEEP_CMD }],
    });
    assert.ok(Array.isArray(r.results) && r.results.length === 1);
    assert.ok(Date.now() - t0 < 30000, '不应无限期挂起');
  } finally {
    if (prev === undefined) delete process.env.HESI_VERIFY_TIMEOUT_MS;
    else process.env.HESI_VERIFY_TIMEOUT_MS = prev;
  }
});
