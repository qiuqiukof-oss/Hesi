import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommandWatchdog, commandSig } from '../lib/command-watchdog.js';

function makeWatchdog(nowFn) {
  return new CommandWatchdog({ now: nowFn });
}

test('同一命令 10 分钟内失败 3 次 → escalate', () => {
  let t = 1000000;
  const wd = makeWatchdog(() => t);
  assert.equal(wd.record('rm -rf x', false).escalate, false);
  assert.equal(wd.record('rm -rf x', false).escalate, false);
  const r = wd.record('rm -rf x', false);
  assert.equal(r.escalate, true);
  assert.equal(r.failCount, 3);
});

test('成功执行清零失败计数（恢复正常信号）', () => {
  let t = 1000000;
  const wd = makeWatchdog(() => t);
  wd.record('cmd', false);
  wd.record('cmd', false);
  wd.record('cmd', true); // 成功 → 清零
  assert.equal(wd.record('cmd', false).escalate, false); // 从 1 次重新计
  assert.equal(wd.failCount('cmd'), 1);
});

test('窗口滑出：超过 10 分钟的旧失败不计', () => {
  let t = 1000000;
  const wd = makeWatchdog(() => t);
  wd.record('cmd', false); // t=1000000
  t += 10 * 60 * 1000 + 1; // 超出窗口
  const r = wd.record('cmd', false);
  assert.equal(r.escalate, false); // 第一条已滑出，窗口内只有 1 条
  assert.equal(r.failCount, 1);
});

test('不同命令互不影响', () => {
  const wd = makeWatchdog(() => 1000000);
  wd.record('cmdA', false);
  wd.record('cmdA', false);
  wd.record('cmdB', false);
  assert.equal(wd.record('cmdA', false).escalate, true); // A 到 3 次
  assert.equal(wd.record('cmdB', false).escalate, false); // B 只 2 次
});

test('命令签名：规范化（去空白/限长）', () => {
  assert.equal(commandSig('  echo hi  '), 'echo hi');
  assert.equal(commandSig('x'.repeat(500)).length, 200);
  assert.equal(commandSig(''), '');
  assert.equal(commandSig(undefined), '');
});

test('窗口内 2 次不升级，成功后再失败从 1 计', () => {
  let t = 1000000;
  const wd = makeWatchdog(() => t);
  wd.record('cmd', false);
  wd.record('cmd', false);
  t += 1000;
  wd.record('cmd', true); // 清零
  assert.equal(wd.failCount('cmd'), 0);
  assert.equal(wd.record('cmd', false).failCount, 1);
});

test('reset 清空状态', () => {
  const wd = makeWatchdog(() => 1000000);
  wd.record('cmd', false);
  wd.record('cmd', false);
  wd.record('cmd', false);
  wd.reset();
  assert.equal(wd.failCount('cmd'), 0);
});

// ── B5：签名归一化（同命令换参重试失败 → 识别为同一失败模式）──

test('B5 签名归一化：绝对路径归约为 <path>（同脚本换目录算同模式）', () => {
  assert.equal(commandSig('python C:/a/b/train.py'), 'python <path>');
  assert.equal(commandSig('python /home/u/train.py'), 'python <path>');
  assert.equal(commandSig('python C:/a/b/train.py'), commandSig('python /home/u/train.py'));
});

test('B5 签名归一化：独立数字归约为 <n>（换参重试算同模式）', () => {
  assert.equal(commandSig('node app.js --port 3001'), 'node app.js --port <n>');
  assert.equal(commandSig('node app.js --port 3001'), commandSig('node app.js --port 4264'));
});

test('B5 防误并：命令动词不同 → 不同签名', () => {
  assert.notEqual(commandSig('git status'), commandSig('npm status'));
});

test('B5 防误并：子命令/分支名/flag 原样保留 → 不同操作不合并', () => {
  assert.notEqual(commandSig('git checkout main'), commandSig('git checkout dev'));
  assert.notEqual(commandSig('git push'), commandSig('git pull'));
  assert.notEqual(commandSig('npm run build'), commandSig('npm run test'));
});

test('B5 防误并：数字混在 token 里（版本号/文件名）不被归约', () => {
  // 仅「独立纯数字 token」归约；node18 / v0.8.5 / a1.txt 保持原样
  assert.equal(commandSig('nvm use node18'), 'nvm use node18');
  assert.notEqual(commandSig('git tag v0.8.5'), commandSig('git tag v0.8.6'));
});

test('B5 归一化后：同命令换参连续失败 3 次 → escalate（原实现不会）', () => {
  const wd = makeWatchdog(() => 1000000);
  wd.record('python C:/a/train.py --epoch 1', false);
  wd.record('python C:/b/train.py --epoch 2', false);
  const r = wd.record('python D:/c/train.py --epoch 3', false);
  assert.equal(r.escalate, true, '换路径/换数字参数的同一命令应被识别为同一失败模式');
  assert.equal(r.failCount, 3);
});
