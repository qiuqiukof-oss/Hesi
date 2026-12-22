/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// env-filter 单测：敏感变量模式覆盖 + 不误伤无害变量。
// 回归锚点：裸 `_KEY` 后缀（DEEPSEEK_KEY 等）此前漏网，会从 /api/settings/env 泄露。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SENSITIVE_VAR_PATTERNS, filterSensitiveEnv } = require('../lib/env-filter');

function isSensitive(key) {
  return SENSITIVE_VAR_PATTERNS.some((p) => p.test(key));
}

test('裸 _KEY 后缀被拦截（此前漏网）', () => {
  for (const k of ['DEEPSEEK_KEY', 'MOONSHOT_KEY', 'GEMINI_KEY', 'FOO_BAR_KEY', 'MY_KEY', 'KEY']) {
    assert.equal(isSensitive(k), true, `${k} 应被视为敏感`);
  }
});

test('前缀式密钥 / token / 密码仍被拦截', () => {
  for (const k of [
    'OPENAI_API_KEY', 'QCLI_ACCESS_TOKEN', 'MY_SESSION_COOKIE', 'HESI_API_SECRET',
    'DB_PASSWORD', 'AWS_ACCESS_KEY_ID', 'GITHUB_TOKEN', 'REDIS_URL',
  ]) {
    assert.equal(isSensitive(k), true, `${k} 应被视为敏感`);
  }
});

test('无害变量不误伤', () => {
  for (const k of [
    'TOKENIZERS_PARALLELISM', // TOKEN 后跟 I，非段边界
    'KEYBOARD_LAYOUT', 'SSLKEYLOGFILE', 'JAVA_KEYSTORE', 'PATH', 'HOME',
    'HESI_DATA_DIR', 'NODE_ENV', 'PORT',
  ]) {
    assert.equal(isSensitive(k), false, `${k} 不应被视为敏感`);
  }
});

test('filterSensitiveEnv 剔除敏感项、保留安全项', () => {
  const env = {
    DEEPSEEK_KEY: 'sk-leak',
    OPENAI_API_KEY: 'sk-abc',
    PATH: '/usr/bin',
    HESI_DATA_DIR: './data',
  };
  const safe = filterSensitiveEnv(env);
  assert.deepEqual(Object.keys(safe), ['PATH', 'HESI_DATA_DIR']);
  assert.equal(safe.DEEPSEEK_KEY, undefined);
});
