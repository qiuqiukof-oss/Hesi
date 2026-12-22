/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Lightweight, dependency-free rotating file logger + leveled console logger.
//
// Two layers:
//  1. RotatingFileStream / teeConsole — OPT-IN file tee. Only activated when
//     HESI_LOG_FILE is set (see server.js), so stdout-only behavior is unchanged.
//  2. Logger / logger (M3) — a leveled, namespaced console logger so backend
//     code can stop scattering raw `console.*` calls and instead do
//     `logger.info(...)` / `logger.debug(...)`. Respects HESI_LOG_LEVEL
//     (or HESI_DEBUG=1 for verbose). When file tee is active, the underlying
//     console.* is already redirected to the rotating file, so logger output
//     lands in the file too — no duplicate sink needed.

'use strict';

const fs = require('fs');
const path = require('path');

class RotatingFileStream {
  /**
   * @param {string} filePath
   * @param {{ maxBytes?: number, maxFiles?: number }} [opts]
   */
  constructor(filePath, opts = {}) {
    this.filePath = filePath;
    this.maxBytes = opts.maxBytes || 5 * 1024 * 1024; // 5MB
    this.maxFiles = opts.maxFiles || 3;
    this._fd = -1;
    this._size = 0;
    this._open();
  }

  _open() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      try { this._size = fs.statSync(this.filePath).size || 0; } catch { this._size = 0; }
      this._fd = fs.openSync(this.filePath, 'a');
    } catch (e) {
      this._fd = -1;
      console.warn('[logger] failed to open log file:', e && e.message);
    }
  }

  write(s) {
    if (this._fd < 0) return;
    const buf = Buffer.from(s);
    if (this._size + buf.length > this.maxBytes) this._rotate();
    try {
      fs.writeSync(this._fd, buf);
      this._size += buf.length;
    } catch { /* ignore */ }
  }

  _rotate() {
    try { if (this._fd >= 0) fs.closeSync(this._fd); } catch { /* ignore */ }
    this._fd = -1;
    // .maxFiles-1 -> .maxFiles (drop the oldest), shifting each down.
    for (let i = this.maxFiles - 1; i >= 1; i--) {
      const src = i === 1 ? this.filePath : `${this.filePath}.${i - 1}`;
      const dst = `${this.filePath}.${i}`;
      try { if (fs.existsSync(src)) fs.renameSync(src, dst); } catch { /* ignore */ }
    }
    this._open();
  }

  close() {
    try { if (this._fd >= 0) fs.closeSync(this._fd); } catch { /* ignore */ }
    this._fd = -1;
  }
}

function fmtArg(a) {
  if (a instanceof Error) return a.stack || a.message;
  if (typeof a === 'object') { try { return JSON.stringify(a); } catch { return String(a); } }
  return String(a);
}

// ── Leveled, namespaced console logger (M3) ──
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function levelFromEnv() {
  const l = (process.env.HESI_LOG_LEVEL || '').toLowerCase();
  if (LEVELS[l] != null) return LEVELS[l];
  if (process.env.HESI_DEBUG === '1' || process.env.HESI_DEBUG === 'true') return LEVELS.debug;
  return LEVELS.info;
}

class Logger {
  /**
   * @param {string} namespace
   * @param {{ level?: number }} [opts]
   */
  constructor(namespace, opts = {}) {
    this.ns = namespace || 'hesi';
    this.level = opts.level != null ? opts.level : levelFromEnv();
  }

  _log(levelName, levelNum, args) {
    if (levelNum < this.level) return;
    const ts = new Date().toISOString();
    const prefix = `[${ts}] [${levelName}] [${this.ns}]`;
    // Route through console so teeConsole (if active) still redirects to file.
    const fn = levelName === 'debug' ? console.debug
      : levelName === 'info' ? console.info
      : levelName === 'warn' ? console.warn
      : console.error;
    fn(prefix, ...args);
  }

  debug(...args) { this._log('debug', LEVELS.debug, args); }
  info(...args) { this._log('info', LEVELS.info, args); }
  warn(...args) { this._log('warn', LEVELS.warn, args); }
  error(...args) { this._log('error', LEVELS.error, args); }
}

/** Default singleton — backend code can `const { logger } = require('../lib/logger')`. */
const logger = new Logger('hesi');

/**
 * Create a namespaced logger (e.g. createLogger('ws-router')).
 * @param {string} namespace
 * @param {{ level?: number }} [opts]
 * @returns {Logger}
 */
function createLogger(namespace, opts) {
  return new Logger(namespace, opts);
}

/**
 * Tee console output to a rotating file. Only call this when file logging is
 * desired (guarded by HESI_LOG_FILE in server.js). Returns a restore fn.
 * @returns {() => void}
 */
function teeConsole(filePath, opts = {}) {
  const stream = new RotatingFileStream(filePath, opts);
  const orig = {
    log: console.log, info: console.info, warn: console.warn, error: console.error,
  };
  const stamp = () => new Date().toISOString();
  const wrap = (origFn, level) => (...args) => {
    origFn.apply(console, args);
    try {
      stream.write(`[${stamp()}] [${level}] ${args.map(fmtArg).join(' ')}\n`);
    } catch { /* ignore */ }
  };
  console.log = wrap(orig.log, 'log');
  console.info = wrap(orig.info, 'info');
  console.warn = wrap(orig.warn, 'warn');
  console.error = wrap(orig.error, 'error');
  return () => {
    console.log = orig.log; console.info = orig.info;
    console.warn = orig.warn; console.error = orig.error;
    stream.close();
  };
}

module.exports = { RotatingFileStream, teeConsole, Logger, logger, createLogger, LEVELS };
