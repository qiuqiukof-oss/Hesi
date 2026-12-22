#!/usr/bin/env node

/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
'use strict';

// @qiuqiukof/hesi CLI.
//
//   hesi                  启动 Hesi 服务（默认）
//   hesi up [--no-kb]     统一入口：服务 + 知识库桥（默认一并拉起，除非 --no-kb），日志汇聚、一次 Ctrl+C 全退
//   hesi doctor [--fix]   启动前环境自检；--fix 自动装缺失依赖
//   hesi audit [-n N]     查看 Plan 审批审计（谁在什么风险下放行了什么命令）
//   hesi --help
//
// 服务默认只绑回环（HOST='loopback'）；用 HOST / PORT 环境变量改：
//   HOST=0.0.0.0 PORT=4264 hesi
// （暴露到 0.0.0.0 意味着局域网可达 —— Hesi 本身无内建鉴权，请放在带鉴权的
//  反向代理后面。）

const path = require('path');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const cmd = argv[0];

const HELP = `Hesi CLI

  hesi                  启动 Hesi 服务
  hesi up [--no-kb]     同时拉起服务与知识库桥（默认即拉起；--no-kb 仅起服务）
  hesi doctor [--fix]   环境自检；--fix 自动安装缺失依赖
  hesi audit [-n N]     查看 Plan 审批审计（默认最近 50 条，--exec <id> 限定某次执行）
  hesi --help           显示本帮助

环境变量：PORT（默认 4264）、HOST（默认 loopback）
`;

if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  process.stdout.write(HELP);
  process.exit(0);
}

if (cmd === 'doctor') {
  const { runDoctor, formatReport } = require('../lib/doctor');
  runDoctor({
    fix: argv.includes('--fix'),
    onProgress: (m) => process.stdout.write(`  … ${m}\n`),
  }).then((report) => {
    process.stdout.write(formatReport(report));
    process.exit(report.ok ? 0 : 1);
  }).catch((e) => {
    process.stderr.write(`环境自检自身出错：${e && e.stack ? e.stack : e}\n`);
    process.exit(2);
  });
  return;
}

if (cmd === 'audit') {
  // 审计日志的最大失败模式不是没记，是记了一堆 JSONL 没人看。给它一个入口。
  const { queryApprovals, renderApprovalsText } = require('../lib/plan-audit');
  const nIdx = argv.findIndex((a) => a === '-n' || a === '--limit');
  const eIdx = argv.indexOf('--exec');
  const limit = nIdx >= 0 ? Number(argv[nIdx + 1]) || 50 : 50;
  const execId = eIdx >= 0 ? argv[eIdx + 1] : undefined;
  process.stdout.write(`${renderApprovalsText(queryApprovals({ execId, limit }))}\n`);
  process.exit(0);
}

if (cmd === 'up') {
  // 起服务前先跑一次自检：阻断性问题直接拦下来，别让用户对着晦涩的
  // MODULE_NOT_FOUND 堆栈猜原因（v0.8.8 的真实教训）。
  const { runDoctor, formatReport } = require('../lib/doctor');
  runDoctor({}).then((report) => {
    if (!report.ok) {
      process.stdout.write(formatReport(report));
      process.stdout.write('启动已中止。修复上述问题后重试（多数可用 `hesi doctor --fix`）。\n');
      process.exit(1);
    }
    require('../lib/up').up({ kb: !argv.includes('--no-kb') });
  }).catch(() => {
    // 自检自身挂了不该拦住启动 —— 降级为直接起服务。
    require('../lib/up').up({ kb: !argv.includes('--no-kb') });
  });
  return;
}

// 默认：透传给 server.js（保持 v0.8.8 之前的行为不变）
const serverPath = path.join(__dirname, '..', 'server.js');
const child = spawn(process.execPath, [serverPath, ...argv], {
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code) => {
  process.exit(code === null ? 0 : code);
});
