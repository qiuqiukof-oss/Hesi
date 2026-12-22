/**
 * KB-Bridge 包 CI 校验：遍历 packs/*，对每个包跑 schema 校验 + 内容 lint。
 * 任一包校验失败则非零退出（阻断 CI）。M2.5 要求：CI 对所有 packs/* 强制 schema 校验。
 * 运行：node scripts/check-packs.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { validatePack, lintPack } = require('../lib/kbpack');

const ROOT = path.join(__dirname, '..');
const packsDir = path.join(ROOT, 'packs');

function listPacks() {
  if (!fs.existsSync(packsDir)) return [];
  return fs.readdirSync(packsDir).filter((n) => fs.statSync(path.join(packsDir, n)).isDirectory());
}

let fail = 0;
const packs = listPacks();
if (!packs.length) {
  console.error('未找到任何知识包');
  process.exit(1);
}
console.log(`CI 校验 ${packs.length} 个知识包：\n`);
for (const id of packs) {
  const dir = path.join(packsDir, id);
  const v = validatePack(dir);
  const l = lintPack(dir);
  if (v.ok) {
    console.log(`✅ ${id}（scale=${v.meta.scale}）docs=${l.docCount} faqs=${l.faqCount} warnings=${l.warnings.length}`);
  } else {
    fail++;
    console.error(`❌ ${id} 校验失败：`);
    v.errors.forEach((e) => console.error(`   - ${e}`));
  }
  l.warnings.forEach((w) => console.warn(`   ⚠ ${id}: ${w}`));
}
console.log(`\n结果：${packs.length - fail}/${packs.length} 通过`);
process.exit(fail ? 1 : 0);
