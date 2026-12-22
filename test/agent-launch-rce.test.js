/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// H2 回归：agent:launch 必须同时校验 cmd + args，并复用 /tools/exec 的
// evaluateAiExec 严格档，杜绝 {cmd:'node', args:['-e','...']} 这类 RCE 绕过。
const test = require('node:test');
const assert = require('node:assert');
const { createPTYPolicy } = require('../ws/pty-policy');

const pty = createPTYPolicy();

test('node -e 任意代码执行被拒', () => {
  const r = pty.checkAgent('node', ['-e', 'require("child_process").exec("id")']);
  assert.strictEqual(r.allowed, false);
});

test('node --eval 被拒', () => {
  const r = pty.checkAgent('node', ['--eval', 'process.exit(1)']);
  assert.strictEqual(r.allowed, false);
});

test('python -c 被拒', () => {
  const r = pty.checkAgent('python', ['-c', 'import os; os.system("id")']);
  assert.strictEqual(r.allowed, false);
});

test('powershell -c 被拒', () => {
  const r = pty.checkAgent('powershell.exe', ['-c', 'Invoke-WebRequest evil']);
  assert.strictEqual(r.allowed, false);
});

test('bash -c 被拒', () => {
  const r = pty.checkAgent('bash', ['-c', 'rm -rf /']);
  assert.strictEqual(r.allowed, false);
});

test('合法 agent 启动（node server.js）放行', () => {
  const r = pty.checkAgent('node', ['agent-server.js', '--port', '8080']);
  assert.strictEqual(r.allowed, true);
});

test('合法 agent 启动（python -m module）放行', () => {
  const r = pty.checkAgent('python', ['-m', 'myagent', 'run']);
  assert.strictEqual(r.allowed, true);
});

test('完整命令字符串形式同样被校验', () => {
  const r = pty.checkAgent('node -e process.exit(1)', []);
  assert.strictEqual(r.allowed, false);
});
