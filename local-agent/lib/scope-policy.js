/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Local Agent Scope Policy — 员工机本地的三档权限执行（自包含）
//
// 决策点：与服务端 lib/permission-tier.js 的 scope/exec 判定逐字节对齐，
// 但独立成文件避免代理分发时携带整套服务端依赖。代理不信任服务端下发的
// 越权指令——它只用「自己配置文件里的 mode/denyList/workspace」做执行边界，
// 服务端只在 userId 维度做路由，不能替员工机器放宽权限。
//
// 2026-08-16 Phase 4 G4 说明：下方 normPath/isAnchoredPattern/globToRegExp/
// matchDenyPath/matchDenyCommand 为服务端 lib/utils/path-utils.js 的
// 【vendor 副本】。因本文件自包含分发约束（员工机仅装 local-agent 包，
// 只依赖 ws），此处【不得】改为 require 服务端 lib/。若需同步修改路径
// 匹配语义，必须同时更新两处，保持逐行一致；规范实现以服务端
// lib/utils/path-utils.js 为准。
//
// 三档（与截图一致）：
//   default —— 默认（保守）：限制在 workspace 内
//   deny    —— 禁用区域：默认放行，仅拦员工划定的禁区
//   open    —— 开放所有能力：员工自己的机器全权（仍保留不可卸硬核心）
//
// 不可卸硬核心（任何档位强制生效）：云元数据 / 链路本地端点路径永远拒绝写。
// ============================================================
'use strict';

const path = require('path');

const TIER_IDS = ['default', 'deny', 'open'];

function normalizeTier(mode) {
  const m = String(mode || '').trim().toLowerCase();
  return TIER_IDS.includes(m) ? m : 'default';
}

// ── 禁区匹配（与服务端 normPath 一致）──
function normPath(p) {
  if (!p) return '';
  let s = String(p).replace(/\\/g, '/').trim();
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s)) s = s.replace(/\/+$/, '');
  return s.toLowerCase();
}

function isAnchoredPattern(p) {
  return p.startsWith('/') || /^[a-z]:\//.test(p);
}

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

/** 员工机本地的命令黑名单（保守/禁用区域档启用）。员工机器全权时放行。 */
const LOCAL_BLOCKED_COMMANDS = [
  // 云元数据 / 链路本地端点（不可卸硬核心）
  'curl http://169.254.169.254',
  'curl http://[fd00:',
  'wget http://169.254.169.254',
  'invoke-webrequest http://169.254.169.254',
];

/**
 * 终端/工具执行作用域判定（纯函数，供代理消费）。
 * @param {object} cfg { mode, workspace, denyPaths, denyCommands }
 * @param {object} opts { command, cwd }
 * @returns {{allowed:boolean, reason?:string, resolvedCwd:string}}
 */
function execScopeDecision(cfg, opts = {}) {
  const mode = normalizeTier(cfg && cfg.mode);
  const workspace = path.resolve((cfg && cfg.workspace) || process.cwd());
  const rawCwd = (opts && opts.cwd) || '';
  const resolvedCwd = rawCwd ? path.resolve(workspace, rawCwd) : workspace;

  // 不可卸硬核心：云元数据/链路本地端点命令永远拒绝执行
  const cloudHit = matchDenyCommand(opts && opts.command || '', LOCAL_BLOCKED_COMMANDS);
  if (cloudHit) {
    return { allowed: false, reason: `命中本地硬核心禁区（云元数据端点）: ${cloudHit}`, resolvedCwd };
  }

  if (mode === 'open') return { allowed: true, resolvedCwd };

  if (mode === 'deny') {
    const denyPaths = (cfg && cfg.denyPaths) || [];
    if (denyPaths.length) {
      const hitCwd = matchDenyPath(resolvedCwd, denyPaths, workspace);
      if (hitCwd) return { allowed: false, reason: `命中员工禁区（禁用区域档）: ${hitCwd}`, resolvedCwd };
      // 命令中的绝对路径 token
      const tokens = String(opts && opts.command || '').split(/[\s"'|;`&<>]+/).filter(Boolean);
      const absRe = /^(?:[A-Za-z]:[\\/]|[\\/](?:usr|etc|var|home|tmp|Users|Desktop|Documents|opt|root|srv|mnt|data)[\\/])/;
      for (const tok of tokens) {
        if (!absRe.test(tok)) continue;
        const resolved = path.isAbsolute(tok) ? tok : path.resolve(workspace, tok);
        const hit = matchDenyPath(resolved, denyPaths, workspace);
        if (hit) return { allowed: false, reason: `命中员工禁区（禁用区域档）: ${hit}`, resolvedCwd };
      }
    }
    const cmdHit = matchDenyCommand(opts && opts.command || '', (cfg && cfg.denyCommands) || []);
    if (cmdHit) return { allowed: false, reason: `命中员工禁区命令（禁用区域档）: ${cmdHit}`, resolvedCwd };
    return { allowed: true, resolvedCwd };
  }

  // default（workspace）：限制在 workspace 内
  if (resolvedCwd !== workspace && !resolvedCwd.startsWith(workspace + path.sep)) {
    return {
      allowed: false,
      reason: `路径越界：执行目录 ${resolvedCwd} 超出本地工作区 ${workspace}（切到禁用区域档 / 开放档放开）`,
      resolvedCwd,
    };
  }
  return { allowed: true, resolvedCwd };
}

/**
 * 文件读写作用域判定（与 execScopeDecision 共用档位语义）。
 * @param {object} cfg
 * @param {string} targetPath
 * @returns {{allowed:boolean, reason?:string, absPath:string}}
 */
function fileScopeDecision(cfg, targetPath) {
  const mode = normalizeTier(cfg && cfg.mode);
  const workspace = path.resolve((cfg && cfg.workspace) || process.cwd());
  let abs = String(targetPath || '');
  try { abs = path.isAbsolute(abs) ? abs : path.resolve(workspace, abs); } catch { /* keep */ }

  if (mode === 'open') return { allowed: true, absPath: abs };

  if (mode === 'deny') {
    const denyPaths = (cfg && cfg.denyPaths) || [];
    const hit = denyPaths.length ? matchDenyPath(abs, denyPaths, workspace) : null;
    if (hit) return { allowed: false, reason: `命中员工禁区（禁用区域档）: ${hit}`, absPath: abs };
    return { allowed: true, absPath: abs };
  }

  // default（workspace）
  if (abs !== workspace && !abs.startsWith(workspace + path.sep)) {
    return { allowed: false, reason: `路径越界：文件 ${abs} 超出本地工作区 ${workspace}`, absPath: abs };
  }
  return { allowed: true, absPath: abs };
}

module.exports = {
  TIER_IDS,
  normalizeTier,
  execScopeDecision,
  fileScopeDecision,
  matchDenyPath,
  matchDenyCommand,
  normPath,
};
