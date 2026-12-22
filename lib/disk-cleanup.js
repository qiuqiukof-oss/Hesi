/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Disk lifecycle helpers — clean up directories that grow unbounded.
//
// The main offender is data/cdp-profile: the Edge automation user profile, whose
// HTTP cache / code cache can balloon to hundreds of MB. It is now a PERSISTENT
// profile (cookies, logins, localStorage, settings, extensions live there), so
// we must never delete the directory itself — only prune regenerable cache
// subdirectories, and only when the profile looks stale (not in use by a live
// browser process).
'use strict';

const fs = require('fs');
const path = require('path');

const CDP_PROFILE_DIR = path.join(__dirname, '..', 'data', 'cdp-profile');

/** Regenerable cache dirs inside a Chromium profile (relative to profile root). */
const PROFILE_CACHE_DIRS = [
  path.join('Default', 'Cache'),
  path.join('Default', 'Code Cache'),
  path.join('Default', 'GPUCache'),
  path.join('Default', 'DawnCache'),
  path.join('Default', 'DawnGraphiteCache'),
  path.join('Default', 'DawnWebGPUCache'),
  path.join('Default', 'Service Worker', 'CacheStorage'),
  path.join('Default', 'Service Worker', 'ScriptCache'),
  'GrShaderCache',
  'ShaderCache',
  'GraphiteDawnCache',
  'component_crx_cache',
  'extensions_crx_cache',
];

/**
 * Remove a directory only if it exists and hasn't been written to recently
 * (heuristic for "not in use by a live process"). Best-effort; never throws.
 * @param {string} dir
 * @param {{ staleGraceMs?: number }} [opts]
 * @returns {boolean} true if a removal was attempted & succeeded
 */
function removeDirIfStale(dir, opts = {}) {
  const staleGraceMs = opts.staleGraceMs == null ? 60000 : opts.staleGraceMs;
  if (!fs.existsSync(dir)) return false;
  try {
    const age = Date.now() - fs.statSync(dir).mtimeMs;
    if (age < staleGraceMs) return false; // likely in use by a running process
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    return true;
  } catch (e) {
    console.warn('[cleanup] removal skipped for', dir, ':', e && e.message);
    return false;
  }
}

/**
 * Prune regenerable cache dirs inside the persistent CDP profile when it looks
 * stale. Cookies / Login Data / Local Storage / Preferences are never touched.
 * @param {{ staleGraceMs?: number, profileDir?: string }} [opts]
 * @returns {number} number of cache dirs removed
 */
function pruneCdpProfileCaches(opts = {}) {
  const profileDir = opts.profileDir || CDP_PROFILE_DIR;
  const staleGraceMs = opts.staleGraceMs == null ? 60000 : opts.staleGraceMs;
  if (!fs.existsSync(profileDir)) return 0;
  try {
    const age = Date.now() - fs.statSync(profileDir).mtimeMs;
    if (age < staleGraceMs) return 0; // browser likely still running
  } catch (e) { return 0; }
  let removed = 0;
  for (const rel of PROFILE_CACHE_DIRS) {
    if (removeDirIfStale(path.join(profileDir, rel), { staleGraceMs })) removed++;
  }
  return removed;
}

/**
 * 兼容旧调用名：以前会整目录删除 data/cdp-profile（连登录态一起清）。
 * 现在改为仅清可再生的缓存子目录，保留登录态 / 设置 / 站点数据。
 * @param {{ staleGraceMs?: number, profileDir?: string }} [opts]
 * @returns {number}
 */
function removeCdpProfile(opts) {
  return pruneCdpProfileCaches(opts);
}

module.exports = { removeDirIfStale, pruneCdpProfileCaches, removeCdpProfile, CDP_PROFILE_DIR, PROFILE_CACHE_DIRS };
