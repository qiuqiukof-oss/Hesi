// fs deny list 大小写不敏感修复（P1-2）：Windows 上文件系统大小写不敏感，
// 但 path.resolve 不归一化大小写，deny 比较必须按 win32 大小写不敏感，否则
// H:\Hesi-Main\Data\accounts.json 可绕过 deny list。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { isDeniedPath } = require('../routes/fs');

test('isDeniedPath：大小写变体仍被拦截（Windows 绕过修复）', () => {
  const cwd = process.cwd();
  if (process.platform === 'win32') {
    assert.ok(isDeniedPath(path.resolve(cwd, 'Data')), 'Data 大小写变体应被 deny');
    assert.ok(isDeniedPath(path.resolve(cwd, 'DATA', 'accounts.json')), 'DATA 大小写变体应被 deny');
    assert.ok(isDeniedPath(path.resolve(cwd, '.GIT', 'config')), '.GIT 大小写变体应被 deny');
    assert.ok(isDeniedPath(path.resolve(cwd, '.ENV')), '.ENV 大小写变体应被 deny');
  }
  // 大小写正确时始终拦截（跨平台）
  assert.ok(isDeniedPath(path.resolve(cwd, 'data')));
  assert.ok(isDeniedPath(path.resolve(cwd, '.git')));
  assert.ok(isDeniedPath(path.resolve(cwd, '.env')));
  // 非敏感目录不受影响
  assert.ok(!isDeniedPath(path.resolve(cwd, 'routes')));
  assert.ok(!isDeniedPath(path.resolve(cwd, 'public')));
});
