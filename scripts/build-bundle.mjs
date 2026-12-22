/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 *
 * Hesi main bundle 构建封装。
 *
 * 为什么需要它（替代直接 `npx esbuild ... --outfile=public/bundle.js`）：
 * 当 4264 服务正在运行并占用 public/bundle.js 时，esbuild 原地覆盖写会报
 * `Access denied`（Windows 文件锁）。本封装先把产物构建到**临时目录**，
 * 再 cp 回目标；若目标被占用导致 cp 失败，给出清晰指引而非裸错。
 *
 * 用法：
 *   node scripts/build-bundle.mjs            # 生产（--minify）
 *   node scripts/build-bundle.mjs --dev      # 开发（带 sourcemap）
 */
import { build } from 'esbuild';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const outFile = join(root, 'public', 'bundle.js');
const isDev = process.argv.includes('--dev');

const tmpDir = mkdtempSync(join(tmpdir(), 'hesi-bundle-'));
const tmpOut = join(tmpDir, 'bundle.js');

// 使用 esbuild JS API（而非 spawn `bin/esbuild`）：
// esbuild 的 postinstall 会把 bin/esbuild 替换成平台原生二进制（Linux/macOS），
// 而 Windows 上则保留 JS 包装——spawn 行为随平台不同，直接调 API 则全平台一致。
try {
  await build({
    entryPoints: [join(root, 'public/main.js')],
    bundle: true,
    outfile: tmpOut,
    format: 'iife',
    minify: !isDev,
    sourcemap: isDev,
    logLevel: 'info',
  });
} catch (err) {
  console.error(err?.message || String(err));
  rmSync(tmpDir, { recursive: true, force: true });
  process.exit(1);
}

try {
  copyFileSync(tmpOut, outFile);
  console.log(`✓ bundle.js 已写入 public/bundle.js${isDev ? ' (dev/sourcemap)' : ' (minified)'}`);
} catch (err) {
  console.error(`✗ 无法覆盖 public/bundle.js：${err.message}`);
  console.error('  可能是 4264 服务正占用该文件（Windows 文件锁）。');
  console.error('  请先停止 Hesi 服务（或换端口启动）后再构建；临时产物在 ' + tmpDir);
  process.exit(1);
}

rmSync(tmpDir, { recursive: true, force: true });
