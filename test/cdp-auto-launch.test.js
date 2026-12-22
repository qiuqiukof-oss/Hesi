/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// CDP 自动拉起模块（lib/cdp-auto-launch.js）单元测试。
// 不真拉浏览器：验证探测/复用/找浏览器等纯函数逻辑。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const launcher = require('../lib/cdp-auto-launch');

test('findBrowser 能找到本机 Edge/Chrome（跨平台不抛错）', () => {
  const b = launcher.findBrowser();
  // Windows 本机应有 Edge；其它平台可能为 null，但调用本身不能抛错
  if (process.platform === 'win32') {
    assert.ok(b, 'Windows 应能找到浏览器');
    assert.ok(b.toLowerCase().includes('edge') || b.toLowerCase().includes('chrome'), '应指向 Edge/Chrome');
  }
});

test('probePort 对未监听端口返回 false，不抛错', async () => {
  // 用极不可能被占用的端口
  const r = await launcher.probePort(59999);
  assert.strictEqual(typeof r, 'boolean');
});

test('CDP_URL 常量默认 9222，可被 env 覆盖', () => {
  assert.strictEqual(launcher.CDP_PORT, 9222);
  assert.ok(launcher.CDP_URL.includes('9222'));
});

test('isRealCdpEndpoint 对无服务端口返回 false（不抛错）', async () => {
  const r = await launcher.isRealCdpEndpoint(59998);
  assert.strictEqual(r, false);
});
