/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 结果解析与失败分类（纯函数，无外部依赖）
//
// 从 run-plan.js 拆出（阶段 1，2026-08-06）：
// 原本混在 2093 行执行器里，无法独立单测。拆出后失败分类 /
// 错误行提取 / 验证解析 / 无进展早停签名均可逐条覆盖。
// ============================================================
'use strict';

/** 从圆桌 summary 文本里抽取 {kind,command,expect} JSON（容错：宽松匹配首个 JSON 块） */
function parseVerifyFromSummary(text) {
  if (!text) return null;
  const s = String(text);
  // 先尝试整段 JSON
  try {
    const o = JSON.parse(s.trim());
    if (o && o.kind) return normalizeVerify(o);
  } catch { /* not a bare JSON */ }
  // 再尝试抠出 ```json ... ``` 或 { ... }
  const m = s.match(/\{[\s\S]*?"kind"[\s\S]*?\}/);
  if (m) {
    try {
      const o = JSON.parse(m[0]);
      if (o && o.kind) return normalizeVerify(o);
    } catch { /* ignore */ }
  }
  return null;
}

function normalizeVerify(o) {
  return {
    kind: String(o.kind),
    command: typeof o.command === 'string' ? o.command : '',
    expect: typeof o.expect === 'string' ? o.expect : '',
  };
}

/**
 * C1：失败分类——retryable（可修订重试）vs fatal（执行层致命错误）。
 * 注意：'blocked'（运行时拦截 / forbidden / scope 越界）不归入 fatal——
 * 它是「可被 autoReplan 修订修复」的（如 LLM 修正 scope_paths / 去掉危险命令），
 * 故视为 retryable，由 maxRetries + 无进展早停防止死循环。fatal 仅保留给真正的
 * 执行层致命错误（权限 / 语法 / 逻辑），避免「假装修好」式无限重试。
 * @param {object} body  runOneAttempt 返回（含 results / reflection）
 * @returns {'retryable'|'fatal'}
 */
function classifyFailure(body) {
  const results = (body && body.results) || [];
  for (const r of results) {
    const st = r.status;
    const err = String(r.error || r.output || '');
    if (/permission denied|EACCES|EPERM/i.test(err)) return 'fatal';
    if (/syntax error|SyntaxError|TypeError|ReferenceError|Unexpected token/i.test(err)) return 'fatal';
    if (/command not found|not recognized as|ENOENT|No such file/i.test(err)) return 'retryable';
    if (/timeout|ETIMEDOUT|timed out|aborted/i.test(err)) return 'retryable';
    if (st === 'error' || st === 'failed') return 'retryable';
  }
  return 'retryable';
}

/** M4/C2：构造精简失败上下文（失败步骤 id + 错误 + 输出末尾），供 revisePlan 精准修复。 */
function buildFailureContext(body) {
  const results = (body && body.results) || [];
  const lines = [];
  for (const r of results) {
    if (r.status === 'error' || r.status === 'blocked' || r.status === 'failed') {
      const tail = String(r.output || r.error || '').trim().split('\n').slice(-8).join('\n');
      lines.push(`- 步骤 ${r.id || '?'} [${r.status}]: ${r.goal || ''}\n  错误/输出末尾: ${tail}`);
    }
  }
  return lines.join('\n') || '(无明确失败步骤，但整体未达 done)';
}

/** M4/C5：为「重试时间线」生成一句话失败摘要（供前端展示，不堆砌原始输出）。 */
// 真正有信息量的错误行特征（跨语言/跨工具的通用信号）
const ERR_SIGNAL_RE = /(\w*Error|Exception|Traceback)\b|Cannot find|ENOENT|EACCES|EADDRINUSE|no such file|not found|Permission denied|is not recognized|fatal:|failed|错误|失败|异常/i;
// 纯噪声行：Node 版本尾行、孤立括号/插入符、堆栈帧
const NOISE_LINE_RE = /^(Node\.js v[\d.]+|[{}()[\]^~]+|at\s.*)$/;

/**
 * 从命令输出里挑出最能说明「为什么失败」的几行。
 * 直接取尾部 N 行是错的：Node 的错误输出尾部恰好是 `}` / 空行 / `Node.js v22.x`，
 * 真正的 `Error: Cannot find module ...` 在中间，会被整段丢掉，前端只显示一堆噪声。
 * @param {string} raw
 * @returns {string}
 */
function pickErrorLines(raw) {
  const all = String(raw || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (!all.length) return '';
  const meaningful = all.filter((s) => !NOISE_LINE_RE.test(s));
  const hits = meaningful.filter((s) => ERR_SIGNAL_RE.test(s));
  // 全是噪声时宁可返回空串（前端只显示步骤名），也不要把 `}` / `Node.js v22.x` 当失败原因
  const picked = hits.length ? hits : meaningful.slice(-3);
  return picked.slice(0, 3).join(' ');
}

function summarizeAttemptReason(body) {
  const results = (body && body.results) || [];
  for (const r of results) {
    if (r.status === 'error' || r.status === 'blocked' || r.status === 'failed') {
      const tail = pickErrorLines(r.output || r.error || '');
      const head = `步骤 ${r.id || '?'}（${r.goal || ''}）${r.status}`;
      return tail ? `${head}：${tail.slice(0, 160)}` : head;
    }
  }
  return '整体未达 done（未识别到明确失败步骤）';
}

/** M4/C4：Plan 步骤结构签名，用于「无进展早停」判定（防修订死循环烧 token）。 */
function planStepSig(plan) {
  const steps = (plan && plan.steps) || [];
  return JSON.stringify(steps.map((s) => ({ goal: s.goal, action: s.action, type: s.type })));
}

module.exports = {
  parseVerifyFromSummary,
  normalizeVerify,
  classifyFailure,
  buildFailureContext,
  pickErrorLines,
  summarizeAttemptReason,
  planStepSig,
};
