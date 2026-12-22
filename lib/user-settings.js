/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// User Settings — per-user 轻量设置存储（Phase2/3 per-user）
//
// 按 userId 落 data/settings/<userId>.json（原子写 + .bak）。目前含：
//   - theme:   'light' | 'dark'（Phase2）
//   - profile: 个人人设覆盖档 { persona, role, customInstructions, language }（Phase3）
//   - llm:     个人模型提供商（BYOK，里程碑 Layer1）{ provider, apiKey, baseUrl, model }
// 服务端强制按 req.user.id 取/存，前端传什么 userId 都不信；键名经安全化防路径注入。
// ============================================================
'use strict';

const path = require('path');
const storage = require('./memory/storage');
const { DATA_DIR } = require('./config');
const profileLib = require('./assistant-profile');
const { getProviderDef } = require('./llm-provider/provider-config');

const SETTINGS_DIR = path.join(DATA_DIR, 'settings');

/** 合法主题 id（与前端 theme-registry 的明暗两套入口保持一致；其余值一律视为无效）。 */
const VALID_THEMES = new Set(['light', 'dark']);

/** 安全的设置文件名键（userId 通常为 UUID / 'local'）。 */
function safeKey(userId) {
  const key = typeof userId === 'string' && userId ? userId : 'local';
  return String(key).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_');
}

function fileFor(userId) {
  return path.join(SETTINGS_DIR, `${safeKey(userId)}.json`);
}

/** 读整个用户设置文件（无 → {}），写回时按 key 合并，不互相覆盖。 */
function readAll(userId) {
  const raw = storage.readJSON(fileFor(userId), null);
  return raw && typeof raw === 'object' ? raw : {};
}

function writeAll(userId, obj) {
  storage.writeJSON(fileFor(userId), obj);
}

// ── theme ──

/** 读取某用户主题；无设置/损坏 → null。 */
function getTheme(userId) {
  const t = readAll(userId).theme;
  return typeof t === 'string' && VALID_THEMES.has(t) ? t : null;
}

/** 保存某用户主题（仅合法 id 落盘）。返回保存后的主题或 null。 */
function setTheme(userId, theme) {
  if (typeof theme !== 'string' || !VALID_THEMES.has(theme)) return null;
  const all = readAll(userId);
  all.theme = theme;
  writeAll(userId, all);
  return theme;
}

// ── profile（个人人设覆盖档，Phase3）──

/** 读取某用户的人设覆盖档；无 / 空档 → null。 */
function getProfile(userId) {
  const p = readAll(userId).profile;
  return p && typeof p === 'object' && Object.keys(p).length > 0 ? p : null;
}

/** 保存某用户人设覆盖档（经 assistant-profile.sanitize 裁剪非法字段）。返回保存后的档或 null。 */
function setProfile(userId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cleaned = profileLib.sanitize(raw);
  if (!cleaned || typeof cleaned !== 'object') return null;
  const all = readAll(userId);
  all.profile = cleaned;
  writeAll(userId, all);
  return cleaned;
}

// ── llm（个人模型提供商 · BYOK，里程碑 Layer1）──

/**
 * 读取某用户的个人 LLM 配置。
 * @param {string} userId
 * @returns {{provider:string, apiKey:string, baseUrl?:string, model?:string}|null}
 *   apiKey 为明文（与 llm-providers.json 同级别，服务端存储、不进响应体）。
 */
function getLLM(userId) {
  const l = readAll(userId).llm;
  if (!l || typeof l !== 'object') return null;
  const provider = typeof l.provider === 'string' && l.provider ? l.provider : '';
  if (!provider) return null;
  return {
    provider,
    apiKey: typeof l.apiKey === 'string' ? l.apiKey : '',
    baseUrl: typeof l.baseUrl === 'string' && l.baseUrl ? l.baseUrl : undefined,
    model: typeof l.model === 'string' && l.model ? l.model : undefined,
  };
}

/**
 * 保存某用户个人 LLM 配置（provider 必须是注册表已知 id；apiKey 留空/未传 → 保留原值）。
 * @param {string} userId
 * @param {{provider?:string, apiKey?:string, baseUrl?:string, model?:string}} raw
 * @returns {{provider:string, hasKey:boolean, baseUrl?:string, model?:string}|null}
 */
function setLLM(userId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const all = readAll(userId);
  const prev = all.llm && typeof all.llm === 'object' ? all.llm : {};
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : (prev.provider || '');
  // provider 必须是已注册 provider（openai/anthropic/deepseek/ollama/…）或显式 baseUrl 的 http(s) 地址。
  const known = provider && getProviderDef(provider);
  const isCustomUrl = /^https?:\/\//i.test(provider);
  if (!known && !isCustomUrl) return null;

  const next = {
    provider,
    apiKey: typeof raw.apiKey === 'string' && raw.apiKey
      ? raw.apiKey.trim()
      : (typeof prev.apiKey === 'string' ? prev.apiKey : ''),
    baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl.trim() ? raw.baseUrl.trim() : (prev.baseUrl || ''),
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : (prev.model || ''),
  };
  all.llm = next;
  writeAll(userId, all);
  return { provider: next.provider, hasKey: !!next.apiKey, baseUrl: next.baseUrl || undefined, model: next.model || undefined };
}

/** 清空某用户的个人 LLM 配置（回到服务器默认）。 */
function clearLLM(userId) {
  const all = readAll(userId);
  if (all.llm) { delete all.llm; writeAll(userId, all); }
}

module.exports = {
  getTheme, setTheme, getProfile, setProfile,
  getLLM, setLLM, clearLLM,
  VALID_THEMES, fileFor,
};
