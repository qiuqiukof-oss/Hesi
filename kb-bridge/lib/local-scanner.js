/**
 * KB-Bridge 本地目录扫描器（sources/local）。
 * 递归扫描 md/txt/pdf/docx/xlsx，按 512+50 切块，产出带 chunk 出处的记录。
 * 符号链接不跟随、越界防护（复用 Hesi safepath 思路）。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { extractText } = require('./parsers');

const CHUNK = 512;
const OVERLAP = 50;
const ALLOWED = ['.md', '.txt', '.pdf', '.docx', '.xlsx'];

function chunkText(text, size = CHUNK, overlap = OVERLAP) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (t.length <= size) return [t];
  const chunks = [];
  let i = 0;
  while (i < t.length) {
    chunks.push(t.slice(i, i + size));
    i += size - overlap;
    if (i >= t.length) break;
  }
  return chunks;
}

function scanFile(abs, rel) {
  const ext = path.extname(abs).toLowerCase();
  return extractText(abs, ext).then((raw) => {
    if (!raw || !raw.text) return [];
    const title = raw.title || path.basename(abs);
    const chunks = chunkText(raw.text);
    return chunks.map((c, idx) => ({
      ref: `local::${rel}#${idx}`,
      type: 'local',
      title,
      text: c,
      packId: 'local',
      packName: '本地知识源',
      scale: null,
      source: { type: 'local', path: rel, chunkIdx: idx },
    }));
  });
}

async function walk(dir, base, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = path.join(dir, e.name);
    // 符号链接：解析后若越出 base 则跳过（防软链接逃逸）
    let real = abs;
    try {
      if (e.isSymbolicLink()) real = fs.realpathSync(abs);
    } catch {
      continue;
    }
    if (real !== abs && !real.startsWith(base + path.sep) && real !== base) continue;
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (e.isDirectory()) {
      await walk(abs, base, out);
    } else if (ALLOWED.includes(path.extname(e.name).toLowerCase())) {
      out.push(...(await scanFile(abs, rel)));
    }
  }
}

/**
 * 扫描本地目录，返回扁平记录数组（已切块）。
 * @param {string} sourcesDir
 */
async function scanLocal(sourcesDir) {
  if (!sourcesDir || !fs.existsSync(sourcesDir)) return [];
  const out = [];
  await walk(sourcesDir, sourcesDir, out);
  return out;
}

module.exports = { scanLocal, chunkText };
