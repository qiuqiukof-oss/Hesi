/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// @ts-check
// ============================================================
// 块式 Markdown 编辑器核心（Obsidian Live Preview 的轻量实现）
//
// 纯逻辑模块（不碰 DOM/路由），可独立单测：
//   parseBlocks(md)    Markdown 原文 → 块数组 [{ type, raw }]
//   serialize(blocks)  块数组 → 原文（各块 raw 按原序 join('\n')，保证无损）
//   renderBlock(b)     单块 → HTML（复用 lib/md-render.js 的安全渲染）
//
// 交互模型（在 doc.js 接线）：
//   整篇渲染为块列表；点击某块 → 该块原位切换为 textarea 编辑态（raw 源码）；
//   失焦/Ctrl+Enter → 回写该块 raw → 重渲染该块。编辑只改单块原文，
//   序列化即 Markdown 原文 —— 搜索/版本历史/实时协作全部不受影响。
// ============================================================
import { renderMarkdown } from './md-render.js';

// 行规则与 md-render.js 保持一致（编辑粒度与渲染语义对齐）
const FENCE_RE = /^```(\w*)\s*$/;
const HEADING_RE = /^(#{1,6})\s+\S/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE_RE = /^>\s?/;
const LIST_RE = /^\s*([-*+]|\d+\.)\s+/;
const TABLE_SEP_RE = /^\s*\|?[\s:|-]+\|?\s*$/;

function isTableStart(lines, i) {
  return (
    lines[i].includes('|') &&
    i + 1 < lines.length &&
    TABLE_SEP_RE.test(lines[i + 1]) &&
    lines[i + 1].includes('-')
  );
}

/**
 * 把 Markdown 原文切成块数组。空行保留为 blank 块（serialize 无损还原）。
 * 未识别行一律归入段落（保守不丢行）。
 * @param {string} md
 * @returns {Array<{type:string, raw:string}>}
 */
export function parseBlocks(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 空行（含仅空白）
    if (/^\s*$/.test(line)) {
      blocks.push({ type: 'blank', raw: line });
      i++;
      continue;
    }

    // 围栏代码（含结束围栏；未闭合也整段收集）
    const fence = line.match(FENCE_RE);
    if (fence) {
      const buf = [line];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      if (i < lines.length) { buf.push(lines[i]); i++; } // 结束围栏
      blocks.push({ type: 'code', raw: buf.join('\n') });
      continue;
    }

    // 标题
    if (HEADING_RE.test(line)) {
      blocks.push({ type: 'heading', raw: line });
      i++;
      continue;
    }

    // 分隔线
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr', raw: line });
      i++;
      continue;
    }

    // 引用（连续 > 合并为一个块）
    if (QUOTE_RE.test(line)) {
      const buf = [line];
      i++;
      while (i < lines.length && QUOTE_RE.test(lines[i])) { buf.push(lines[i]); i++; }
      blocks.push({ type: 'quote', raw: buf.join('\n') });
      continue;
    }

    // GFM 表格（表头 + 分隔行 + 数据行合并为一个块）
    if (isTableStart(lines, i)) {
      const buf = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'table', raw: buf.join('\n') });
      continue;
    }

    // 列表（连续 - / 1. 合并为一个块，多行一次编辑）
    if (LIST_RE.test(line)) {
      const buf = [line];
      i++;
      while (i < lines.length && LIST_RE.test(lines[i])) { buf.push(lines[i]); i++; }
      blocks.push({ type: 'list', raw: buf.join('\n') });
      continue;
    }

    // 段落：收集到空行或任一块起始符
    const buf = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !QUOTE_RE.test(lines[i]) &&
      !FENCE_RE.test(lines[i]) &&
      !HR_RE.test(lines[i]) &&
      !LIST_RE.test(lines[i]) &&
      !isTableStart(lines, i)
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'para', raw: buf.join('\n') });
  }
  return blocks;
}

/** 块数组 → Markdown 原文（各块 raw 原序拼接；与 parseBlocks 互逆） */
export function serialize(blocks) {
  return (blocks || []).map((b) => b.raw).join('\n');
}

/** 单块 → HTML（空行给占位 div，供点击编辑空白处） */
export function renderBlock(b) {
  if (!b) return '';
  if (b.type === 'blank') return '<div class="md-blank"></div>';
  return renderMarkdown(b.raw);
}

/** 全文（供保存/实时协作比较） */
export function fullText(blocks) {
  return serialize(blocks);
}

/** 变更检测：只重渲染被改块（大文档性能） */
export function changedBlocks(before, after) {
  const out = [];
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) {
    if (!before[i] || !after[i] || before[i].raw !== after[i].raw) out.push(i);
  }
  return out;
}
