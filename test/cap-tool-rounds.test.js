/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次 B3 单测：capToolRounds 压缩占位符诚实化，根治「伪造成功信号」驱动的循环错误操作。
//   - 失败 tool 结果压缩后须标记「曾执行但失败」，而非「已成功执行」（核心 bug 修复）；
//   - 成功 tool 结果仍标记「已成功执行」；
//   - 非极度超预算时，失败结果指纹原样保留（失败优先保留）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { capToolRounds } = require('../routes/chat/utils');

// 构造多轮 assistant(tool_calls) → tool 消息链。
// rounds: [{ kind:'failure'|'success', len:number }]
function buildChain(rounds, opts) {
  const msgs = [{ role: 'system', content: 'sys' }];
  rounds.forEach((rd, i) => {
    const id = `call_${i}`;
    const content = rd.kind === 'failure'
      ? `${'a'.repeat(Math.max(0, rd.len - 14))}\nExit code: 1\n`
      : 'b'.repeat(rd.len);
    msgs.push({ role: 'assistant', content: 'call', tool_calls: [{ id, function: { name: 'shell', arguments: '{}' } }] });
    msgs.push({ role: 'tool', tool_call_id: id, name: 'shell', content });
  });
  return capToolRounds(msgs, opts);
}

// 估算 tokens（与 utils.estimateTokenCount 一致：ceil(totalChars/1.6)）
function approxTokens(msgs) {
  const chars = msgs.reduce((a, m) => a + (typeof m.content === 'string' ? m.content.length : 0), 0);
  return Math.ceil(chars / 1.6);
}

test('B3：极度超预算时，失败结果压缩为「曾执行但失败」而非「已成功执行」', () => {
  // maxTokens=100，3 轮各 400 字符 → tokens ≈ ceil((3+3*(4+400))/1.6)=757 >> 150 → extremeOver
  const out = buildChain(
    [
      { kind: 'failure', len: 400 },
      { kind: 'success', len: 400 },
      { kind: 'failure', len: 400 },
    ],
    { keepRecentRounds: 1, maxTokens: 100, maxToolResultChars: 100000 },
  );
  const toolMsgs = out.filter((m) => m.role === 'tool');
  // 最近 1 轮保留（toolMsgs[2]），前 2 轮（toolMsgs[0],[1]）被压缩
  const failedCompressed = toolMsgs[0].content; // round0 失败，被压缩
  const successCompressed = toolMsgs[1].content; // round1 成功，被压缩

  assert.ok(failedCompressed.includes('曾执行但失败'), '失败结果应标记「曾执行但失败」');
  assert.ok(!failedCompressed.includes('已成功执行'), '失败结果绝不得伪称「已成功执行」');
  assert.ok(successCompressed.includes('已成功执行'), '成功结果仍标记「已成功执行」');
  assert.ok(!successCompressed.includes('曾执行但失败'), '成功结果不得混入失败标记');
});

test('B3：非极度超预算时，失败结果指纹原样保留（失败优先保留）', () => {
  // 目标：totalChars 落在 (maxTokens*1.6, maxTokens*1.6*1.5) 即 (160, 240) 区间 → 触发压缩但不「extreme」
  // 3 轮各约 60 字符：totalChars ≈ 3 + 3*(4+60) = 195 → tokens = 122，100<122<150
  const out = buildChain(
    [
      { kind: 'failure', len: 60 },
      { kind: 'success', len: 60 },
      { kind: 'failure', len: 60 },
    ],
    { keepRecentRounds: 1, maxTokens: 100, maxToolResultChars: 100000 },
  );
  const toolMsgs = out.filter((m) => m.role === 'tool');
  const tokens = approxTokens(out);
  assert.ok(tokens > 100 && tokens < 150, `tokens=${tokens} 应落在触发但不极端的区间`);

  // round0 失败在 compressible 内，但非 extreme → 保留指纹（内容不变，仍含 Exit code: 1）
  assert.ok(toolMsgs[0].content.includes('Exit code: 1'), '非极端超预算时失败指纹应原样保留');
});

test('B3：未超预算时不压缩任何轮', () => {
  const out = buildChain(
    [
      { kind: 'failure', len: 30 },
      { kind: 'success', len: 30 },
    ],
    { keepRecentRounds: 1, maxTokens: 100000, maxToolResultChars: 100000 },
  );
  const toolMsgs = out.filter((m) => m.role === 'tool');
  assert.ok(toolMsgs[0].content.includes('Exit code: 1'), '未超预算失败指纹完整保留');
});
