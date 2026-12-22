/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// LLM Provider 限流探测与状态机
//
// 每次 HTTP 响应后记录响应头中的限流信号：
//   - 429 + Retry-After              → 硬限流
//   - x-ratelimit-remaining-* = 0   → 硬限流
//   - x-ratelimit-reset-*           → 计算解除时间
//   - ECONNRESET/EPIPE 等中途断连   → 软限流（指数退避）
//
// 开关: HESI_QUOTA_DETECT=off 时禁用（保留当前行为）
// ============================================================
'use strict';

const { getAllDefs } = require('./provider-config');

const ENABLED = process.env.HESI_QUOTA_DETECT !== 'off';

/** @type {Map<string, { throttled: boolean, resetAt: number, reason: string, hitCount: number }>} */
const stateByProvider = new Map();

// 当前对话正在使用的 provider + model（基础信息，与限流开关无关，始终记录）
/** @type {{ providerId: string, model: string }} */
const _active = { providerId: '', model: '' };

// 最近一次请求上下文规模（Hesi 本地估算，不依赖服务端探测）
/** @type {{ msgCount: number, tokenCount: number, updatedAt: number }} */
let _context = { msgCount: 0, tokenCount: 0, updatedAt: 0 };

const SOFT_BASE_MS = 2000;
const SOFT_MAX_MS = 60000;
const SOFT_JITTER_MS = 500;

/**
 * 从响应头解析限流信息
 * @param {number} status
 * @param {Headers} headers
 * @returns {{ throttled: boolean, resetAt: number, reason: string }}
 */
function parseHeaders(status, headers) {
  const now = Date.now();
  const retryAfter = headers.get('retry-after') || headers.get('Retry-After');

  if (status === 429 && retryAfter) {
    const sec = parseInt(retryAfter, 10);
    if (!Number.isNaN(sec)) {
      return { throttled: true, resetAt: now + sec * 1000, reason: `429 Retry-After ${sec}s` };
    }
    // 也可能是 HTTP-date 字符串
    const d = Date.parse(retryAfter);
    if (!Number.isNaN(d)) {
      return { throttled: true, resetAt: d, reason: `429 Retry-After ${retryAfter}` };
    }
  }

  if (status === 429) {
    return { throttled: true, resetAt: now + 30000, reason: '429 no Retry-After (default 30s)' };
  }

  const remReq = headers.get('x-ratelimit-remaining-requests') || headers.get('x-ratelimit-remaining-tokens');
  if (remReq !== null && remReq !== undefined && parseFloat(String(remReq)) <= 0) {
    const resetReq = headers.get('x-ratelimit-reset-requests') || headers.get('x-ratelimit-reset-tokens');
    let resetAt = now + 60000;
    if (resetReq) {
      const v = parseFloat(String(resetReq));
      if (!Number.isNaN(v)) {
        // 兼容秒（相对）或毫秒时间戳（绝对）：若数值小于一年秒数则视为相对秒
        resetAt = v < 1e10 ? now + v * 1000 : v;
      } else {
        const d = Date.parse(resetReq);
        if (!Number.isNaN(d)) resetAt = d;
      }
    }
    return { throttled: true, resetAt, reason: `ratelimit-remaining ${remReq}` };
  }

  return { throttled: false, resetAt: 0, reason: '' };
}

/**
 * 记录一次响应
 * @param {string} providerId
 * @param {number} status
 * @param {Headers} [headers]
 */
function recordResponse(providerId, status, headers) {
  if (!ENABLED) return;
  if (!providerId) return;
  if (!headers) {
    if (status === 429) {
      const s = stateByProvider.get(providerId) || { throttled: false, resetAt: 0, reason: '', hitCount: 0 };
      s.throttled = true;
      s.resetAt = Date.now() + 30000;
      s.reason = '429 no headers (default 30s)';
      s.hitCount = (s.hitCount || 0) + 1;
      stateByProvider.set(providerId, s);
    }
    return;
  }

  const info = parseHeaders(status, headers);
  const s = stateByProvider.get(providerId) || { throttled: false, resetAt: 0, reason: '', hitCount: 0 };

  if (info.throttled) {
    s.throttled = true;
    s.resetAt = Math.max(s.resetAt, info.resetAt);
    s.reason = info.reason;
    s.hitCount = (s.hitCount || 0) + 1;
  } else {
    // 200/非限流响应不解限，让自然过期；但状态重置 resetAt 以免长期误判
    s.resetAt = Math.min(s.resetAt || Date.now(), Date.now() + 300000);
    s.reason = s.reason || 'ok';
  }
  stateByProvider.set(providerId, s);
}

