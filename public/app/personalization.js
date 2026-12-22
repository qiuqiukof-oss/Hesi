/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 个性化设置（Personalization Hub）—— 前端 localStorage 持久化层
//
// 与 AI Key / verifyMode 同源：全部存浏览器 localStorage，发消息时由
// chat-api.js 打包进请求体；后端 routes/chat/index.js 拼入系统提示词。
// 角色下拉的专家列表经 GET /api/experts 拉取（复用既有路由，不新建存储）。
//
// 设计见 .workbuddy/personalization-settings-plan.md（维护者已拍板：
// 覆盖式 / 独立入口 / chat HITL 留 Phase 1 / 不做预设 / localStorage）。
// ============================================================
'use strict';

import { safeStorage } from '../lib/storage.js';

const KEY_PERSONA = 'qcli-persona';
const KEY_ROLE = 'qcli-role';
const KEY_CI = 'qcli-custom-instructions';
const KEY_MEMORY = 'qcli-memory-enabled';
const KEY_PERMS = 'qcli-permissions';
const KEY_LANG = 'qcli-language';

export const DEFAULT_PERSONA = 'balanced';
export const DEFAULT_ROLE = 'default';
export const DEFAULT_LANGUAGE = 'auto';

// ── 权限三档（与 lib/permission-tier.js 的 TIER_IDS 一一对应）──
export const TIER_IDS = ['default', 'deny', 'open'];
/**
 * v0.8.5 及之前的下拉取值（ask/auto/strict）在后端从未被消费，
 * 一律折叠到 default 档 —— 存量用户升级后行为零变化。
 */
const LEGACY_TIER_MAP = { ask: 'default', auto: 'default', strict: 'default' };

// 单栏禁区规则上限（与 routes/permissions.js 的 MAX_RULES/MAX_RULE_LEN 对齐）
const MAX_RULES = 500;
const MAX_RULE_LEN = 500;

export const DEFAULT_PERMISSIONS = {
  mode: 'default',
  autoReview: true,
  fullAuto: false,
  denyList: { paths: [], hosts: [], commands: [] },
};

/**
 * 归一化档位：合法档位原样返回，历史值走映射，其余回落 default（fail-safe 到最保守档）。
 * @param {any} v
 * @returns {string}
 */
export function normalizeTier(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (TIER_IDS.includes(s)) return s;
  return LEGACY_TIER_MAP[s] || 'default';
}

/**
 * 清洗禁区列表：去空白、去空行、去重、限长限量（前端先拦一道，后端仍会再清洗）。
 * @param {any} raw
 * @returns {{paths:string[],hosts:string[],commands:string[]}}
 */
