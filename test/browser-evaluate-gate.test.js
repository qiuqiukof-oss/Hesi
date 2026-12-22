/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Phase7 (P1-6)：browser/evaluate 企业模式默认禁用回归测试
//  - 个人/local 模式默认开（行为不变）
//  - enterprise 模式默认关；HESI_BROWSER_EVALUATE=1 可强制开启

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateEnabled } = require('../routes/browser/routes-evaluate');

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  try { fn(); } finally {
    for (const k of Object.keys(vars)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

test('Phase7: 个人/local 模式默认开启 evaluate', () => {
  withEnv({ AUTH_MODE: 'local', HESI_BROWSER_EVALUATE: undefined }, () => {
    assert.equal(evaluateEnabled(), true);
  });
  withEnv({ AUTH_MODE: undefined, HESI_BROWSER_EVALUATE: undefined }, () => {
    assert.equal(evaluateEnabled(), true, '缺省 AUTH_MODE 视为 local');
  });
});

test('Phase7: 企业模式默认禁用，HESI_BROWSER_EVALUATE=1 可开启', () => {
  withEnv({ AUTH_MODE: 'enterprise', HESI_BROWSER_EVALUATE: undefined }, () => {
    assert.equal(evaluateEnabled(), false);
  });
  withEnv({ AUTH_MODE: 'enterprise', HESI_BROWSER_EVALUATE: '1' }, () => {
    assert.equal(evaluateEnabled(), true);
  });
  withEnv({ AUTH_MODE: 'ENTERPRISE', HESI_BROWSER_EVALUATE: undefined }, () => {
    assert.equal(evaluateEnabled(), false, '大小写不敏感');
  });
});
