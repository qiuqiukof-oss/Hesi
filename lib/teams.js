/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Team Workspaces (B2) — foundational data model + API surface
//
// Workspaces group users and own PTY sessions. Full cross-WS permission
// enforcement is incremental; this module provides the store, the API
// (create / list / members), and the ownership tagging used by the audit
// bus and (later) the terminal layer.
// ============================================================
const fs = require('fs');
const crypto = require('crypto');
const { ACCOUNTS_FILE, DATA_DIR } = require('./config');

function db() {
  let raw;
  try {
    raw = fs.existsSync(ACCOUNTS_FILE)
      ? JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf-8'))
      : { users: [], workspaces: [] };
  } catch { raw = { users: [], workspaces: [] }; }
  if (!Array.isArray(raw.workspaces)) raw.workspaces = [];
  return raw;
}

function save(raw) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(raw, null, 2), 'utf-8');
  } catch (e) { console.error('[teams] save failed:', e.message); }
}

function createWorkspace({ name, ownerId }) {
  if (!name) throw new Error('workspace name required');
  const raw = db();
  if (raw.workspaces.find((w) => w.name === name)) throw new Error('Workspace name exists');
  const ws = {
    id: crypto.randomUUID(),
    name,
    ownerId: ownerId || null,
    members: ownerId ? [ownerId] : [],
    createdAt: new Date().toISOString(),
  };
  raw.workspaces.push(ws);
  save(raw);
  return ws;
}

function getWorkspace(id) { return db().workspaces.find((w) => w.id === id) || null; }

function listWorkspacesForUser(userId) {
  if (!userId) return [];
  return db().workspaces.filter((w) => w.members.includes(userId));
}

function addMember(workspaceId, userId) {
  const raw = db();
  const w = raw.workspaces.find((x) => x.id === workspaceId);
  if (!w) throw new Error('Workspace not found');
  if (!w.members.includes(userId)) w.members.push(userId);
  save(raw);
  return w;
}

function removeMember(workspaceId, userId) {
  const raw = db();
  const w = raw.workspaces.find((x) => x.id === workspaceId);
  if (!w) throw new Error('Workspace not found');
  w.members = w.members.filter((m) => m !== userId);
  save(raw);
  return w;
}

// ── Mesh 会话消息持久化（人-人 / 人-AI 同线程「存档一处」）──
// 设计说明：协作空间的消息统一落盘到工作区对象（data/accounts 的 workspaces[].messages），
// 人发言与 AI 接话写入同一数组，保证"一处存档、可回看、可续跑"。
const MAX_MESSAGES = 200;

/**
 * 追加一条消息到指定工作区的消息线程。
 * @param {string} workspaceId 工作区 id
 * @param {{role?:string,content:string,userId?:string|null,name?:string|null}} msg
 * @returns {object|null} 落盘后的消息对象；工作区不存在返回 null
 */
function addMessage(workspaceId, msg) {
  const raw = db();
  const w = raw.workspaces.find((x) => x.id === workspaceId);
  if (!w) return null;
  w.messages = Array.isArray(w.messages) ? w.messages : [];
  const entry = {
    id: crypto.randomUUID(),
    role: msg.role || 'user',
    content: String(msg.content || ''),
    userId: msg.userId || null,
    name: msg.name || null,
    ts: new Date().toISOString(),
  };
  w.messages.push(entry);
  if (w.messages.length > MAX_MESSAGES) w.messages = w.messages.slice(-MAX_MESSAGES);
  save(raw);
  return entry;
}

/**
 * 读取工作区消息线程（按时间升序）。
 * @param {string} workspaceId 工作区 id
 * @param {number} [limit=100] 最多返回条数（取末尾 N 条）
 * @returns {Array|null} 消息数组；工作区不存在返回 null
 */
function listMessages(workspaceId, limit = 100) {
  const w = getWorkspace(workspaceId);
  if (!w) return null;
  const msgs = Array.isArray(w.messages) ? w.messages : [];
  return limit ? msgs.slice(-limit) : msgs;
}

module.exports = { createWorkspace, getWorkspace, listWorkspacesForUser, addMember, removeMember, addMessage, listMessages, MAX_MESSAGES };
