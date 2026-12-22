/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 全局功能开关（2026-08-14）
// ------------------------------------------------------------
// 单页入口「前端显示」+「AI 助手感知」联动开关（全局生效）：
//   - 管理员在成员页可一键启用/关闭任意单页入口的前端显示；
//   - 关闭入口时，该入口对应的 AI 工具对 LLM 不可见（不进 prompt
//     schema → 省 token + AI 不感知），见 chat/tools.js getChatToolDefs。
//
// 存储：<data>/feature-flags.json（全局，随 data/ 备份）。
// 缺省：所有入口启用；无文件即全开（fail-open 到现状）。
// ============================================================
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'feature-flags.json');

// 前端单页入口全集（与 public/index.html sidebar-tool-btn data-tool 对齐）
const PAGE_ENTRIES = [
  'tables', 'mesh', 'workspace', 'skills-page', 'native-skills',
  'experts-page', 'automations-page', 'inventory-page', 'bots-plaza',
  'llm-plaza', 'tools-page', 'kb-bridge',
];

// 入口 → AI 工具名前缀（关闭该入口时这些工具对 LLM 不可见）。
// 仅映射「有专属 AI 工具」的入口；纯前端页面入口（表格/专家/定时任务等
// 无独立 AI 工具集）不映射，只控制前端按钮。
const ENTRY_TOOL_PREFIXES = {
  'inventory-page': ['inventory_'],
  'kb-bridge': ['kb_'],
};

function read() {
  try {
    const db = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
    return db.pageEntries && typeof db.pageEntries === 'object' ? db : { pageEntries: {} };
  } catch {
    return { pageEntries: {} };
  }
}

function write(db) {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); } catch { /* ignore */ }
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

/** 某入口是否启用（默认 true；文件缺失/损坏 → true） */
function isEntryEnabled(id) {
  const { pageEntries } = read();
  return pageEntries[id] !== false;
}

/** 设置入口开关（未知入口抛错，fail-closed 拒绝） */
function setEntry(id, enabled) {
  if (!PAGE_ENTRIES.includes(id)) throw new Error(`未知入口: ${id}`);
  const db = read();
  db.pageEntries[id] = !!enabled;
  write(db);
  return { id, enabled: !!enabled };
}

/** 全部入口开关列表（前端渲染用） */
function listEntries() {
  const { pageEntries } = read();
  return PAGE_ENTRIES.map((id) => ({ id, enabled: pageEntries[id] !== false }));
}

/**
 * 被关闭入口对应的工具名前缀（chat 组装 tools 时过滤用）。
 * tier 参数仅由 routes/chat/tools.js getChatToolDefs 传入；
 * 其他调用方（测试、非 chat 路径）不传 tier，走默认行为。
 * @param {string} [tier]  档位：'open' 时返回空数组（不过滤任何工具）
 * @returns {string[]}
 */
function disabledToolPrefixes(tier) {
  // open 档（仅 local 模式 maxTier='open' 时可达）：不过滤任何工具
  if (tier === 'open') return [];
  const { pageEntries } = read();
  const out = [];
  for (const [entry, prefixes] of Object.entries(ENTRY_TOOL_PREFIXES)) {
    if (pageEntries[entry] === false) out.push(...prefixes);
  }
  return out;
}

module.exports = {
  PAGE_ENTRIES,
  ENTRY_TOOL_PREFIXES,
  read,
  setEntry,
  listEntries,
  isEntryEnabled,
  disabledToolPrefixes,
};
