/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 浏览器农场“持久化会话”存储。
//
// 农场 context（browser.newContext）默认是内存隔离会话，浏览器一关 Cookie /
// localStorage 就没了。为了“登录一次、以后 AI 直接复用”，这里按名字把
// Playwright storageState（cookies + localStorage）落盘到
// data/browser-profiles/<key>.json，创建同名会话时自动恢复。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROFILES_DIR = process.env.HESI_BROWSER_PROFILES_DIR
  || path.join(__dirname, '..', 'data', 'browser-profiles');

/**
 * 把用户给的会话名（中文/任意字符均可）映射为安全的文件名 key。
 * 结果稳定：同一个名字永远得到同一个文件名。
 * @param {string} name
 * @returns {string}
 */
function profileKey(name) {
  const raw = String(name || '').trim();
  if (!raw) throw new Error('持久化会话名不能为空');
  if (raw.length > 120) throw new Error('持久化会话名过长（最多 120 字符）');
  const base = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 48) || 'profile';
  const hash = crypto.createHash('sha1').update(raw, 'utf8').digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

/** @param {string} key */
function profilePath(key) {
  return path.join(PROFILES_DIR, `${key}.json`);
}

/**
 * 读取已保存的 storageState；不存在或损坏返回 null（当作全新会话）。
 * @param {string} key profileKey() 的结果
 * @returns {{ cookies?: unknown[], origins?: unknown[] } | null}
 */
function loadStorageState(key) {
  try {
    const file = profilePath(key);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || !Array.isArray(data.cookies)) return null;
    return data;
  } catch (e) {
    console.warn('[browser-profiles] load failed:', e && e.message);
    return null;
  }
}

/**
 * 把 context 当前的 storageState 落盘（原子写：先写临时文件再 rename）。
 * @param {string} key
 * @param {import('playwright').BrowserContext} context
 * @returns {Promise<boolean>}
 */
async function saveStorageState(key, context) {
  if (!key || !context) return false;
  try {
    if (typeof context.isClosed === 'function' && context.isClosed()) return false;
    const state = await context.storageState();
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
    const file = profilePath(key);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    try { fs.renameSync(tmp, file); } catch (e) { fs.writeFileSync(file, JSON.stringify(state)); try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ } }
    return true;
  } catch (e) {
    console.warn('[browser-profiles] save failed:', e && e.message);
    return false;
  }
}

/** 是否存在某个已保存会话（用于 UI/调试） */
function hasSavedProfile(key) {
  try { return fs.existsSync(profilePath(key)); } catch (e) { return false; }
}

module.exports = { profileKey, profilePath, loadStorageState, saveStorageState, hasSavedProfile, PROFILES_DIR };
