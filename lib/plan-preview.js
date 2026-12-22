/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 执行前预览（Phase 2「好用」）
//
// 审批卡片过去只给一行命令。用户要判断"这条能不能放行"，得自己在脑子里
// 模拟一遍：它会动哪个文件？那文件现在多大？仓库里已经有多少改动没提交？
// 大多数人不会去想，于是审批退化成无脑点"通过"。
//
// 本模块在**不执行用户命令**的前提下，把这些事实先摆出来：
//   · 命令会碰哪些文件（重定向 / rm / mv / cp / sed -i 的目标）
//   · 这些文件现在存不存在、多大 —— 「将覆盖一个 12KB 的已有文件」很能叫醒人
//   · 仓库当前的 git diff --stat（只读，说明这一步之前已积累了多少改动）
//   · 网络类命令会连哪个 host
//
// 硬约束：只跑只读的 git 命令，全部带超时；任何失败都静默降级为"没有预览"，
// 绝不能让预览拖垮或阻断执行主流程。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const GIT_TIMEOUT_MS = 1500;
const MAX_TARGETS = 8;

// ── 目标文件抽取 ──────────────────────────────────────────────
// 只做保守的词法抽取。抽不出来就不显示，不猜。

const REDIRECT_RE = /(?:^|\s)>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s|&<>]+))/g;
const FILE_CMD_RE = /\b(?:rm|del|unlink|mv|move|cp|copy|touch|tee|mkdir)\b((?:\s+(?!-)[^\s|&<>]+)+)/gi;
const SED_INPLACE_RE = /\bsed\s+-i\S*\s+(?:'[^']*'|"[^"]*"|\S+)\s+([^\s|&<>]+)/gi;

function extractTargets(action) {
  if (typeof action !== 'string' || !action) return [];
  const out = [];
  const push = (v) => {
    const t = String(v || '').trim().replace(/^["']|["']$/g, '');
    if (t && !t.startsWith('-') && !out.includes(t)) out.push(t);
  };

  let m;
  while ((m = REDIRECT_RE.exec(action)) !== null) push(m[1] || m[2] || m[3]);
  while ((m = SED_INPLACE_RE.exec(action)) !== null) push(m[1]);
  while ((m = FILE_CMD_RE.exec(action)) !== null) {
    for (const tok of m[1].trim().split(/\s+/)) push(tok);
  }
  // 正则带 /g，复用前必须复位 lastIndex，否则下次调用会从半路开始匹配
  REDIRECT_RE.lastIndex = 0; SED_INPLACE_RE.lastIndex = 0; FILE_CMD_RE.lastIndex = 0;
  return out.slice(0, MAX_TARGETS);
}

function describeTarget(target, cwd) {
  const abs = path.isAbsolute(target) ? target : path.join(cwd || process.cwd(), target);
  try {
    const st = fs.statSync(abs);
    if (st.isDirectory()) return { path: target, exists: true, kind: 'dir' };
    return { path: target, exists: true, kind: 'file', size: st.size };
  } catch {
    return { path: target, exists: false, kind: 'new' };
  }
}

// ── git 只读探针 ──────────────────────────────────────────────

function gitReadOnly(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd, timeout: GIT_TIMEOUT_MS, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    }).trim();
  } catch { return null; }
}

function gitContext(cwd) {
  if (!cwd) return null;
  const inRepo = gitReadOnly(['rev-parse', '--is-inside-work-tree'], cwd);
  if (inRepo !== 'true') return null;
  const stat = gitReadOnly(['diff', '--stat', '--no-color'], cwd);
  const branch = gitReadOnly(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const staged = gitReadOnly(['diff', '--cached', '--name-only'], cwd);
  return {
    branch: branch || null,
    dirty: !!(stat && stat.length),
    diffStat: stat ? stat.split('\n').slice(-1)[0] : null, // 末行是汇总
    stagedCount: staged ? staged.split('\n').filter(Boolean).length : 0,
  };
}

// ── 网络目标抽取 ──────────────────────────────────────────────

function extractHosts(action) {
  if (typeof action !== 'string') return [];
  const hosts = [];
  const re = /https?:\/\/([^/\s'"]+)/gi;
  let m;
  while ((m = re.exec(action)) !== null) if (!hosts.includes(m[1])) hosts.push(m[1]);
  return hosts.slice(0, 4);
}

/**
 * 构建一个步骤的执行前预览。永远不会抛异常。
 *
 * @param {object} step
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {string} [opts.riskLevel] 由 plan-risk 判定，决定要不要做 git 探针
 * @returns {{cwd:string|null, targets:Array, hosts:string[], git:object|null, lines:string[]}}
 */
function buildStepPreview(step, opts = {}) {
  const cwd = opts.cwd || null;
  const action = (step && step.action) || '';
  const empty = { cwd, targets: [], hosts: [], git: null, lines: [] };
  try {
    const targets = extractTargets(action).map((t) => describeTarget(t, cwd));
    const hosts = extractHosts(action);
    // 只读步骤不值得为它 fork 三次 git —— 预览要快，别把审批卡片拖成加载中。
    const git = opts.riskLevel && opts.riskLevel !== 'read' ? gitContext(cwd) : null;

    const lines = [];
    for (const t of targets) {
      if (!t.exists) lines.push(`新建 ${t.path}`);
      else if (t.kind === 'dir') lines.push(`目录 ${t.path}（已存在）`);
      else lines.push(`覆盖/修改 ${t.path}（现有 ${formatSize(t.size)}）`);
    }
    if (hosts.length) lines.push(`将访问：${hosts.join('、')}`);
    if (git) {
      const bits = [`分支 ${git.branch || '?'}`];
      if (git.dirty) bits.push(`工作区有未提交改动（${git.diffStat || '若干'}）`);
      else bits.push('工作区干净');
      if (git.stagedCount) bits.push(`已暂存 ${git.stagedCount} 个文件`);
      lines.push(bits.join('，'));
    }
    return { cwd, targets, hosts, git, lines };
  } catch {
    return empty; // 预览失败不影响执行，静默降级
  }
}

function formatSize(n) {
  if (typeof n !== 'number') return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

module.exports = { buildStepPreview, extractTargets, extractHosts, formatSize, _gitContext: gitContext };
