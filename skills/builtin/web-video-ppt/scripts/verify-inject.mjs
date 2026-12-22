// verify-inject.mjs — 校验 inject-narrate.mjs 注入结果
// 用法:node verify-inject.mjs <index.html 路径>
import fs from 'node:fs';
import path from 'node:path';

const target = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve('index.html');
if (!fs.existsSync(target)) { console.error('FATAL: file not found:', target); process.exit(1); }

const html = fs.readFileSync(target, 'utf8');
const dir = path.dirname(target);
const checks = {
  'narrate script tags': (html.match(/<script id="hesi-narrate"/g) || []).length,
  'hesi-narrate refs': (html.match(/hesi-narrate/g) || []).length,
  'injected before </body>': html.lastIndexOf('<script id="hesi-narrate"') < html.lastIndexOf('</body>') && html.includes('id="hesi-narrate"'),
  'deck-view-model present': html.includes('deck-view-model'),
  'window swiss-slide-change listener': /window\.addEventListener\('swiss-slide-change'/.test(html),
  'watchdog present': html.includes('90000'),
  'backup index.orig.html': fs.existsSync(path.join(dir, 'index.orig.html')),
  'narration-copy.md': fs.existsSync(path.join(dir, 'narration-copy.md')),
};

for (const [k, v] of Object.entries(checks)) console.log((v ? 'OK ' : 'FAIL ') + k.padEnd(36), v);

// 提取并做括号配平 sanity(非完整语法检查)
const block = html.match(/<script id="hesi-narrate"[\s\S]*?<\/script>/);
if (block) {
  const body = block[0].replace(/<script[^>]*>/, '').replace(/<\/script>/, '');
  let depth = 0, min = 0;
  for (const ch of body) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    min = Math.min(min, depth);
  }
  console.log('brace balance:', depth === 0 ? 'OK' : 'UNBALANCED (' + depth + ')', '| min depth ok:', min >= 0);
  console.log('block length (chars):', block[0].length);
} else {
  console.log('FATAL: narrate block not found');
  process.exit(1);
}