#!/usr/bin/env node
/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 *
 * check:server — 替代原先 package.json 里硬编码 40+ 文件的 `node --check` 列表。
 * 递归扫描服务端 .js（自动覆盖新增文件），跳过前端/测试/第三方/数据目录。
 * 任一文件语法错误即非零退出，便于 CI / husky 拦截。
 *
 * 实现说明：早期版本对每个文件 spawn 一次 `node --check`，700 个文件 ≈ 32s，
 * 挂在 build/start 前面时阻塞明显。现改为在本进程内用 vm.Script 编译校验
 * （与 `node --check` 同一套 V8 解析器），耗时降到亚秒级。
 */
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const SKIP = new Set([
  'node_modules', '.git', 'data', 'uploads', 'backups',
  'vendor', 'public', 'test', 'plans', '.workbuddy', 'dist', 'build',
]);

// CommonJS 模块包装头尾：与 Node 内部 Module.wrap 一致，
// 这样文件里的顶层 return / require / module 都不会被误判为语法错误。
const WRAP_HEAD = '(function (exports, require, module, __filename, __dirname) {';
const WRAP_TAIL = '\n});';

let checked = 0;
const failures = [];

/** 去掉 BOM 与 hashbang，避免误报（`node --check` 同样容忍这两者）。 */
function normalizeSource(src) {
  let s = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
  if (s.startsWith('#!')) {
    const nl = s.indexOf('\n');
    // 用空行占位，保住后续行号
    s = nl === -1 ? '' : s.slice(nl);
  }
  return s;
}

function checkFile(p) {
  const src = normalizeSource(readFileSync(p, 'utf8'));
  try {
    new vm.Script(WRAP_HEAD + src + WRAP_TAIL, { filename: p });
    checked++;
  } catch (err) {
    failures.push({ file: p, message: err?.message || String(err) });
  }
}

function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walk(p);
    } else if (name.endsWith('.js')) {
      checkFile(p);
    }
  }
}

const t0 = Date.now();
walk('.');

if (failures.length > 0) {
  for (const f of failures) {
    console.error(`\n✗ syntax error: ${f.file}\n  ${f.message}`);
  }
  console.error(`\ncheck:server: ${failures.length} 个文件语法错误（已校验 ${checked} 个）`);
  process.exit(1);
}

console.log(`check:server: ${checked} 个 .js 文件语法校验通过（${Date.now() - t0}ms）`);
