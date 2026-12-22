/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 路径工具（Phase 4 G4 抽取 · 服务端单一事实源）
//
// 来源：lib/permission-tier.js「禁区匹配」区块的本地实现，迁移至此。
// 语义与原有实现完全一致（仅迁移 + 函数体外补充 JSDoc，零行为变化）。
//
// 消费方：
//   - lib/permission-tier.js —— 服务端中央决策模块（require 本文件）
//
// 注意（vendor copy 约束）：
//   local-agent/lib/scope-policy.js 中的同名实现是【故意自包含】的
//   （员工机薄代理独立分发，仅依赖 ws，不可 require 服务端 lib/）。
//   本文件 5 个函数体与其【逐字节一致】——若需同步修改路径匹配语义，
//   必须同时更新两处；规范实现以本文件为准，可用机械 diff 校验一致性。
// ============================================================
'use strict';

const path = require('path');

/** 归一化路径：反斜杠→正斜杠、折叠重复斜杠、去尾斜杠、小写（禁区匹配大小写不敏感，宁可多拦） */
function normPath(p) {
  if (!p) return '';
  let s = String(p).replace(/\\/g, '/').trim();
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s)) s = s.replace(/\/+$/, '');
  return s.toLowerCase();
}

/** 判断 glob 模式是否已锚定到根（前导 `/` 或盘符） */
function isAnchoredPattern(p) {
  return p.startsWith('/') || /^[a-z]:\//.test(p);
}

/**
 * glob 转正则：`**` 跨目录、`*` 单层、`?` 单字符。
 *
 * 锚定规则（关键）：未以 `/` 或盘符开头的模式视为「任意位置匹配」，自动补
 * 双星前缀。这样用户写 "*\Desktop\**" 或直接写 "Desktop" 都能命中
 * `C:/Users/Bob/Desktop/x` —— 符合直觉，避免"以为设了禁区其实没生效"。
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  let p = normPath(pattern);
  if (!isAnchoredPattern(p)) {
    p = p.replace(/^\*\*\//, '').replace(/^\*\//, '');
    p = `**/${p}`;
  }
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') { re += '(?:.*/)?'; i++; } else re += '.*';
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}(?:/.*)?$`);
}

/**
 * 判断路径是否命中禁区。
 * @param {string} target 待检查路径（相对路径会基于 baseDir 解析为绝对路径）
 * @param {string[]} denyPaths 禁区 glob 列表
 * @param {string} [baseDir] 相对路径基准目录
 * @returns {string|null} 命中的规则，未命中返回 null
 */
function matchDenyPath(target, denyPaths, baseDir) {
  if (!target || !Array.isArray(denyPaths) || !denyPaths.length) return null;
  let abs = String(target);
  try {
    abs = path.isAbsolute(abs) ? abs : path.resolve(baseDir || process.cwd(), abs);
  } catch { /* keep */ }
  const norm = normPath(abs);
  for (const rule of denyPaths) {
    if (!rule) continue;
    try { if (globToRegExp(rule).test(norm)) return rule; } catch { /* skip bad glob */ }
  }
  return null;
}

/**
 * 判断命令是否命中禁区命令规则。
 * 规则语义：含 `*` 时按 glob（此处 `*` 匹配任意字符，命令行无目录层级概念）；
 * 否则按「归一化空白后的子串包含」判定。
 * @param {string} command
 * @param {string[]} denyCommands
 * @returns {string|null} 命中的规则，未命中返回 null
 */
function matchDenyCommand(command, denyCommands) {
  if (!command || !Array.isArray(denyCommands) || !denyCommands.length) return null;
  const cmd = String(command).replace(/\s+/g, ' ').trim().toLowerCase();
  if (!cmd) return null;
  for (const raw of denyCommands) {
    const rule = String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!rule) continue;
    if (rule.includes('*')) {
      const re = new RegExp(rule.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'));
      if (re.test(cmd)) return raw;
    } else if (cmd.includes(rule)) {
      return raw;
    }
  }
  return null;
}

module.exports = { normPath, isAnchoredPattern, globToRegExp, matchDenyPath, matchDenyCommand };