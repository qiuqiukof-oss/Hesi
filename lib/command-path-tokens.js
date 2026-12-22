/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 命令路径 token 解析（共享模块）
//
// 从 routes/ai-tools/plan-policy.js 抽出（2026-08-12 安全加固批次），
// 供 Plan 拦截线（checkInterception）与终端/CLI Agent 执行线
// （lib/permission-tier.execScopeDecision）复用同一套「命令中的绝对路径 token」提取，
// 确保两条执行面的 scope 越界判定语义一致，避免重复实现漂移。
//
// 职责单一：从一段 shell 命令文本里抽出「疑似文件系统绝对路径」的 token。
// 不含越界判定本身（越界由调用方依据 workspace 基准判定）。
// ============================================================
'use strict';

const path = require('path');
const os = require('os');

/**
 * 判断路径 token 是否属于系统临时目录或系统命令目录。
 * /tmp、/var/tmp、os.tmpdir() 是操作系统的临时工作区；/usr/bin、/bin、
 * /usr/local/bin 等是系统命令目录。调用这些路径中的可执行文件不属于
 * scope 越界（与 /dev/null 同类豁免）。统一反斜杠后比较，兼容 Windows。
 * @param {string} t 路径 token
 * @returns {boolean}
 */
function isSystemPath(t) {
  let norm = String(t || '').replace(/\\/g, '/');
  // 归一化消除 ../ 等穿越片段：避免 /tmp/../etc/passwd 被误判为系统路径而豁免拦截（目录穿越绕过）
  try { norm = path.posix.normalize(norm); } catch { /* 保持原样 */ }
  // 系统临时目录
  if (/^\/tmp(\/|$)/.test(norm) || /^\/var\/tmp(\/|$)/.test(norm)) return true;
  const tmp = os.tmpdir().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!!tmp && (norm === tmp || norm.startsWith(`${tmp}/`))) return true;
  // 系统命令目录：调用系统工具（如 /usr/bin/git）不是文件越界访问
  return /^\/(usr\/(bin|sbin|local\/bin|local\/sbin)|bin|sbin|opt\/bin|opt\/local\/bin|opt\/homebrew\/bin|snap\/bin)(\/|$)/.test(norm);
}

// 重定向操作符（独立 token）：> >> < 2> 2>> 等
const REDIR_RE = /^(?:[0-9&]?>+|<?&|>\||<)$/;
// 合并型重定向：N>/path、>>/path、>/path、</path 等（split 未在 > 处切开）
const COMBINED_REDIR = new RegExp('^[0-9&]?>+[\\/]|^>>?[\\/]|^<[\\/]');
// HTTP URL 路由前缀：/api/*、/static/*、/v1/*、/ws/* 等是 Web 端点路径，不是文件系统路径
const WEB_ROUTE_RE = /^\/(api|static|assets|public|ws|socket\.io|v\d+|health|status|metrics|ready|live|js|css|img|fonts|media|_next|_nuxt|graphql|rest|rpc|admin|dashboard|auth|login|logout|register|signup|user|users|settings|config|version|docs|help|faq|search|upload|download|export|import|webhook|callback|oauth|token|pay|payment|order|cart|checkout|notification|mail|log|logs|debug|test|tests|dev|staging|prod|protected|refresh|verify|me|profile|sessions)(\/|$)/i;

/**
 * 判断 token 是否为需做 scope 校验的文件路径（绝对路径 / 含盘符路径，且非系统/相对/Web/设备路径）。
 * 抽出为独立函数供命令循环复用（含重定向目标分支）。
 */
