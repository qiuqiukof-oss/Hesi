/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P0-4：首启 token 引导单元测试（隔离 DATA_DIR，不污染仓库）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

// 必须在 require config / token-guidance 之前设置隔离数据目录。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-tok-'));
process.env.HESI_DATA_DIR = tmp;

const { getSuggestedToken, formatGuidance, SUGGEST_FILE } = require('../lib/token-guidance');

test('getSuggestedToken 生成 48 位 hex 并写入 data/hesi.env', () => {
  const token = getSuggestedToken();
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.ok(fs.existsSync(SUGGEST_FILE), 'hesi.env 应被创建');
  const txt = fs.readFileSync(SUGGEST_FILE, 'utf-8');
  assert.ok(txt.includes(`QCLI_ACCESS_TOKEN=${token}`));
});

test('getSuggestedToken 稳定（复用已存在的令牌）', () => {
  const a = getSuggestedToken();
  const b = getSuggestedToken();
  assert.strictEqual(a, b, '重复调用应返回同一令牌');
});

test('formatGuidance public → WARN 文案含 token 与命令', () => {
  const lines = formatGuidance({ level: 'public', token: 'abc123', host: '0.0.0.0' });
  const joined = lines.join('\n');
  assert.ok(joined.includes('SECURITY'));
  assert.ok(joined.includes('abc123'));
  assert.ok(joined.includes('export QCLI_ACCESS_TOKEN=abc123'));
});

test('formatGuidance lan → 同样 WARN，且措辞点明局域网（回归"仅本机回环"误导文案）', () => {
  const lines = formatGuidance({ level: 'lan', token: 'abc123', host: '192.168.1.20' });
  const joined = lines.join('\n');
  assert.ok(joined.includes('SECURITY'), '局域网绑定必须告警');
  assert.ok(joined.includes('局域网'), '应点明局域网范围');
  assert.ok(joined.includes('192.168.1.20'));
  assert.ok(!joined.includes('仅本机回环可访问'), '绝不能再声称仅本机可访问');
});

test('formatGuidance loopback → info 文案含 token', () => {
  const lines = formatGuidance({ level: 'loopback', token: 'abc123', host: '127.0.0.1' });
  const joined = lines.join('\n');
  assert.ok(joined.includes('[info]'));
  assert.ok(joined.includes('abc123'));
  assert.ok(!joined.includes('SECURITY'));
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});
