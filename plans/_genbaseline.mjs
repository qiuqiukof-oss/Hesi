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
  const set = new Set();
  for (const line of s.split('\n')) {
    const m = line.match(/^not ok \d+ - (.*)/);
    if (m) set.add(m[1].trim());
  }
  const arr = [...set].sort();
  const out = path.join(cwd, 'plans', 'baseline-failures.txt');
  fs.writeFileSync(out, arr.join('\n') + '\n', 'utf8');
  console.log('baseline unique failures:', arr.length);
  arr.forEach((x, i) => console.log(`${i + 1}. ${x}`));
});
