/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * 路径净化统一收口（审查建议 #3）。
 *
 * 背景：sessionId 漏洞证明「自研 sanitize 只洗 basename、不挡 `..`」不够。
 * 所有「外部输入 → 文件路径段」必须走本模块：白名单字符集 + 显式拒绝 `..`
 * （含编码变体），不合法即抛错（fail-closed），绝不参与拼路径。
 *
 * 用法：
 *   const { safeSegment, safeJoin } = require('../lib/path-safe');
 *   const p = safeJoin(DATA_DIR, 'settings', safeSegment(req.params.id));
 */

// 安全段字符集：字母数字开头，后续字母数字/._:-，总长 ≤128。
// `.` 单字符允许（文件名常见），但 `..` 被下面的显式检查拒绝。
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

// `..` 的显式变体（含 URL 编码/全角/Unicode 点）
const DOTDOT_RE = /(^|[\/\\])\.\.([\/\\]|$)|%2e%2e|％2e|\.{2,}/i;

/**
 * 校验并返回安全路径段；不合法抛错。
 * @param {*} input - 外部输入（null/undefined/数字 → 字符串化）
 * @param {string} [label] - 出错信息里的字段名（便于定位）
 * @returns {string} 安全段
 * @throws {Error} 含 `/`、`\`、`..`、非法字符、空、超长时
 */
function safeSegment(input, label = 'path segment') {
  const s = String(input == null ? '' : input);
  if (!SAFE_SEGMENT_RE.test(s)) {
    throw new Error(`invalid ${label}: 含非法字符或为空（仅允许字母数字 . _ : -）`);
  }
  if (DOTDOT_RE.test(s)) {
    throw new Error(`invalid ${label}: 不允许路径穿越（..）`);
  }
  return s;
}

/**
 * 安全拼接：每段经 safeSegment 后 path.join。
 * @param {string} base - 基础目录（绝对路径，信任方）
 * @param {...string} segments - 外部输入段（逐段净化）
 * @returns {string}
 */
function safeJoin(base, ...segments) {
  const safe = segments.map((seg, i) => safeSegment(seg, `segment ${i + 1}`));
  return require('path').join(base, ...safe);
}

module.exports = { safeSegment, safeJoin, SAFE_SEGMENT_RE };
