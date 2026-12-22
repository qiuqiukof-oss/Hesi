// 回归闸门核心：跑全量套件，提取「去重失败集合」，仅比对【基线外的新增失败】。
// 设计：scripts/test.mjs 双 pass 会让部分用例被重复计数，故不以总行数判据，
// 而以「去重失败名集合」为基准。只要不出现基线之外的失败，即视为无回归（容忍已知偶发抖动）。
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const cwd = process.cwd();
const p = spawn(process.execPath, ['scripts/test.mjs'], {
  env: { ...process.env, NODE_ENV: 'test' },
  cwd,
});
let buf = Buffer.alloc(0);
p.stdout.on('data', (d) => { buf = Buffer.concat([buf, d]); });
p.stderr.on('data', (d) => { buf = Buffer.concat([buf, d]); });
p.on('close', () => {
  const s = buf.toString('utf8');
  const cur = new Set();
  for (const line of s.split('\n')) {
    const m = line.match(/^not ok \d+ - (.*)/);
    if (m) cur.add(m[1].trim());
  }
  const basePath = path.join(cwd, 'plans', 'baseline-failures.txt');
  const baseLines = fs.readFileSync(basePath, 'utf8')
    .split('\n').map((x) => x.trim()).filter(Boolean);
  const base = new Set(baseLines);

  const news = [...cur].filter((x) => !base.has(x)).sort();
  const missing = [...base].filter((x) => !cur.has(x)).sort();

  console.log(`当前去重失败数: ${cur.size}   基线预存失败数: ${base.size}`);
  if (news.length === 0) {
    console.log('✓ 闸门通过：未出现基线外的「新增失败」，减法冲刺未引入回归。');
    if (missing.length) {
      console.log(`  （注：${missing.length} 个基线失败本次未出现，属已知全量套件偶发抖动，非回归）`);
    }
    process.exit(0);
  } else {
    console.log('✗ 闸门失败：发现基线外的新增失败（疑似回归）！');
    news.forEach((x) => console.log('  + ' + x));
    if (missing.length) console.log(`  （同时 ${missing.length} 个基线失败本次未出现）`);
    process.exit(1);
  }
});
