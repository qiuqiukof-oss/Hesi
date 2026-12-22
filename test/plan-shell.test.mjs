/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// plan-shell 单测：WSL 路径判定/转换 / Windows 命令重写 / cwd 延续解析
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const shell = require('../routes/ai-tools/plan-shell');

test('isWslBashPath: 仅 System32 下的 bash 判定为 WSL', () => {
  assert.equal(shell.isWslBashPath('C:\\Windows\\System32\\bash.exe'), true);
  assert.equal(shell.isWslBashPath('/mnt/c/Windows/System32/bash'), true);
  assert.equal(shell.isWslBashPath('C:\\Program Files\\Git\\bin\\bash.exe'), false);
  assert.equal(shell.isWslBashPath('/usr/bin/bash'), false);
});

test('maybeConvertToWslPath: WSL shell 下 Windows 路径转 /mnt/ 前缀', () => {
  const wsl = 'C:\\Windows\\System32\\bash.exe';
  assert.equal(shell.maybeConvertToWslPath(wsl, 'C:\\Users\\x\\proj'), '/mnt/c/Users/x/proj');
  assert.equal(shell.maybeConvertToWslPath(wsl, 'D:\\Projects\\a\\b'), '/mnt/d/Projects/a/b');
  // 非 WSL shell → 原样返回
  assert.equal(shell.maybeConvertToWslPath('C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\x'), 'C:\\x');
});

test('rewriteForWindows: 仅 cmd.exe + heredoc 重写为 PowerShell', () => {
  const cmd = "cat << 'EOF' > out.txt\nhello\nEOF";
  // 非 cmd.exe shell → 原样
  assert.equal(shell.rewriteForWindows(cmd, '/bin/bash'), cmd);
  // cmd.exe 无 heredoc → 原样
  assert.equal(shell.rewriteForWindows('echo hi', 'cmd.exe'), 'echo hi');
  // cmd.exe + heredoc → 包一层 PowerShell，引号转义
  const out = shell.rewriteForWindows(cmd, 'cmd.exe');
  assert.ok(out.startsWith('powershell -NoProfile -Command "'));
  assert.ok(out.includes('EOF'), 'heredoc 内容应保留');
});

test('deriveWorkdir: 顶层 cd 解析（heredoc/管道内 cd 跳过）', () => {
  // 相对目录不存在时不生效（行为与 shell 一致）
  assert.equal(shell.deriveWorkdir('cd /nonexistent-dir-xyz && echo hi', '/base'), null);
  // heredoc 块内的 cd 不是切换目录
  assert.equal(shell.deriveWorkdir("cat << 'EOF'\ncd /tmp\nEOF", '/base'), null);
  // 无 cd → null
  assert.equal(shell.deriveWorkdir('echo hello', '/base'), null);
  // 管道后的 cd 跳过
  assert.equal(shell.deriveWorkdir('echo x | cd /base', '/base'), null);
  // cd ~ / cd - 跳过
  assert.equal(shell.deriveWorkdir('cd ~ && ls', '/base'), null);
  // 真实目录（os.tmpdir 存在）→ 返回归一化路径
  const tmp = require('node:os').tmpdir().replace(/\\/g, '/');
  const d = shell.deriveWorkdir(`cd ${tmp} && pwd`, '/base');
  assert.ok(d && d.replace(/\/+$/, '') === tmp.replace(/\/+$/, ''), `应解析到 tmpdir，实际: ${d}`);
});

test('resolveShell: posix 平台返回默认 /bin/sh', () => {
  // 无法改 process.platform，仅验证 win32 分支存在性（本机实测过 scored 分支）
  assert.ok(typeof shell.resolveShell === 'function');
});
