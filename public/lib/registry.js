/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// registry.js — Single access point for the window.QCLI singleton (M5 起步)
// ------------------------------------------------------------
// HISTORY: window.QCLI was historically initialized in ~30 modules via the
// scattered idiom `window.QCLI = window.QCLI || {}`, and mutated from 270+
// call sites. M5 begins consolidating that into ONE controlled accessor so
// future work can eventually retire the global. This module is the
// **foundation only** — it introduces the single access point and an explicit
// init, with ZERO behavior change: the object returned is exactly the same
// `window.QCLI` object every other module already reads/writes.
//
// USAGE (pilot, opt-in):
//   import { getQCLI } from './lib/registry.js';
//   const Q = getQCLI();          // === window.QCLI, just namespaced
//
// Do NOT yet remove `window.QCLI` from other modules — this is a gradual
// migration. Once all writers go through getQCLI()/initQCLI(), the global can
// be frozen / removed in a later phase.
// ============================================================

let _fallback = null; // used only in non-browser (SSR/test) contexts

/**
 * Return the QCLI singleton, creating it on `window` if absent.
 * Idempotent and side-effect-free w.r.t. existing data.
 * @returns {Record<string, any>}
 */
export function getQCLI() {
  if (typeof window !== 'undefined') {
    if (!window.QCLI) window.QCLI = {};
    return window.QCLI;
  }
  // Non-browser fallback (keeps imports working in tests / workers).
  if (!_fallback) _fallback = {};
  return _fallback;
}

/**
 * Idempotent init. Ensures the singleton exists and optionally merges a set of
 * core namespaces. Safe to call multiple times; later calls only fill missing
 * keys (does NOT overwrite existing assignments from other modules).
 * @param {Record<string, any>} [overrides]
 * @returns {Record<string, any>}
 */
export function initQCLI(overrides) {
  const q = getQCLI();
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (!(k in q)) q[k] = v;
    }
  }
  return q;
}

export default { getQCLI, initQCLI };