/**
 * 记录一次中途断连/软限流
 * @param {string} providerId
 * @param {string} [reason]
 */
function recordSoftThrottle(providerId, reason = 'connection-reset') {
  if (!ENABLED) return;
  if (!providerId) return;
  const s = stateByProvider.get(providerId) || { throttled: false, resetAt: 0, reason: '', hitCount: 0 };
  const hit = (s.hitCount || 0) + 1;
  const jitter = Math.floor(Math.random() * SOFT_JITTER_MS);
  const backoff = Math.min(SOFT_BASE_MS * Math.pow(2, hit - 1), SOFT_MAX_MS) + jitter;
  s.throttled = true;
  s.resetAt = Date.now() + backoff;
  s.reason = `${reason} (backoff ${Math.round(backoff / 1000)}s)`;
  s.hitCount = hit;
  stateByProvider.set(providerId, s);
}

/**
 * provider 当前是否处于限流/退避中
 * @param {string} providerId
 * @returns {boolean}
 */
function isThrottled(providerId) {
  if (!ENABLED) return false;
  const s = stateByProvider.get(providerId);
  if (!s) return false;
  if (!s.throttled) return false;
  if (Date.now() >= s.resetAt) {
    // 自然过期：解除
    s.throttled = false;
    s.hitCount = 0;
    s.reason = '';
    return false;
  }
  return true;
}

/**
 * provider 限流解除时间戳（0 表示不限流）
 * @param {string} providerId
 * @returns {number}
 */
function getThrottleUntil(providerId) {
  if (!isThrottled(providerId)) return 0;
  const s = stateByProvider.get(providerId);
  return s ? s.resetAt : 0;
}

/**
 * 获取全部限流状态（供 UI/调试）
 * @returns {Array<{ providerId: string, name: string, throttled: boolean, resetAt: number, resetInSec: number, reason: string, hitCount: number }>}
 */
function getAllStates() {
  const now = Date.now();
  const out = [];
  for (const def of getAllDefs()) {
    const s = stateByProvider.get(def.id);
    if (s && s.throttled && now < s.resetAt) {
      out.push({
        providerId: def.id,
        name: def.name || def.id,
        throttled: true,
        resetAt: s.resetAt,
        resetInSec: Math.max(0, Math.ceil((s.resetAt - now) / 1000)),
        reason: s.reason,
        hitCount: s.hitCount || 0,
      });
    } else {
      out.push({
        providerId: def.id,
        name: def.name || def.id,
        throttled: false,
        resetAt: 0,
        resetInSec: 0,
        reason: s ? s.reason : '',
        hitCount: s ? s.hitCount || 0 : 0,
      });
    }
  }
  return out;
}

/**
 * 清除某 provider 限流状态（手动/测试）
 * @param {string} [providerId]
 */
function clearState(providerId) {
  if (providerId) stateByProvider.delete(providerId);
  else stateByProvider.clear();
}

/**
 * 记录当前对话使用的 provider + model（基础信息，与限流开关无关）。
 * @param {string} providerId
 * @param {string} [model]
 */
function setActiveProvider(providerId, model) {
  if (!providerId) return;
  _active.providerId = providerId;
  if (model) _active.model = String(model);
}

/** @returns {{ providerId: string, model: string }} */
function getActiveProvider() {
  return { providerId: _active.providerId, model: _active.model };
}

/**
 * 记录最近一次请求的上下文规模（Hesi 本地估算）。
 * @param {number} msgCount  消息条数
 * @param {number} tokenCount  估算 token 数
 */
function setActiveContext(msgCount, tokenCount) {
  _context = { msgCount: msgCount | 0, tokenCount: tokenCount | 0, updatedAt: Date.now() };
}

/** @returns {{ msgCount: number, tokenCount: number, updatedAt: number }} */
function getActiveContext() {
  return { ..._context };
}

module.exports = {
  ENABLED,
  recordResponse,
  recordSoftThrottle,
  isThrottled,
  getThrottleUntil,
  getAllStates,
  clearState,
  setActiveProvider,
  getActiveProvider,
  setActiveContext,
  getActiveContext,
};
