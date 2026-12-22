/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Data contracts for the memory subsystem: message normalization, stable id
// generation, token estimation, and session-title derivation.
// No I/O here — pure functions so it is trivially unit-testable.
'use strict';

const crypto = require('crypto');

const VALID_ROLES = new Set(['user', 'assistant', 'tool', 'system']);

// Rough token estimate that mirrors routes/chat/utils.js single-sentence rule
// (len/2). Kept local to lib/memory to avoid a cross-layer dependency on routes.
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 2);
}

// Stable message id. Frontend is expected to attach one; this is the backend
// fallback so append() can dedupe deterministically.
function createMessageId() {
  return `m_${  Date.now().toString(36)  }_${  crypto.randomBytes(4).toString('hex')}`;
}

function createSessionId() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `s_${  ymd  }_${  crypto.randomBytes(4).toString('hex')}`;
}

// 附件元数据白名单字段。仅保留 injectAttachments（routes/chat/attachments.js）
// 需要的字段；其余（如 base64 内容、任意自定义字段）一律剔除，防会话文件膨胀/污染。
const ATTACH_FIELD_KEYS = ['kind', 'name', 'mime', 'size'];

// 站内上传 URL 前缀白名单：仅接受相对路径，拒绝 blob:/https:/data: 等外部引用。
const ATTACH_URL_PREFIXES = ['/api/uploads/', '/uploads/'];

// 单条消息最多保留的附件数（防止超长 attachments 数组撑爆会话文件）。
const MAX_ATTACHMENTS_PER_MSG = 20;

// Normalize an attachment entry into the stored shape (field whitelist + URL
// allowlist). Returns null for entries that fail validation.
function normalizeAttachment(a) {
  if (!a || typeof a !== 'object') return null;
  const url = typeof a.url === 'string' ? a.url : '';
  const okUrl = ATTACH_URL_PREFIXES.some((p) => url.startsWith(p));
  if (!okUrl) return null; // 只透传站内上传 URL
  const out = { url };
  for (const k of ATTACH_FIELD_KEYS) {
    const v = a[k];
    if (k === 'size') {
      if (Number.isFinite(v) && v >= 0) out.size = v;
    } else if (typeof v === 'string' && v) {
      out[k] = v;
    }
  }
  return out;
}

// Normalize a message's attachments array. Returns undefined when there is
// nothing valid (keeps the stored shape free of empty arrays).
function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  const out = [];
  for (const a of attachments) {
    const n = normalizeAttachment(a);
    if (n) out.push(n);
    if (out.length >= MAX_ATTACHMENTS_PER_MSG) break;
  }
  return out.length ? out : undefined;
}

// Normalize an inbound message into the stored shape. Preserves an existing id
// (idempotent append relies on it). Derives tokens when missing.
// 透传 attachments（2026-08-06）：此前白名单剥掉该字段，附件元数据在会话历史
// 流转中丢失——用户消息入库后刷新/切会话/回滚恢复的消息无 attachments，
// 后续轮次的 injectAttachments 读不到历史附件，模型「查得到上传、看不到内容」。
function normalizeMessage(msg) {
  if (!msg || typeof msg !== 'object') {
    return { id: createMessageId(), role: 'user', content: '', ts: Date.now(), tokens: 0 };
  }
  const role = VALID_ROLES.has(msg.role) ? msg.role : 'user';
  const content = typeof msg.content === 'string' ? msg.content : (msg.content == null ? '' : String(msg.content));
  const id = typeof msg.id === 'string' && msg.id ? msg.id : createMessageId();
  const ts = Number.isFinite(msg.ts) ? msg.ts : Date.now();
  const tokens = Number.isFinite(msg.tokens) && msg.tokens > 0 ? msg.tokens : estimateTokens(content);
  // 允许透传 seq（回滚改良：服务端在 append 时给新 assistant 消息打 seq；
  // 既有消息也会带 seq，这里原样保留）。
  const seq = Number.isInteger(msg.seq) ? msg.seq : undefined;
  const attachments = normalizeAttachments(msg.attachments);
  return { id, role, content, ts, tokens, ...(seq != null ? { seq } : {}), ...(attachments ? { attachments } : {}) };
}

function isValidRole(role) {
  return VALID_ROLES.has(role);
}

// Derive a short session title from the first user message (first ~20 chars).
function titleFromFirstMessage(messages) {
  const first = Array.isArray(messages) ? messages.find((m) => m && m.role === 'user') : null;
  const src = (first && (first.content || '')) || '';
  const clean = src.replace(/\s+/g, ' ').trim();
  if (!clean) return '新会话';
  return clean.length > 20 ? `${clean.slice(0, 20)  }…` : clean;
}

module.exports = {
  VALID_ROLES,
  estimateTokens,
  createMessageId,
  createSessionId,
  normalizeMessage,
  isValidRole,
  titleFromFirstMessage,
};
