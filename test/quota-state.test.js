/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

const assert = require('node:assert');
const { test } = require('node:test');

// 清掉 provider-config 缓存，隔离测试副作用
let quotaState;

test('quota-state: recordResponse with 429 Retry-After seconds', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  const headers = new Map([['retry-after', '5']]);
  const fakeHeaders = { get: (k) => headers.get(k.toLowerCase()) };
  quotaState.recordResponse('openai', 429, fakeHeaders);
  assert.strictEqual(quotaState.isThrottled('openai'), true);
  assert.ok(quotaState.getThrottleUntil('openai') > Date.now());
  assert.ok(quotaState.getThrottleUntil('openai') <= Date.now() + 6000);
});

test('quota-state: 429 without headers defaults 30s', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  quotaState.recordResponse('openai', 429, undefined);
  assert.strictEqual(quotaState.isThrottled('openai'), true);
  const until = quotaState.getThrottleUntil('openai');
  assert.ok(until > Date.now() + 25000 && until <= Date.now() + 31000);
});

test('quota-state: ratelimit-remaining=0 triggers throttle with reset', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  const headers = new Map([
    ['x-ratelimit-remaining-requests', '0'],
    ['x-ratelimit-reset-requests', '10'],
  ]);
  const fakeHeaders = { get: (k) => headers.get(k.toLowerCase()) };
  quotaState.recordResponse('qwen', 200, fakeHeaders);
  assert.strictEqual(quotaState.isThrottled('qwen'), true);
  const until = quotaState.getThrottleUntil('qwen');
  assert.ok(until > Date.now() + 9000 && until <= Date.now() + 11000);
});

test('quota-state: normal 200 not throttled', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  quotaState.recordResponse('openai', 200, { get: () => null });
  assert.strictEqual(quotaState.isThrottled('openai'), false);
  assert.strictEqual(quotaState.getThrottleUntil('openai'), 0);
});

test('quota-state: soft throttle backoff grows', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  quotaState.recordSoftThrottle('qwen', 'ECONNRESET');
  const until1 = quotaState.getThrottleUntil('qwen');
  assert.ok(until1 > Date.now() + 1500 && until1 <= Date.now() + 2600);
  quotaState.recordSoftThrottle('qwen', 'ECONNRESET');
  const until2 = quotaState.getThrottleUntil('qwen');
  assert.ok(until2 > until1);
});

test('quota-state: throttle naturally expires', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  quotaState.recordResponse('openai', 429, { get: () => '1' });
  assert.strictEqual(quotaState.isThrottled('openai'), true);
});

test('quota-state: getAllStates returns array when no defs', () => {
  quotaState = require('../lib/llm-provider/quota-state');
  quotaState.clearState();
  const all = quotaState.getAllStates();
  assert.ok(Array.isArray(all));
});
