/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * Hesigit 日志核心（黑匣子）。
 *
 * 极简 API：
 *   const hesigit = require('lib/hesigit/logger');
 *   hesigit.log('terminal.command', { cwd, cmd }, { taskId, actor: 'user' });
 *   hesigit.captureError(err, { source: 'server' });
 *
 * 设计：
 *  - 受 HESIGIT_ENABLED 开关控制（默认开），关闭时所有调用 no-op。
 *  - 所有异常被吞掉，绝不阻断宿主逻辑。
 *  - taskId 推断：显式 taskId > sessionId 派生 > 当日 ambient 兜底（不丢事件）。
 *  - 敏感字段自动脱敏；大文本字段自动 offload 到 side-file（存 ref）。
 */

const crypto = require('crypto');
const store = require('./store');

// 需在键值层脱敏的字段名
const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|passwd|authorization|auth|credential|cookie)/i;
// 形如 key="xxx" / key: 'xxx' 的值脱敏
const SECRET_VAL_RE = /((?:api[_-]?key|token|secret|password|passwd|authorization|auth|credential)["']?\s*[:=]\s*["']?)([A-Za-z0-9_\-./+]{6,})/gi;

// 落 side-file 的大文本字段
const OFFLOAD_FIELDS = ['stdout', 'stderr', 'output', 'prompt', 'completion', 'text', 'body', 'diff', 'content'];
const OFFLOAD_THRESHOLD = 2 * 1024; // 2KB 以上 offload

function redactSecrets(str) {
  if (typeof str !== 'string') return str;
  return str.replace(SECRET_VAL_RE, (m, p1, p2) => `${p1}${'*'.repeat(Math.min(p2.length, 16))}`);
}

function genId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
}

function taskIdFrom(opts) {
  if (opts && opts.taskId) return String(opts.taskId);
  if (opts && opts.sessionId) return `task_session_${opts.sessionId}`;
  const day = new Date().toISOString().slice(0, 10);
  return `task_ambient_${day}`;
}

/**
 * 记录一条结构化事件。
 * @param {string} type - 事件类型，如 terminal.command / agent.turn / tool.call / error ...
 * @param {object} [payload]
 * @param {object} [opts] { taskId, sessionId, actor, parentId }
 * @returns {string|null} 事件 id
 */
function log(type, payload = {}, opts = {}) {
  if (!store.enabled()) return null;
  let p;
  try {
    p = payload && typeof payload === 'object' ? { ...payload } : { value: payload };
    const taskId = store.safeName(taskIdFrom(opts));

    // 1) 键值层脱敏
    for (const k of Object.keys(p)) {
      if (SECRET_KEY_RE.test(k) && typeof p[k] === 'string') p[k] = '***REDACTED***';
    }
    // 2) 大文本 offload 到 side-file（事件体仅存 ref）
    for (const f of OFFLOAD_FIELDS) {
      if (typeof p[f] === 'string') {
        if (p[f].length > OFFLOAD_THRESHOLD) {
          const ref = store.writeSideFile(taskId, `${genId('evt')}.${f}.txt`, p[f]);
          p[f] = ref ? { ref } : p[f].slice(0, OFFLOAD_THRESHOLD);
        } else {
          p[f] = redactSecrets(p[f]);
        }
      }
    }

    const evt = {
      id: genId('evt'),
      ts: new Date().toISOString(),
      taskId,
      type,
      actor: (opts && opts.actor) || 'system',
      parentId: (opts && opts.parentId) || null,
      payload: p,
    };
    store.appendEvent(taskId, evt);
    return evt.id;
  } catch {
    return null;
  }
}

/** 记录一次错误（全局错误捕获用）。err 可为 Error 或字符串。 */
function captureError(err, opts = {}) {
  if (!store.enabled()) return null;
  const message = err && err.message ? err.message : String(err);
  const stack = err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n') : undefined;
  return log('error', { message, stack, status: err && err.statusCode, source: opts.source }, { ...opts, actor: opts.actor || 'system' });
}

/** 便捷：记录一次 warning。 */
function warn(type, payload, opts) {
  return log(type, payload, opts);
}

module.exports = { log, captureError, warn, taskIdFrom, redactSecrets, OFFLOAD_FIELDS };
