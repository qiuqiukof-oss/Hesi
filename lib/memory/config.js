/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Memory subsystem configuration — paths, thresholds, feature switches.
// Pure Node, zero external deps. The lib/memory/* tree is intentionally
// self-contained so it can be unit-tested and evolved without touching routes.
'use strict';

const path = require('path');
const { DATA_DIR } = require('../config');

// data/ is created lazily by storage.ensureDir(); DATA_ROOT 直接收敛自
// lib/config 的 DATA_DIR（HESI_DATA_DIR || 仓库 data/，G5），保证全仓一致。
// HESI_MEMORY_DIR 仍为最优先覆盖（记忆目录可独立迁移）。
const DATA_ROOT = DATA_DIR;
const MEMORY_ROOT = process.env.HESI_MEMORY_DIR
  ? path.resolve(process.env.HESI_MEMORY_DIR)
  : path.join(DATA_ROOT, 'memory');

// Master kill-switch. Set HESI_MEMORY_ENABLED=0 (or 'false') to disable the
// entire subsystem — chat then falls back to the legacy trimHistory path and
// behaves exactly as before. Default ON.
const MEMORY_ENABLED = !/^(0|false|no)$/i.test(process.env.HESI_MEMORY_ENABLED || '');

module.exports = {
  ROOT: MEMORY_ROOT,
  SESSIONS_DIR: path.join(MEMORY_ROOT, 'sessions'),
  // Deleted sessions are moved here (soft-delete / recycle bin) instead of
  // being hard-unlinked, so an accidental delete is always recoverable.
  TRASH_DIR: path.join(MEMORY_ROOT, 'trash'),
  FACTS_FILE: path.join(MEMORY_ROOT, 'facts.json'),
  // Phase1 per-user：画像摘要按人分文件（profiles/<userId>.md）；旧单文件
  // PROFILE_FILE 保留兼容（无归属时回退）。
  PROFILE_FILE: path.join(MEMORY_ROOT, 'profile.md'),
  PROFILE_DIR: path.join(MEMORY_ROOT, 'profiles'),
  // Layer B — 用户显式写下的长期偏好。与 FACTS_FILE（LLM 自动抽取、带置信度、
  // 会老化）刻意分开存：用户亲手立的规矩不该被自动流程稀释或过期。
  PREFS_FILE: path.join(MEMORY_ROOT, 'preferences.json'),
  DAILY_DIR: path.join(MEMORY_ROOT, 'daily'),
  INDEX_FILE: path.join(MEMORY_ROOT, 'index.json'),
  MIGRATED_MARKER: path.join(MEMORY_ROOT, '.migrated'),

  MEMORY_ENABLED,

  // Keep this many most-recent messages as raw working window; older ones are
  // compressed into `summary`.
  WORKING_WINDOW: 24,

  // Token estimate above which a session is auto-compacted (~70% of a typical
  // context window). Configurable via HESI_COMPACT_THRESHOLD so office/coding
  // heavy-context sessions (long docs, large source files, build logs, diffs)
  // can raise it (e.g. 120000–200000) to keep more raw context before
  // compacting. Falls back to 60000 when unset or invalid.
  COMPACT_THRESHOLD: (() => {
    const n = parseInt(process.env.HESI_COMPACT_THRESHOLD || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 60000;
  })(),

  // Idle this long with new messages also triggers a compaction pass.
  IDLE_COMPACT_MS: 120000,

  // How many facts / related sessions to recall and inject per request.
  TOPK_RECALL: 5,

  // Regenerate profile.md once accumulated facts reach this count. Kept low so
  // a personal tool surfaces a profile early (2 durable facts is "enough signal").
  PROFILE_MIN_FACTS: 2,

  // Optional local vector recall. Off by default — BM25 is the zero-dep path.
  EMBED_ENABLED: process.env.HESI_MEMORY_EMBED === '1',

  // Hard cap on the injected <memory> block so a huge index can never blow up
  // the prompt (chars, not tokens — rough but cheap).
  MAX_MEMORY_BLOCK_CHARS: 4000,

  // Layer B 偏好条目上限与注入块字符上限。偏好是每轮无条件注入的（不像记忆走
  // 召回），所以必须比 memory 块更抠门，否则等于给每次请求加固定税。
  // per-user（Phase1）：共享层（userId=null）与每人各自的上限分开设，总量有界，
  // 防止单文件无限膨胀；MAX_PREFERENCES 保留为旧别名（= 每用户上限）。
  MAX_PREFERENCES: 50,
  MAX_PREFERENCES_SHARED: 50,
  MAX_PREFERENCES_USER: 50,
  MAX_PREF_BLOCK_CHARS: 1500,
};
