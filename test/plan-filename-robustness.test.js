// 文件名鲁棒性单测（2026-08-08）：防护"渲染"→"污染"类误写
// 覆盖阶段1（文件名提取/锁定/提示）与阶段2（编辑距离/近似匹配/误写检测）。
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const mod = require('../routes/ai-tools/run-plan');

function tmpWith(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-fn-'));
  if (file) fs.writeFileSync(path.join(dir, file), '');
  return dir;
}

test('extractFileNames 提取中文/扩展名文件名', () => {
  const out = mod.extractFileNames('渲染_summary.png\nreport.pdf\nfoo.txt\n普通文本行');
  assert.ok(out.includes('渲染_summary.png'), '应提取中文文件名');
  assert.ok(out.includes('report.pdf'), '应提取英文扩展名文件');
});

test('levenshtein 距离', () => {
  assert.strictEqual(mod.levenshtein('渲染', '污染'), 1, '渲→污、染→染 距离应为 1');
  assert.strictEqual(mod.levenshtein('abc', 'abc'), 0);
  assert.strictEqual(mod.levenshtein('kitten', 'sitting'), 3);
});

test('findClosestFile 命中唯一近似', () => {
  const dir = tmpWith('渲染_summary.png');
  try {
    const hit = mod.findClosestFile('污染_summary.png', dir);
    assert.ok(hit, '应命中近似');
    assert.strictEqual(hit.correctName, '渲染_summary.png');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('findClosestFile 完全无关时不误报', () => {
  const dir = tmpWith('rendering_final_v2.png');
  try {
    assert.strictEqual(mod.findClosestFile('zzz_unrelated.md', dir), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('detectFileMismatch 在 no-such-file 时返回建议', () => {
  const dir = tmpWith('渲染_summary.png');
  try {
    const exec = { status: 'error', output: 'cat: 污染_summary.png: No such file or directory' };
    const r = mod.detectFileMismatch(exec, dir);
    assert.ok(r, '应检测到误写');
    assert.strictEqual(r.correctName, '渲染_summary.png');
    assert.ok(r.suggestion.includes('渲染_summary.png'), '建议应含正确文件名');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('detectFileMismatch 无失败信号时返回 null', () => {
  assert.strictEqual(mod.detectFileMismatch({ status: 'done', output: 'ok' }, os.tmpdir()), null);
});

test('pushLockedTerms 限条目防 prompt 膨胀', () => {
  const s = new Set();
  mod.pushLockedTerms(s, Array.from({ length: 100 }, (_, i) => `file${i}.txt`));
  assert.ok(s.size <= 60, '应限制在 60 以内');
});

test('buildLockedTermsPrompt 生成/空集空串', () => {
  assert.ok(mod.buildLockedTermsPrompt(new Set(['渲染.png'])).includes('渲染.png'));
  assert.strictEqual(mod.buildLockedTermsPrompt(new Set()), '');
});
