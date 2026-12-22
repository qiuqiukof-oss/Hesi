/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 批次 A 守卫：非流式 nonStreamingOpenAI / nonStreamingAnthropic 的工具轮硬上限
// 必须引用动态环境变量 HESI_LLM_MAX_TOOL_ROUNDS（默认 50），不得再硬编码 `const maxToolRounds = 10;`。
// 原硬编码 10 与流式 stream-*.js 的 50 不一致，是 Plan 执行器 Track B 长任务「易停/假完成」头号真因。
// 镜像 test/stream-tool-rounds-message.test.js 的「防写死」守卫思路。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const TARGET = 'routes/chat/index.js';

test(`non-streaming tool rounds use dynamic HESI_LLM_MAX_TOOL_ROUNDS in ${TARGET}`, () => {
  const src = fs.readFileSync(path.join(__dirname, '..', TARGET), 'utf8');
  // 排除注释行（注释里允许保留「原硬编码 10」等历史说明）
  const code = src
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !t.startsWith('//') && !t.startsWith('*');
    })
    .join('\n');

  assert.ok(
    code.includes('HESI_LLM_MAX_TOOL_ROUNDS'),
    '非流式 maxToolRounds 必须读取环境变量 HESI_LLM_MAX_TOOL_ROUNDS（对齐流式）',
  );
  assert.ok(
    !code.includes('const maxToolRounds = 10;'),
    '不得再硬编码 const maxToolRounds = 10（与流式不一致 bug，已修）',
  );
});
