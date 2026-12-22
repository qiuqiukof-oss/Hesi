/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Unified Audit Bus (A2)
//
// Single append-only JSONL sink for every security-relevant event:
//   login / logout / pty_command / mcp_tool / agent_discuss /
//   file_upload / config_change / tool_call / resource_read
//
// Supersedes mcp/security/audit.js (which now delegates here) so the
// audit trail covers the core terminal layer, not just the MCP layer.
// ============================================================
const fs = require('fs');
const path = require('path');
const { AUDIT_LOG, AUTH_MODE } = require('./config');
const bus = require('./event-bus');

// 护栏：审计日志无限增长会拖慢查询并占盘。超过体积上限时按目标体积裁剪。
// 自检三.1：上限 env 可配（默认 5MB），企业合规可按需调大。
const MAX_AUDIT_BYTES = Number(process.env.HESI_AUDIT_MAX_BYTES) || 5 * 1024 * 1024;

const SENSITIVE = [
  'token', 'password', 'secret', 'key', 'auth', 'credential', 'session',
  'api_key', 'apikey', 'privatekey', 'bearer',
];

function sanitize(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE.some((s) => k.toLowerCase().includes(s))) out[k] = '[REDACTED]';
    else if (typeof v === 'string' && v.length > 200) out[k] = `${v.slice(0, 200)}... [truncated]`;
    else out[k] = v;
  }
  return out;
}

function ensureDir() {
  try {
    const dir = path.dirname(AUDIT_LOG);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch { /* ignore */ }
}

// Async batched writer — never block the request path.
const _queue = [];
let _writing = false;

function flush() {
  if (_writing || _queue.length === 0) return;
  _writing = true;
  const batch = _queue.splice(0, _queue.length);
  const text = `${batch.map((l) => JSON.stringify(l)).join('\n')}\n`;
  ensureDir();
  fs.appendFile(AUDIT_LOG, text, 'utf-8', (err) => {
    if (err) console.error('[Audit] write failed:', err.message);
    _writing = false;
    if (_queue.length) flush();
    else maybeRotate();
  });
}

// 体积超限时按"目标体积"保留最近 N 行（而非仅按行数），确保真正缩小。
function maybeRotate() {
  try {
    if (!fs.existsSync(AUDIT_LOG)) return;
    const { size } = fs.statSync(AUDIT_LOG);
    if (size <= MAX_AUDIT_BYTES) return;
    const content = fs.readFileSync(AUDIT_LOG, 'utf-8');
    const lines = content.split('\n').filter(Boolean);
    const target = Math.floor(MAX_AUDIT_BYTES * 0.8); // 收缩到 80% 上限
    const avg = size / Math.max(1, lines.length);
    const keepN = Math.max(1, Math.floor(target / avg));
    const keep = lines.slice(-keepN);
    fs.writeFileSync(AUDIT_LOG, `${keep.join('\n')}\n`, 'utf-8');
    console.error(`[AUDIT] rotated (was ${  (size / 1024 / 1024).toFixed(1)  }MB, kept ${keep.length} lines)`);
  } catch (e) {
    console.error('[AUDIT] rotate failed:', e.message);
  }
}

function log(entry) {
  const rec = { t: new Date().toISOString(), ...entry };
  if (rec.params) rec.params = sanitize(rec.params);
  if (rec.meta) rec.meta = sanitize(rec.meta);
  if (rec.cmd && typeof rec.cmd === 'string' && rec.cmd.length > 500) rec.cmd = `${rec.cmd.slice(0, 500)  }... [truncated]`;
  console.error(`[AUDIT] ${(rec.type || 'event')} ${rec.action || ''}`.trim());
  bus.emit('audit:before-write', rec);
  _queue.push(rec);
  flush();
  return rec;
}

// ── Event helpers ──
const login = (user, meta) => log({ type: 'auth', action: 'login', user, meta });
const logout = (user, meta) => log({ type: 'auth', action: 'logout', user, meta });
const ptyCommand = (e) => log({ type: 'pty_command', user: e.user, session: e.session, cwd: e.cwd, cmd: e.cmd, policyResult: e.policyResult });
const mcpTool = (tool, params, result) => log({ type: 'mcp_tool', tool, params, result });
const agentDiscuss = (user, meta) => log({ type: 'agent_discuss', user, meta });
const fileUpload = (user, meta) => log({ type: 'file_upload', user, meta });
const configChange = (user, meta) => log({ type: 'config_change', user, meta });
const toolCall = (tool, params, result) => log({ type: 'tool_call', tool, params, result });
const resourceRead = (uri, result) => log({ type: 'resource_read', uri, result });
// L7 熔断审计：CLI Agent 通道命中破坏性/服务控制黑名单时记录（打usp + 留痕，配合启动即拒绝）。
const agentModifyAttempt = (e) => log({
  type: 'agent_global_modify_attempt',
  user: e.user, agentId: e.agentId, command: e.command,
  reason: e.reason, rule: e.rule, channel: e.channel,
});
// Read-access audit ("谁看了什么"): logs a user reading a business resource.
// 仅企业模式记录——本地单用户模式下"谁看了什么"是噪声，且 RBAC 本就不生效。
const read = (user, resource, id) => {
  if (AUTH_MODE !== 'enterprise') return null;
  return log({ type: 'resource_read', user, resource, id });
};

// ── Query / export ──
function query({ type, user, since, limit } = {}) {
  let lines = [];
  try {
    if (!fs.existsSync(AUDIT_LOG)) return [];
    const content = fs.readFileSync(AUDIT_LOG, 'utf-8');
    lines = content.split('\n')
      .filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
  if (type) lines = lines.filter((l) => l.type === type);
  if (user) lines = lines.filter((l) => l.user === user);
  if (since) lines = lines.filter((l) => new Date(l.t) >= new Date(since));
  lines.reverse(); // newest first
  if (limit && limit > 0) lines = lines.slice(0, limit);
  return lines;
}

function exportCsv({ type, since } = {}) {
  const rows = query({ type, since });
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = 'timestamp,type,action,user,detail';
  if (!rows.length) return `${header  }\n`;
  const body = rows.map((r) => [
    r.t,
    r.type,
    r.action || '',
    r.user || '',
    JSON.stringify(r.params || r.meta || r.cmd || r.tool || '').slice(0, 200),
  ].map(esc).join(','));
  return [header, ...body].join('\n');
}

module.exports = {
  AUDIT_LOG,
  sanitize,
  log, login, logout, ptyCommand, mcpTool, agentDiscuss, fileUpload,
  configChange, toolCall, resourceRead, read, query, exportCsv,
  agentModifyAttempt,
};
