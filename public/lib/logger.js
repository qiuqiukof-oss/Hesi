/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// logger.js — Frontend leveled logger (M3, mirror of lib/logger.js)
// ------------------------------------------------------------
// Frontend modules historically scattered raw console.log() calls, which
// spam the devtools console in normal use and can leak payload contents.
// This module provides the same debug/info/warn/error levels as the backend
// logger, with the threshold resolved from (highest priority first):
//
//   1. ?log=debug|info|warn|error  — one-off, per page load
//   2. ?debug                      — shorthand for ?log=debug
//   3. localStorage['hesi.logLevel'] — sticky, survives reloads
//   4. default: 'info'
//
// Output still goes through console.* so devtools filtering / source links
// keep working. Zero dependencies so any module (including workers) can use it.
// ============================================================

export const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const DEFAULT_LEVEL = LEVELS.info;

function resolveLevel() {
  let name = '';
  try {
    const q = new URLSearchParams(globalThis.location?.search || '');
    name = q.get('log') || (q.has('debug') ? 'debug' : '');
  } catch { /* no location (worker) */ }
  if (!name) {
    try { name = globalThis.localStorage?.getItem('hesi.logLevel') || ''; } catch { /* blocked */ }
  }
  const key = String(name).toLowerCase();
  return LEVELS[key] != null ? LEVELS[key] : DEFAULT_LEVEL;
}

// Resolved once per page load; setLogLevel() below can override at runtime.
let currentLevel = resolveLevel();

/**
 * Change the active threshold at runtime (also persisted so a reload keeps it).
 * Exposed for the devtools console: `window.__hesiSetLogLevel('debug')`.
 * @param {'debug'|'info'|'warn'|'error'} name
 */
export function setLogLevel(name) {
  const key = String(name || '').toLowerCase();
  if (LEVELS[key] == null) return false;
  currentLevel = LEVELS[key];
  try { globalThis.localStorage?.setItem('hesi.logLevel', key); } catch { /* blocked */ }
  return true;
}

/** @returns {number} current numeric threshold */
export function getLogLevel() { return currentLevel; }

class Logger {
  /** @param {string} namespace */
  constructor(namespace) {
    this.ns = namespace || 'hesi';
  }

  _emit(levelNum, method, args) {
    if (levelNum < currentLevel) return;
     
    (console[method] || console.log).call(console, `[${this.ns}]`, ...args);
  }

  debug(...args) { this._emit(LEVELS.debug, 'debug', args); }
  info(...args) { this._emit(LEVELS.info, 'info', args); }
  warn(...args) { this._emit(LEVELS.warn, 'warn', args); }
  error(...args) { this._emit(LEVELS.error, 'error', args); }
}

/**
 * Create a namespaced logger, e.g. `const log = createLogger('terminal')`.
 * @param {string} namespace
 * @returns {Logger}
 */
export function createLogger(namespace) {
  return new Logger(namespace);
}

/** Default singleton for quick use. */
export const logger = createLogger('hesi');

// Devtools escape hatch — lets a user raise verbosity without editing the URL.
try { globalThis.__hesiSetLogLevel = setLogLevel; } catch { /* frozen global */ }
