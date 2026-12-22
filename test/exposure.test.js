/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 暴露面分级单测 —— 回归此前 isPublicBind() 把私有网段误判为"不暴露"的 bug。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { classifyBind, recordBind, resetBind, getExposure } = require('../lib/exposure');

test('classifyBind: 回环地址', () => {
  for (const h of ['127.0.0.1', '127.1.2.3', '::1', '0:0:0:0:0:0:0:1', 'localhost', 'loopback', '', undefined]) {
    assert.strictEqual(classifyBind(h), 'loopback', `${h} 应为 loopback`);
  }
});

test('classifyBind: 私有网段判为 lan（回归此前误判为"不暴露"的 bug）', () => {
  for (const h of ['192.168.1.20', '10.0.0.5', '172.16.3.4', '172.31.255.1', '169.254.1.1']) {
    assert.strictEqual(classifyBind(h), 'lan', `${h} 应为 lan`);
  }
  // IPv6 唯一本地 / 链路本地
  assert.strictEqual(classifyBind('fd00::1'), 'lan');
  assert.strictEqual(classifyBind('fe80::1'), 'lan');
});

test('classifyBind: 通配与公网判为 public', () => {
  for (const h of ['0.0.0.0', '::', '*', '8.8.8.8', '172.32.0.1', '203.0.113.7']) {
    assert.strictEqual(classifyBind(h), 'public', `${h} 应为 public`);
  }
  // 认不出的主机名走 fail-safe，按最坏情况处理
  assert.strictEqual(classifyBind('example.com'), 'public');
});

test('recordBind: 双栈绑定取最宽的一档，且不会被后续更窄的覆盖', () => {
  resetBind();
  assert.strictEqual(recordBind('127.0.0.1'), 'loopback');
  assert.strictEqual(getExposure().level, 'loopback');
  recordBind('192.168.1.20');
  assert.strictEqual(getExposure().level, 'lan');
  recordBind('::1');                       // 更窄 → 不应回退
  assert.strictEqual(getExposure().level, 'lan');
  recordBind('0.0.0.0');                   // 更宽 → 应升级
  assert.strictEqual(getExposure().level, 'public');
  assert.strictEqual(getExposure().bind, '0.0.0.0');
  resetBind();
});

test('getExposure: insecure 仅在"暴露且无任何锁"时为真', () => {
  const oldTok = process.env.QCLI_ACCESS_TOKEN;
  const oldMode = process.env.AUTH_MODE;
  delete process.env.QCLI_ACCESS_TOKEN;
  delete process.env.AUTH_MODE;

  try {
    // 仅本机 → 永远不算 insecure
    resetBind();
    recordBind('127.0.0.1');
    assert.strictEqual(getExposure().insecure, false, '回环不应告警');

    // 暴露 + 三锁休眠 → 告警
    resetBind();
    recordBind('192.168.1.20');
    assert.strictEqual(getExposure().insecure, true, '局域网裸奔应告警');

    // 暴露 + 实例令牌 → 已上锁
    process.env.QCLI_ACCESS_TOKEN = 'x'.repeat(16);
    assert.strictEqual(getExposure().insecure, false, '设了访问令牌不应告警');
    assert.strictEqual(getExposure().tokenEnabled, true);
    delete process.env.QCLI_ACCESS_TOKEN;

    // 暴露 + 企业模式 → 已上锁
    process.env.AUTH_MODE = 'enterprise';
    assert.strictEqual(getExposure().insecure, false, '企业模式不应告警');
    assert.strictEqual(getExposure().authMode, 'enterprise');
  } finally {
    resetBind();
    if (oldTok === undefined) delete process.env.QCLI_ACCESS_TOKEN;
    else process.env.QCLI_ACCESS_TOKEN = oldTok;
    if (oldMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = oldMode;
  }
});

test('getExposure: 非回环 + 无锁 → 触发透明登录（needsLogin 由 requireAuth 据此返回 401）', () => {
  const oldTok = process.env.QCLI_ACCESS_TOKEN;
  const oldMode = process.env.AUTH_MODE;
  delete process.env.QCLI_ACCESS_TOKEN;
  delete process.env.AUTH_MODE;
  try {
    resetBind();
    recordBind('192.168.1.20');
    assert.strictEqual(getExposure().level, 'lan');
    assert.strictEqual(getExposure().insecure, true, '局域网裸奔标记 insecure（透明登录据此强制登录）');
  } finally {
    resetBind();
    if (oldTok === undefined) delete process.env.QCLI_ACCESS_TOKEN;
    else process.env.QCLI_ACCESS_TOKEN = oldTok;
    if (oldMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = oldMode;
  }
});
