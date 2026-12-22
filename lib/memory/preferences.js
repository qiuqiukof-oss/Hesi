/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Layer B — 用户显式偏好（跨会话、跨项目长期生效）。
//
// 与 Layer A（profile.js / facts.json）的分工：
//   Layer A：LLM 从会话里「猜」出来的事实，带 confidence，30 天不复现就老化淘汰。
//   Layer B：用户亲手写下的规矩（"回答用中文"、"提交前必须跑 lint"），
//            永不老化、永不被自动流程改写，且每轮无条件注入 —— 因为它是指令，
//            不是背景知识，靠关键词召回会漏（用户不会每次都提"中文"两个字）。
//
// Phase1（per-user）：条目带 userId ——
//   userId = null  → 团队共享（全员注入、仅管理员可改删）
//   userId = 'xxx' → 仅该用户可见/注入；本人可改删
//   旧数据（无 userId 字段）等价于共享，零迁移争议。上限分「共享层 + 每人」两桶。
//
// 存储：data/memory/preferences.json，原子写 + .bak 兜底（复用 storage 层）。
'use strict';

const crypto = require('crypto');
const config = require('./config');
const storage = require('./storage');

/** 允许的作用域标签，仅作前端分组/过滤用，不影响注入。 */
const SCOPES = ['general', 'style', 'workflow', 'tech', 'safety'];

function normalize(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

function newId() {
  return `p_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

/** 读取全部偏好；文件缺失/损坏 → 空数组（永不抛）。 */
function list() {
  const raw = storage.readJSON(config.PREFS_FILE, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((p) => p && typeof p.text === 'string');
}

/** 某用户可见的偏好 = 共享项（userId 缺失/null）+ 本人项。 */
function listFor(userId) {
  const uid = typeof userId === 'string' ? userId : '';
  return list().filter((p) => !p.userId || p.userId === uid);
}

/** 按 id 取单条（任意归属），供所有权判断。 */
function get(id) {
  return list().find((p) => p.id === id) || null;
}

function save(items) {
  storage.writeJSON(config.PREFS_FILE, items);
  return items;
}

/** 是否允许操作该条目：本人项本人可动；共享项仅管理员（公共记录）。 */
function canModify(item, actor) {
  if (!item) return false;
  const actorId = actor && actor.userId;
  if (item.userId) return item.userId === actorId; // 个人项 → 仅本人
  return !!(actor && actor.role === 'admin');      // 共享项 → 仅 admin
}

/**
 * 新增一条偏好。同文本（同归属下忽略大小写/空白）视为重复 → 不新增。
 * @param {string} text
 * @param {{scope?:string, userId?:string, shared?:boolean}} [opts]
 * @returns {{item:object, created:boolean, error?:string}}
 */
function add(text, opts = {}) {
  const t = normalize(text);
  if (!t) return { item: null, created: false, error: 'text is required' };
  const uid = typeof opts.userId === 'string' ? opts.userId : '';
  const shared = opts.shared === true; // 共享项创建由路由层鉴权（仅 admin）
  // 归属桶：owner=null → 共享（无身份时个人也落共享桶，语义=全局）；否则按 userId 分桶
  const owner = shared ? null : (uid || null);
  const items = list();
  const mine = itemsOf(owner);
  const dup = mine.find((p) => normalize(p.text).toLowerCase() === t.toLowerCase());
  if (dup) return { item: dup, created: false };
  const cap = shared ? config.MAX_PREFERENCES_SHARED : config.MAX_PREFERENCES_USER;
  if (mine.length >= cap) {
    return { item: null, created: false, error: `too many preferences (max ${cap}${shared ? ' shared' : ' per user'})` };
  }
  const scope = SCOPES.includes(opts.scope) ? opts.scope : 'general';
  const item = {
    id: newId(),
    text: t,
    scope,
    enabled: true,
    userId: owner,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  items.push(item);
  save(items);
  return { item, created: true };
}

/** 归属桶：owner=null → 共享（userId 缺失/null）；否则 → 该 userId 的个人项。 */
function itemsOf(owner) {
  const all = list();
  return owner ? all.filter((p) => p.userId === owner) : all.filter((p) => !p.userId);
}

/**
 * 局部更新一条偏好（text / scope / enabled）。带所有权校验。
 * @returns {{item:object}|{error:'not_found'|'forbidden'}}
 */
function update(id, patch = {}, actor = {}) {
  const items = list();
  const it = items.find((p) => p.id === id);
  if (!it) return { error: 'not_found' };
  if (!canModify(it, actor)) return { error: 'forbidden' };
  if (typeof patch.text === 'string') {
    const t = normalize(patch.text);
    if (t) it.text = t;
  }
  if (SCOPES.includes(patch.scope)) it.scope = patch.scope;
  if (typeof patch.enabled === 'boolean') it.enabled = patch.enabled;
  it.updatedAt = Date.now();
  save(items);
  return { item: it };
}

/** 删除一条偏好（所有权校验）。返回 {removed} 或 {error}。 */
function remove(id, actor = {}) {
  const items = list();
  const it = items.find((p) => p.id === id);
  if (!it) return { removed: 0 };
  if (!canModify(it, actor)) return { error: 'forbidden' };
  const next = items.filter((p) => p.id !== id);
  save(next);
  return { removed: items.length - next.length };
}

/** 清空当前用户的个人偏好（共享项与其他人不动）。返回清掉的条数。 */
function clear(userId) {
  const uid = typeof userId === 'string' ? userId : '';
  const items = list();
  // 保留：共享项（无 userId）+ 他人个人项；只删 userId === uid 的本人项
  const next = items.filter((p) => !p.userId || p.userId !== uid);
  const n = items.length - next.length;
  if (n > 0) save(next);
  return n;
}

/**
 * 生成注入用的 system 块（仅该用户可见的共享 + 个人启用项）。
 * 无启用条目 → null（不给 prompt 加空壳标签）。
 * @param {string} [userId]
 * @returns {{role:'system', content:string}|null}
 */
function getBlock(userId) {
  let items;
  try { items = listFor(userId); } catch { return null; }
  const active = items.filter((p) => p.enabled !== false);
  if (!active.length) return null;
  const lines = active.map((p) => `- ${p.text}`);
  let content = `<user_preferences>\n（用户长期偏好，优先级高于你的默认习惯；与本轮明确指令冲突时以本轮指令为准）\n${lines.join('\n')}\n</user_preferences>`;
  if (content.length > config.MAX_PREF_BLOCK_CHARS) {
    content = `${content.slice(0, config.MAX_PREF_BLOCK_CHARS)}\n...</user_preferences>`;
  }
  return { role: 'system', content };
}

module.exports = { SCOPES, list, listFor, get, add, update, remove, clear, getBlock };