function isPathToken(t) {
  // Windows 盘符路径（C:\Windows\win.ini）可能不含 '/'，须在 includes('/') 检查前放行，
  // 否则第 67 行的盘符正则永远走不到 → P1-A 在 Windows 上被反斜杠路径整体绕过。
  if (!t) return false;
  if (!t.includes('/') && !/^[A-Za-z]:[\\/]/.test(t)) return false;
  // 排除纯符号 token（/> </ /* */ // 等 JSX/注释语法，不可能是路径）
  if (!/[A-Za-z0-9]/.test(t)) return false;
  // 排除 HTML/JSX/XML 标签片段（/<div, /<span, /<p 等——来自 echo 写入模板的命令）
  if (/^<\/?[a-zA-Z][\w.-]*>?$/.test(t)) return false;
  // 排除完整 URL（http(s)、ws(s) 等 → 非 filesystem path）
  if (/^(?:https?|wss?):\/\//i.test(t)) return false;
  // 排除 HTTP URL 路由路径（/api/registers、/static/bundle.js 等 → 非 filesystem path）
  if (WEB_ROUTE_RE.test(t)) return false;
  // 排除相对路径 — 天然在 cwd 内，不存在越界风险
  if (/^\.\.[\\/]/.test(t) || /^\.[\\/]/.test(t)) return false;
  // 裸路径（无前导 /、无 Windows 盘符）→ 项目相对路径（如 src/components/Gallery）
  if (!/^[\\/]/.test(t) && !/^[A-Za-z]:[\\/]/.test(t)) return false;
  // 排除 /dev/null 等系统设备
  if (/^\/dev\/(null|stdout|stderr)$/.test(t)) return false;
  // 排除系统路径（/tmp、/var/tmp、os.tmpdir()、/usr/bin/git 等）——
  // 临时文件写入或调用系统命令不属于 scope 越界
  if (isSystemPath(t)) return false;
  return true;
}

/**
 * 抽出文本里疑似文件路径的 token（含 '/'，用于 scope 校验）；排除 shell 重定向、相对路径与 HTTP URL 路径。
 * @param {string} [text]
 * @param {object} [opts]
 * @param {boolean} [opts.includeRedirectTargets] 默认 false：跳过重定向目标（Plan 兼容，见
 *        plan-agent-selection.test.mjs 锁定）；执行面 P1-A 越界校验需把 `> /abs/path`、`2>/abs/path`
 *        的重定向目标也纳入，传 true。
 * @returns {string[]}
 */
function commandPathTokens(text, opts) {
  if (!text) return [];
  const includeRedirectTargets = !!(opts && opts.includeRedirectTargets);
  // P2.8 修复：剥离 heredoc 块（<< 'EOF' ... EOF）——内容是被写入文件的数据/代码，
  // 其中的字符串字面量（如 app.get('/protected')）不是文件系统路径，不应参与 scope 校验
  const heredocStripped = String(text).replace(/<<\s*['"]?([A-Za-z_][\w-]*)['"]?[\s\S]*?^([ \t]*)\1[ \t]*$/gm, ' ');
  const tokens = heredocStripped.split(/[\s"'`|;]+/);
  const result = [];
  let prevWasRedir = false;
  for (const t of tokens) {
    if (!t) { prevWasRedir = false; continue; }
    // 跳过重定向操作符本身（> >> < 2> 等）
    if (REDIR_RE.test(t)) { prevWasRedir = true; continue; }
    // 合并型重定向（2>/dev/null, >/tmp/out, </path 等）
    if (COMBINED_REDIR.test(t)) {
      const m = t.match(/^[0-9&]?>+|^<(?=\/)/);
      const cand = m ? t.slice(m[0].length) : t;
      if (!includeRedirectTargets) { prevWasRedir = false; continue; }
      prevWasRedir = false;
      if (isPathToken(cand)) result.push(cand);
      continue;
    }
    // 普通重定向目标（前一个 token 是 > 等）：默认跳过（Plan 兼容）；
    // 执行面 P1-A 需校验，则当作路径 token 处理。
    if (prevWasRedir) {
      prevWasRedir = false;
      if (!includeRedirectTargets) continue;
    }
    if (isPathToken(t)) result.push(t);
  }
  return result;
}

module.exports = { isSystemPath, commandPathTokens };
