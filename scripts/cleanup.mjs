#!/usr/bin/env node
// Hesi 工程临时产物清理。
// 安全约束：仅删除"显式声明的临时目录白名单"与"根目录下明确形态的临时目录"，
// 绝不触碰源码、data/、.workbuddy/、vendor/、node_modules（仅其 .cache 子目录）。
// 支持 --dry-run 预演（不实际删除）。

import { rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DRY = process.argv.includes('--dry-run');

// 显式临时目录白名单（相对 ROOT，且必须真实存在才处理）
const TEMP_DIRS = [
  '.tmp-memtest',
  'coverage',
  '.nyc_output',
  'node_modules/.cache',
];

// 根目录下、按名称形态判定的临时目录（已确认根目录无同名业务目录）
// 注：tmp-heredoc-test-* 为测试泄漏的空目录（plan-agent-selection.test.mjs 已修复改用 os.tmpdir+自清），
// 此处兜底，确保即便测试偶发泄漏也能被 pretest 自动清理，不再污染仓库根目录。
const ROOT_TEMP_GLOBS = [/^mem-/, /^\.tmp-/, /^smoke-test$/, /-tmp$/, /^tmp-heredoc-test-/];

function remove(p) {
  if (!existsSync(p)) return false;
  if (DRY) {
    console.log(`[dry-run] 将删除: ${p}`);
    return true;
  }
  try {
    rmSync(p, { recursive: true, force: true });
  } catch (e) {
    console.log(`✗ 删除失败: ${p} (${e.message})`);
    return false;
  }
  const gone = !existsSync(p);
  console.log(`${gone ? '✓ 已删除' : '✗ 仍存在'}: ${p}`);
  return gone;
}

let count = 0;
const seen = new Set();

// 1) 显式白名单
for (const rel of TEMP_DIRS) {
  const p = join(ROOT, rel);
  if (seen.has(p)) continue;
  seen.add(p);
  if (existsSync(p) && statSync(p).isDirectory()) {
    if (remove(p)) count++;
  }
}

// 2) 根目录临时形态（避免误伤嵌套业务目录，仅扫描一级）
for (const name of readdirSync(ROOT)) {
  const p = join(ROOT, name);
  if (seen.has(p)) continue;
  let isDir = false;
  try { isDir = statSync(p).isDirectory(); } catch { /* ignore */ }
  if (!isDir) continue;
  if (ROOT_TEMP_GLOBS.some((re) => re.test(name))) {
    seen.add(p);
    if (remove(p)) count++;
  }
}

if (DRY) {
  console.log('\n[dry-run] 未实际删除任何文件。');
} else {
  console.log(`\n完成：共清理 ${count} 个临时目录（仅限白名单形态）。`);
}
// 始终以 0 退出：避免 pretest 失败阻断 npm test。
process.exit(0);
