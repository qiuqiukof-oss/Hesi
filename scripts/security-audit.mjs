#!/usr/bin/env node
/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * 安全基线扫描（审查建议 #8）——发版前必跑。
 *
 * 四类检查，分级：
 *   [ERROR]  path.join 外部输入拼接     —— 路径穿越（sessionId 教训）
 *   [ERROR]  fetch 无 SSRF 校验         —— 用户可控 URL 直连内网
 *   [WARN]   child_process 命令注入     —— 字符串拼接外部输入
 *   [WARN]   弱鉴权路由                 —— router.* 无鉴权中间件
 *
 * 用法：
 *   node scripts/security-audit.mjs            # 全扫；有 ERROR 退出码 1
 *   node scripts/security-audit.mjs --strict   # WARN 也退出码 1（CI 用）
 *   node scripts/security-audit.mjs --dir X    # 只扫指定目录
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = ['routes', 'lib', 'ws', 'mcp', 'plans', 'bin'];
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'kb-bridge', 'test', 'public']);

// 外部输入源**强信号**（出现在 path.join/fetch/spawn 参数里即视为可疑）。
// 刻意收窄：中性词（name/id/filename 等）会大面积误报（内部变量也是这些词）；
// 只认「请求/工具参数/用户可控」来源。
const STRONG_EXT = /\b(req\.(query|params|body|headers)|req\.user|args\.(url|path|filePath|fileName|file|name|target|dest|dir|output|outputDir|outputPath|baseDir|cwd)|userInput|inputPath|targetPath|attachmentUrl|imageUrl|remoteUrl|downloadUrl|sourcePath|sourceFile|destPath|destFile|sessionId|chatId|openid)\b/i;

const results = { error: [], warn: [] };

function scanFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');

  // ── 1. path.join 外部输入（ERROR）──
  // 排除 __dirname 开头（常量目录拼接安全）；含强外部信号才报；
  // 已 safeSegment/safeJoin 包裹的参数视为已净化（豁免）。
  lines.forEach((line, i) => {
    const m = line.match(/path\.join\(\s*([^)]{0,140})/);
    if (!m) return;
    const args = m[1];
    if (args.trim().startsWith('__dirname')) return;
    if (args.includes('safeSegment(') || args.includes('safeJoin(')) return; // 已净化豁免
    if (STRONG_EXT.test(args)) {
      results.error.push(`[ERROR] path.join 外部输入  ${rel(file)}:${i + 1}\n        ${line.trim().slice(0, 110)}`);
    }
  });

  // ── 2. fetch 无 SSRF 校验（ERROR）──
  // 固定可信域名豁免（host 硬编码，非用户可控 → SSRF 不适用）：
  //   bots.qq.com（QQ bot 官方 API）、novac2c.cdn.weixin.qq.com（微信 CDN）
  const SAFE_HOSTS = /bots\.qq\.com|novac2c\.cdn\.weixin\.qq\.com|ilinkai\.weixin\.qq\.com|api\.openai\.com|api\.anthropic\.com|api\.deepseek\.com/i;
  const hasSsrfGuard = /_isPrivateIp|isPrivateIp|仅允许公网|公网地址|fetchSafe/.test(src);
  lines.forEach((line, i) => {
    if (!line.includes('fetch(')) return;
    if (line.includes('internalFetch') || line.includes('fetchSafe')) return;
    if (SAFE_HOSTS.test(line)) return; // 固定可信域名豁免
    if (STRONG_EXT.test(line) && !hasSsrfGuard) {
      results.error.push(`[ERROR] fetch 疑无 SSRF 校验  ${rel(file)}:${i + 1}\n        ${line.trim().slice(0, 110)}`);
    }
  });

  // ── 3. child_process 注入（WARN）──
  lines.forEach((line, i) => {
    if (!/(spawn|execFile|execSync|execFileSync|exec)\(\s*[`'"]/.test(line)) return;
    if (line.includes('`') && STRONG_EXT.test(line)) {
      results.warn.push(`[WARN ] child_process 命令注入?  ${rel(file)}:${i + 1}\n        ${line.trim().slice(0, 110)}`);
    }
  });

  // ── 4. 弱鉴权路由（WARN）──
  const hasGuardKw = /requireAuth|requireRole|mountGuard|requireRoleByMethod|session\.require/.test(src);
  if (!hasGuardKw) {
    lines.forEach((line, i) => {
      if (/router\.(get|post|put|delete|patch)\(/.test(line)) {
        results.warn.push(`[WARN ] 路由无鉴权中间件?  ${rel(file)}:${i + 1}\n        ${line.trim().slice(0, 110)}`);
      }
    });
  }
}

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function walk(dir) {
  if (SKIP_DIRS.has(path.basename(dir))) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile() && e.name.endsWith('.js')) scanFile(p);
  }
}

const strict = process.argv.includes('--strict');
const dirArg = process.argv.indexOf('--dir');
const target = dirArg >= 0 ? path.resolve(process.cwd(), process.argv[dirArg + 1]) : null;

if (target) {
  const st = fs.statSync(target);
  if (st.isDirectory()) walk(target);
  else scanFile(target);
} else {
  for (const d of SCAN_DIRS) walk(path.join(ROOT, d));
}

// 输出
const all = [...results.error, ...results.warn];
console.log(`\n=== 安全基线扫描（${target ? rel(target) : SCAN_DIRS.join('/')}）===`);
console.log(`ERROR ${results.error.length} ｜ WARN ${results.warn.length} ｜ 合计 ${all.length}\n`);
for (const r of all) console.log(r + '\n');

const fail = results.error.length > 0 || (strict && results.warn.length > 0);
if (fail) {
  console.error(`✖ 扫描未通过（${results.error.length} ERROR${strict ? ` + ${results.warn.length} WARN(strict)` : ''}）——请修复后重跑。`);
  process.exit(1);
}
console.log(strict ? '✅ 扫描通过（含 WARN 检查）' : '✅ 扫描通过（无 ERROR；WARN 需人工复核）');
