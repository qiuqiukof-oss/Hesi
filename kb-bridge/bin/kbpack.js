#!/usr/bin/env node
/**
 * kb-pack CLI —— KB-Bridge 知识包工具。
 * 用法：
 *   node bin/kbpack.js validate <packDir>
 *   node bin/kbpack.js lint <packDir>
 *   node bin/kbpack.js build <packDir> [outDir]
 *   node bin/kbpack.js sign <packDir>
 *   node bin/kbpack.js init <id> [--name=] [--scale=] [--industry=]
 */

'use strict';

const path = require('path');
const { validatePack, lintPack, buildPack, signPack, initPack } = require('../lib/kbpack');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const cmd = args[0];

function resolve(p) {
  return path.isAbsolute(p) ? p : path.resolve(process.cwd(), p);
}

function parseOpts(rest) {
  const opts = {};
  for (const a of rest) {
    const m = a.match(/^--([a-zA-Z]+)=(.*)$/);
    if (m) opts[m[1]] = m[2];
  }
  return opts;
}

let code = 0;
switch (cmd) {
  case 'validate': {
    const r = validatePack(resolve(args[1]));
    if (r.ok) {
      console.log(`✅ ${r.meta.id} 校验通过（scale=${r.meta.scale}）`);
    } else {
      code = 1;
      console.error(`❌ ${args[1]} 校验失败:`);
      r.errors.forEach((e) => console.error(`  - ${e}`));
    }
    break;
  }
  case 'lint': {
    const r = lintPack(resolve(args[1]));
    console.log(`📦 ${r.meta.id}：docs=${r.docCount} faqs=${r.faqCount} warnings=${r.warnings.length}`);
    r.warnings.forEach((w) => console.warn(`  ⚠ ${w}`));
    break;
  }
  case 'build': {
    const out = args[2] ? resolve(args[2]) : undefined;
    const r = buildPack(resolve(args[1]), out);
    console.log(`🏗  已构建离线分发包 → ${r.target}（${r.docCount} 条，digest=${r.digest.slice(0, 12)}…）`);
    break;
  }
  case 'sign': {
    const r = signPack(resolve(args[1]));
    console.log(`🔏 软签名完成: ${r.hash.slice(0, 16)}… (${r.kind})`);
    break;
  }
  case 'init': {
    const id = args[1];
    const opts = parseOpts(args.slice(2));
    const target = initPack(path.join(ROOT, 'pack-template'), path.join(ROOT, 'packs'), id, opts);
    console.log(`✨ 已从模板初始化新包: ${target}`);
    break;
  }
  default:
    console.error('用法: kb-pack <validate|lint|build|sign|init> ...');
    code = 1;
}

process.exit(code);
