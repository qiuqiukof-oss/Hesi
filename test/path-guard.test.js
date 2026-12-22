/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// H1 回归：符号链接 / Windows junction 逃逸必须通过 realpath 复判被拦截。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveAndCheck, hasSymlinkComponent } = require('../lib/path-guard');

let tmp;
test.before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-')); });
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

test('沙箱内普通文件放行', () => {
  const root = path.join(tmp, 'sb1');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.md'), 'hi');
  const r = resolveAndCheck('a.md', { base: root, roots: [root] });
  assert.strictEqual(r.ok, true);
});

test('.. 越界被拒', () => {
  const root = path.join(tmp, 'sb2');
  fs.mkdirSync(root, { recursive: true });
  const r = resolveAndCheck('../escape.txt', { base: root, roots: [root] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'outside-roots');
});

test('兄弟目录前缀（BUG-3）被拒', () => {
  // roots = H:\Hesi-main ；目标 H:\Hesi-main2\secret 不能命中前缀
  const root = path.join(tmp, 'Hesi-main');
  const sibling = path.join(tmp, 'Hesi-main2');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  const r = resolveAndCheck(path.join(sibling, 'secret.txt'), { base: root, roots: [root] });
  assert.strictEqual(r.ok, false);
});

test('目录 junction 逃逸被 realpath 复判拦截（Windows 变体）', () => {
  const root = path.join(tmp, 'sb3');
  const outside = path.join(tmp, 'outside3');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOPSECRET');
  const link = path.join(root, 'escape');
  try {
    // 目录 junction：Windows 上无需管理员权限即可创建，正是报告所述逃逸手法
    fs.symlinkSync(outside, link, 'junction');
  } catch {
    // 环境不支持创建 junction/symlink —— 跳过（不误报通过）
    return;
  }
  const target = path.join(link, 'secret.txt');
  // 漏洞本身：fs.readFileSync(target) 会跟随 junction 读到 outside3/secret.txt
  const r = resolveAndCheck(target, { base: root, roots: [root] });
  assert.strictEqual(r.ok, false, 'junction 逃逸必须被拦截');
  assert.strictEqual(r.code, 'outside-roots');
});

test('写操作经 symlink/junction 组件被拒（hasSymlinkComponent）', () => {
  const root = path.join(tmp, 'sb4');
  const outside = path.join(tmp, 'outside4');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const link = path.join(root, 'escape');
  try {
    fs.symlinkSync(outside, link, 'junction');
  } catch {
    return; // 环境不支持 symlink
  }
  // 经 junction 写入：realpath 复判（outside-roots）或写硬化（symlink）任一先命中都算拦截。
  // 安全结果一致：ok === false。
  const r = resolveAndCheck(path.join(link, 'secret.txt'), { base: root, roots: [root], isWrite: true });
  assert.strictEqual(r.ok, false);
});

test('写新文件（目标尚不存在、无 symlink）放行', () => {
  const root = path.join(tmp, 'sb5');
  fs.mkdirSync(root, { recursive: true });
  const r = resolveAndCheck('newfile.txt', { base: root, roots: [root], isWrite: true });
  assert.strictEqual(r.ok, true);
});

test('hasSymlinkComponent 检测中间 junction 组件', () => {
  const root = path.join(tmp, 'sb6');
  const outside = path.join(tmp, 'outside6');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const link = path.join(root, 'mid');
  try {
    fs.symlinkSync(outside, link, 'junction');
  } catch {
    return;
  }
  assert.strictEqual(hasSymlinkComponent(path.join(link, 'x', 'y.txt')), true);
  assert.strictEqual(hasSymlinkComponent(path.join(root, 'normal', 'z.txt')), false);
});
