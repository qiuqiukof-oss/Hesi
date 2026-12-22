#!/usr/bin/env node
/**
 * bump-version.mjs — 版本号唯一修改入口
 *
 * 版本号的「单一事实源」是 package.json.version。本脚本是修改版本的唯一入口，
 * 它会：
 *   1. 更新 package.json.version
 *   2. 若 CHANGELOG.md 顶部 heading 正好是「旧版本」，则同步改名为新版本
 *      （即把「正在进行的这一节」定稿，日期留待人工补或自动填今天）
 *
 * 用法：node scripts/bump-version.mjs <new-version>
 *   new-version 形如 0.8.4 / 0.8.3-fix / 1.0.0-rc1
 *
 * 注意：本脚本只改元数据，不会打 git tag、不会写 Release notes —— 那些仍由
 * 发版流程处理。改完请运行 node scripts/check-version.mjs 自检。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = join(ROOT, 'package.json');
const CL = join(ROOT, 'CHANGELOG.md');

const newVer = process.argv[2];

if (!newVer || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(newVer)) {
  console.error('用法: node scripts/bump-version.mjs <new-version>');
  console.error('  new-version 需符合 semver，如 0.8.4 / 0.8.3-fix / 1.0.0-rc1');
  process.exit(1);
}

// 1) package.json
const pkg = JSON.parse(readFileSync(PKG, 'utf8'));
const oldVer = String(pkg.version || '');
if (oldVer === newVer) {
  console.log(`ℹ️  package.json 已是 ${newVer}，无变更`);
} else {
  pkg.version = newVer;
  writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  console.log(`✅ package.json: ${oldVer} → ${newVer}`);
}

// 2) CHANGELOG 顶部 heading 同步（仅当顶部正好是旧版本时改名）
const clText = readFileSync(CL, 'utf8');
const oldHeading = oldVer ? `## [v${oldVer}]` : null;
let clUpdated = false;
let newText = clText;
if (oldHeading && clText.startsWith(oldHeading)) {
  const today = new Date().toISOString().slice(0, 10);
  newText = clText.replace(
    new RegExp(`^## \\[v${oldVer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\](.*)$`, 'm'),
    `## [v${newVer}] — ${today}`
  );
  clUpdated = newText !== clText;
}
if (clUpdated) {
  writeFileSync(CL, newText, 'utf8');
  console.log(`✅ CHANGELOG 顶部 heading: v${oldVer} → v${newVer}`);
} else {
  console.log(`ℹ️  CHANGELOG 顶部 heading 不是 v${oldVer}，未自动改名（请人工核对）。`);
}

console.log('');
console.log('后续步骤:');
console.log(`  1. 核对 CHANGELOG 顶部 v${newVer} 的日期与内容`);
console.log(`  2. node scripts/check-version.mjs   # 自检一致性`);
console.log(`  3. 发版时: git tag -a v${newVer} -m "..." && git push origin v${newVer}`);
