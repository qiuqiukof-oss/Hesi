/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 回归测试：AI 执行面枚举逃逸兜底（CLI Agent 防御 L2 补强）
//
// 背景（2026-08-13）：员工经 AI 终端可借 `ls /usr/bin` / `find /` 枚举整个
// 系统（暴露 400+ 二进制），根因是 lib/command-path-tokens.js 的 isSystemPath
// 故意豁免 /usr/bin 等系统命令目录，使执行面 scope 越界判定漏掉「只读枚举命令
// 带绝对路径参数」这类逃逸。本测试锁定 evaluateAiExec 对枚举命令的收紧：
//   只读枚举命令（ls/dir/tree/find/where/which/type/compgen）禁止带工作区外
//   绝对路径参数；正常执行命令（git/npm/node/python 等）不受影响。
// ============================================================

const test = require('node:test');
const assert = require('node:assert');

const { evaluateAiExec } = require('../mcp/security/policy');

test('枚举命令带绝对路径参数被拒（ls /usr/bin）', () => {
  const r = evaluateAiExec('ls /usr/bin');
  assert.strictEqual(r.allowed, false, '应拦截 ls /usr/bin 系统目录枚举');
});

test('枚举命令带绝对路径参数被拒（find / 全盘）', () => {
  const r = evaluateAiExec('find /');
  assert.strictEqual(r.allowed, false, '应拦截 find / 全盘枚举');
});

test('Windows 枚举命令带绝对路径参数被拒（dir C:\\Windows）', () => {
  const r = evaluateAiExec('dir C:\\Windows\\System32');
  assert.strictEqual(r.allowed, false, '应拦截 dir C:\\Windows 系统目录枚举');
});

test('ls -la /home 等带绝对路径选项被拒', () => {
  const r = evaluateAiExec('ls -la /home');
  assert.strictEqual(r.allowed, false, '应拦截带绝对路径参数的 ls');
});

test('find /usr -name x 带绝对路径被拒', () => {
  const r = evaluateAiExec('find /usr -name x');
  assert.strictEqual(r.allowed, false);
});

test('无参数的枚举命令放行（列工作区）', () => {
  for (const c of ['ls', 'tree', 'find']) {
    const r = evaluateAiExec(c);
    assert.strictEqual(r.allowed, true, `${c} 无参数应放行（列 cwd=工作区）`);
  }
});

test('相对路径枚举放行（find . / ls ./src）', () => {
  for (const c of ['find . -name x', 'ls ./src', 'ls -la ../sibling']) {
    const r = evaluateAiExec(c);
    assert.strictEqual(r.allowed, true, `${c} 相对路径应放行`);
  }
});

test('where/which 不带绝对参数放行（查 PATH 内单条）', () => {
  for (const c of ['where node', 'which -a git']) {
    const r = evaluateAiExec(c);
    assert.strictEqual(r.allowed, true, `${c} 不带绝对路径应放行`);
  }
});

test('正常执行命令不受枚举收紧影响（git/npm/node/python）', () => {
  for (const c of ['git log', 'npm run build', 'node app.js', 'python script.py', 'cargo build']) {
    const r = evaluateAiExec(c);
    assert.strictEqual(r.allowed, true, `${c} 正常执行应放行`);
  }
});

test('链式命令逐段校验：首命令正常但后续枚举逃逸被拒', () => {
  const r = evaluateAiExec('npm run build && ls /usr/bin');
  assert.strictEqual(r.allowed, false, '链式后续 ls /usr/bin 逃逸应被逐段拦下');
});

test('链式命令：两段皆合法放行', () => {
  const r = evaluateAiExec('npm run build && ls ./dist');
  assert.strictEqual(r.allowed, true);
});
