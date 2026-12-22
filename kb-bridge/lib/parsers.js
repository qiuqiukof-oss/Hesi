/**
 * KB-Bridge 文档解析器（零依赖优先，可选格式懒加载）。
 *
 * 默认支持 md / txt（纯内置）；pdf / docx / xlsx 在检测到对应可选依赖时启用，
 * 否则跳过并打印 WARN（不阻断启动，符合「离线可跑」约束）。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { splitFrontMatter } = require('./scanner');

function tryRequire(name) {
  try {
    return require(name);
  } catch {
    return null;
  }
}

const _warned = new Set();
function warnOnce(ext, dep) {
  const key = `${ext}:${dep}`;
  if (_warned.has(key)) return;
  _warned.add(key);
  console.warn(`[kb-bridge:parsers] 跳过 ${ext}（未安装可选依赖 ${dep}，可 npm i ${dep} 启用）`);
}

/**
 * 提取单文件文本。返回 { title, text } 或 null（跳过）。
 * @param {string} abs 绝对路径
 * @param {string} ext 小写扩展名（含点）
 */
async function extractText(abs, ext) {
  try {
    if (ext === '.md' || ext === '.txt') {
      const raw = fs.readFileSync(abs, 'utf8');
      if (ext === '.md') {
        const { title, body } = splitFrontMatter(raw, path.basename(abs));
        return { title, text: body };
      }
      return { title: path.basename(abs, ext), text: raw };
    }

    if (ext === '.pdf') {
      const mod = tryRequire('pdf-parse');
      if (!mod) { warnOnce(ext, 'pdf-parse'); return null; }
      const buf = fs.readFileSync(abs);
      // pdf-parse 兼容 Buffer / Promise 两种形态
      const out = mod(buf) || mod.default?.(buf);
      const text = (typeof out?.then === 'function')
        ? (await out).text
        : out?.text;
      return { title: path.basename(abs), text: text || '' };
    }

    if (ext === '.docx') {
      const mammoth = tryRequire('mammoth');
      if (!mammoth) { warnOnce(ext, 'mammoth'); return null; }
      const r = await mammoth.extractRawText({ path: abs });
      return { title: path.basename(abs), text: r?.value || '' };
    }

    if (ext === '.xlsx') {
      const XLSX = tryRequire('xlsx') || tryRequire('exceljs');
      if (!XLSX) { warnOnce(ext, 'xlsx'); return null; }
      const wb = XLSX.readFile ? XLSX.readFile(abs) : null;
      if (!wb) return null;
      let text = '';
      for (const name of wb.SheetNames || []) {
        const sheet = wb.Sheets[name];
        text += `\n# ${name}\n`;
        text += XLSX.utils.sheet_to_txt ? XLSX.utils.sheet_to_txt(sheet) : '';
      }
      return { title: path.basename(abs), text };
    }
  } catch (e) {
    console.warn(`[kb-bridge:parsers] 解析失败 ${abs}: ${e.message}`);
    return null;
  }
  return null;
}

module.exports = { extractText };
