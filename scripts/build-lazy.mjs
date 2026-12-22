/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 *
 * Hesi lazy bundle 构建封装（对应 package.json 的 build:lazy）。
 *
 * 复用 build-bundle.mjs 的思路：先把产物构建到临时目录，再 cp 回
 * public/lazy-chunks，规避 4264 服务占用文件时的 Windows 文件锁。
 *
 * 用法：
 *   node scripts/build-lazy.mjs            # 生产（--minify + --splitting）
 *   node scripts/build-lazy.mjs --dev      # 开发（带 sourcemap）
 */
import { build } from 'esbuild';
import { cpSync, mkdtempSync, rmSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const outDir = join(root, 'public', 'lazy-chunks');
const isDev = process.argv.includes('--dev');

const tmpDir = mkdtempSync(join(tmpdir(), 'hesi-lazy-'));
const tmpOut = join(tmpDir, 'out');

// 同 build-bundle.mjs：用 esbuild JS API 保证 Linux/macOS/Windows 行为一致
//（bin/esbuild 在非 Windows 会被 postinstall 替换为原生二进制，直接 spawn 不可靠）。
try {
  await build({
    entryPoints: [join(root, 'public/lazy.js')],
    bundle: true,
    outdir: tmpOut,
    format: 'esm',
    minify: !isDev,
    sourcemap: isDev,
    splitting: true,
    entryNames: 'lazy-bundle',
    chunkNames: 'chunk-[hash]',
    logLevel: 'info',
  });
} catch (err) {
  console.error(err?.message || String(err));
  rmSync(tmpDir, { recursive: true, force: true });
  process.exit(1);
}

try {
  // 把临时产物整体覆盖回 public/lazy-chunks（outDir 已存在 → 合并覆盖）
  cpSync(tmpOut, outDir, { recursive: true, force: true });

  // chunk 文件名带内容 hash，改动源码后旧 chunk 既不会被覆盖也不会被删，
  // 只会一直堆积并被 git 跟踪。这里按「新产物清单」清掉自己的历史产物。
  // 只删 lazy-bundle.* / chunk-*.js(.map)，不碰目录里的其它文件。
  const fresh = new Set(readdirSync(tmpOut));
  const OWN_ARTIFACT = /^(lazy-bundle|chunk-[A-Za-z0-9]+)\.js(\.map)?$/;
  let pruned = 0;
  if (existsSync(outDir)) {
    for (const name of readdirSync(outDir)) {
      if (fresh.has(name)) continue;
      if (!OWN_ARTIFACT.test(name)) continue;
      unlinkSync(join(outDir, name));
      pruned++;
      console.log(`  · 清理旧产物 ${name}`);
    }
  }

  console.log(
    `✓ lazy bundle 已写入 public/lazy-chunks${isDev ? ' (dev/sourcemap)' : ' (minified)'}` +
    (pruned > 0 ? `，清理旧 chunk ${pruned} 个` : ''),
  );
} catch (err) {
  console.error(`✗ 无法覆盖 public/lazy-chunks：${err.message}`);
  console.error('  可能是 4264 服务正占用文件（Windows 文件锁）。');
  console.error('  请先停止 Hesi 服务（或换端口启动）后再构建；临时产物在 ' + tmpDir);
  process.exit(1);
}

rmSync(tmpDir, { recursive: true, force: true });