export function sanitizeDenyList(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const one = (v) => {
    const arr = Array.isArray(v)
      ? v
      : (typeof v === 'string' ? v.split('\n') : []);
    const out = [];
    const seen = new Set();
    for (const item of arr) {
      const s = String(item == null ? '' : item).trim();
      if (!s || s.length > MAX_RULE_LEN || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
      if (out.length >= MAX_RULES) break;
    }
    return out;
  };
  return { paths: one(src.paths), hosts: one(src.hosts), commands: one(src.commands) };
}

function getJSON(key, fallback) {
  try {
    const raw = safeStorage.get(key, '');
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

function setJSON(key, val) {
  try { safeStorage.set(key, JSON.stringify(val)); } catch { /* ignore */ }
}

export const Personalization = {
  // ── 个性（语气模板 key）──
  getPersona() { return safeStorage.get(KEY_PERSONA, DEFAULT_PERSONA) || DEFAULT_PERSONA; },
  setPersona(v) { safeStorage.set(KEY_PERSONA, v || DEFAULT_PERSONA); },

  // ── 角色（expertId；'default' = 内置硬指标工程助手）──
  getRole() { return safeStorage.get(KEY_ROLE, DEFAULT_ROLE) || DEFAULT_ROLE; },
  setRole(v) { safeStorage.set(KEY_ROLE, v || DEFAULT_ROLE); },

  // ── 自定义指令（覆盖式；空 = 回退默认硬指标）──
  getCustomInstructions() { return safeStorage.get(KEY_CI, '') || ''; },
  setCustomInstructions(v) { safeStorage.set(KEY_CI, v || ''); },

  // ── 记忆开关（"从聊天生成记忆并带入新聊天"）──
  getMemoryEnabled() { return safeStorage.get(KEY_MEMORY, 'true') !== 'false'; },
  setMemoryEnabled(on) { safeStorage.set(KEY_MEMORY, on === false ? 'false' : 'true'); },

  // ── 权限设置（mode=档位 / autoReview / fullAuto / denyList 禁区）──
  // 注意：这里存的是「用户意图」，最终生效档由后端 resolveTier 判定
  // （env HESI_PERM_TIER 可强制锁档，此时前端选择不生效，UI 会置灰提示）。
  getPermissions() {
    const p = getJSON(KEY_PERMS, DEFAULT_PERMISSIONS);
    return {
      mode: normalizeTier(p.mode),
      autoReview: p.autoReview !== false,
      fullAuto: p.fullAuto === true,
      denyList: sanitizeDenyList(p.denyList),
    };
  },
  setPermissions(p) {
    const cur = this.getPermissions();
    const next = {
      mode: p && p.mode ? normalizeTier(p.mode) : cur.mode,
      autoReview: p && typeof p.autoReview === 'boolean' ? p.autoReview : cur.autoReview,
      fullAuto: p && typeof p.fullAuto === 'boolean' ? p.fullAuto : cur.fullAuto,
      denyList: p && p.denyList ? sanitizeDenyList(p.denyList) : cur.denyList,
    };
    setJSON(KEY_PERMS, next);
  },

  // ── 语言偏好（zh / en / auto）──
  getLanguage() { return safeStorage.get(KEY_LANG, DEFAULT_LANGUAGE) || DEFAULT_LANGUAGE; },
  setLanguage(v) { safeStorage.set(KEY_LANG, v || DEFAULT_LANGUAGE); },

  // ── 拉取项目专家列表（角色下拉用）──
  async loadExperts() {
    try {
      const resp = await fetch('/api/experts');
      if (!resp.ok) return [];
      const data = await resp.json();
      return Array.isArray(data.experts) ? data.experts : [];
    } catch {
      return [];
    }
  },

  // ── 重置为默认 ──
  reset() {
    safeStorage.set(KEY_PERSONA, DEFAULT_PERSONA);
    safeStorage.set(KEY_ROLE, DEFAULT_ROLE);
    safeStorage.set(KEY_CI, '');
    safeStorage.set(KEY_MEMORY, 'true');
    setJSON(KEY_PERMS, DEFAULT_PERMISSIONS);
    safeStorage.set(KEY_LANG, DEFAULT_LANGUAGE);
  },

  // ── 导出 / 导入（跨设备迁移）──
  exportConfig() {
    return {
      persona: this.getPersona(),
      role: this.getRole(),
      customInstructions: this.getCustomInstructions(),
      memoryEnabled: this.getMemoryEnabled(),
      permissions: this.getPermissions(),
      language: this.getLanguage(),
    };
  },
  importConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.persona) this.setPersona(cfg.persona);
    if (cfg.role) this.setRole(cfg.role);
    if (typeof cfg.customInstructions === 'string') this.setCustomInstructions(cfg.customInstructions);
    if (typeof cfg.memoryEnabled === 'boolean') this.setMemoryEnabled(cfg.memoryEnabled);
    if (cfg.permissions) this.setPermissions(cfg.permissions);
    if (cfg.language) this.setLanguage(cfg.language);
  },
};

// 暴露到全局，便于 boot.js / plan-drawer.js 直接调用
window.QCLI = window.QCLI || {};
window.QCLI.Personalization = Personalization;
