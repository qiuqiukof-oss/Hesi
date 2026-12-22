#!/usr/bin/env node
/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// WorkBuddy 专家导入 CLI
//
// 用法：
//   node scripts/import-workbuddy-experts.js --dir "<市场根>" [--dry-run] [--limit N] [--force]
//
// 市场根 = 包含 experts/、cb_teams_marketplace/、codebuddy-plugins-official/
// 三个子目录的上级目录（即 .workbuddy/11/专家和专家团设定-.../）。
//
// 说明：
//   --dry-run 只打印计划不落盘（安全先行）；
//   --limit N 只处理前 N 个包（调试用）；
//   --force   对已存在且内容变化的记录执行覆盖更新（默认跳过，重跑只增不改）；
//   幂等：id = wb:{market}:{package}:{agent}，重跑只增不改。
// ============================================================
'use strict';

const path = require('path');
const { importPackages } = require('../ws/expert-import');

function printHelp() {
  console.log(`
用法: node scripts/import-workbuddy-experts.js --dir <市场根> [选项]

选项:
  --dir <path>    市场根目录（必填；含 experts/、cb_teams_marketplace/、codebuddy-plugins-official/）
  --dry-run       只扫描统计，不写入 data/experts/（安全先行）
  --limit N       只处理前 N 个包（调试用）
  --force         已存在且内容变化的记录执行覆盖更新（默认跳过）
  -h, --help      显示帮助
`);
}

function parseArgs(argv) {
  const args = { dir: null, dryRun: false, force: false, limit: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dir') {
      args.dir = argv[i + 1];
      i += 1;
    } else if (a === '--dry-run') {
      args.dryRun = true;
    } else if (a === '--force') {
      args.force = true;
    } else if (a === '--limit') {
      args.limit = parseInt(argv[i + 1], 10) || 0;
      i += 1;
    } else if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    }
  }
  return args;
}

function formatReport(report) {
  const lines = [];
  lines.push('══════════════════════════════════════════════');
  lines.push(`  WorkBuddy 专家导入${report.dryRun ? '（dry-run 预览）' : ''}`);
  lines.push('══════════════════════════════════════════════');
  lines.push(`  市场目录 : ${report.dir}`);
  lines.push(`  包总数   : ${report.totalPackages}`);
  lines.push(`  已扫描   : ${report.scannedPackages}`);
  lines.push(`  真专家包 : ${report.expertPackages}`);
  lines.push(`  无agent包: ${report.noAgentPackages}`);
  lines.push(`  agent文件: ${report.agentFiles}`);
  lines.push(`  专家记录 : 新增 ${report.experts.added} | 更新 ${report.experts.updated} | 跳过 ${report.experts.skipped}`);
  lines.push(`  头像     : 复制 ${report.avatarCopied} | 跳过 ${report.avatarSkipped}`);
  if (report.parseErrors.length > 0) {
    lines.push(`  解析错误 : ${report.parseErrors.length}`);
    report.parseErrors.slice(0, 10).forEach((err) => lines.push(`    ✗ ${err}`));
    if (report.parseErrors.length > 10) lines.push(`    … 另有 ${report.parseErrors.length - 10} 条`);
  }
  lines.push('──────────────────────────────────────────────');
  const byMarket = {};
  report.packages.forEach((p) => {
    if (!byMarket[p.market]) byMarket[p.market] = { packages: 0, experts: 0 };
    byMarket[p.market].packages += 1;
    byMarket[p.market].experts += p.experts;
  });
  Object.keys(byMarket)
    .sort()
    .forEach((m) => {
      lines.push(`  ${m.padEnd(28)} ${String(byMarket[m].packages).padStart(3)} 包 / ${String(byMarket[m].experts).padStart(3)} 专家`);
    });
  if (!report.dryRun) {
    lines.push('──────────────────────────────────────────────');
    lines.push('  已写入 data/experts/imported/ + data/experts/avatars/');
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) {
    console.error('错误: 缺少 --dir <市场根>');
    printHelp();
    process.exit(1);
  }
  const dir = path.resolve(args.dir);
  try {
    const report = await importPackages({
      dir,
      dryRun: args.dryRun,
      force: args.force,
      limit: args.limit || undefined,
    });
    console.log(formatReport(report));
    if (!report.dryRun && report.experts.added + report.experts.updated === 0 && report.experts.skipped > 0) {
      console.log('\n提示: 全部记录已存在且内容一致（跳过）。如需强制覆盖用 --force。');
    }
  } catch (e) {
    console.error('导入失败:', e && e.message ? e.message : e);
    process.exit(1);
  }
}

main();
