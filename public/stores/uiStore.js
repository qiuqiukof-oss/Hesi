/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// uiStore — Theme, sidebar, font, language, and panel states
//
// Manages UI chrome: dark/light theme, sidebar collapse/width,
// terminal font size, language preference, and panel visibility.
// ============================================================
// @ts-check
'use strict';

import { createStore } from './createStore.js';
import { safeStorage } from '../lib/storage.js';
import { isValidTheme } from '../lib/theme-registry.js';

/**
 * @typedef {Object} UiState
 * @property {string} theme
 * @property {boolean} sidebarCollapsed
 * @property {number} sidebarWidth
 * @property {number} terminalFontSize
 * @property {string} language - 'zh' | 'en' | 'ja'
 * @property {boolean} rightPanelVisible
 * @property {boolean} chatDrawerOpen
 * @property {number} chatDrawerHeight
 */

/** @returns {string} */
function getSavedTheme() {
  const saved = safeStorage.get('qcli-theme');
  // 保留完整主题 id（xuan / quiet / xuanye / cyber …），不要回落成仅 light/dark。
  // 旧实现只认 light/dark，会在订阅回写时把自定义配色覆盖成 dark，
  // 导致「设置主题后刷新即恢复默认」，且独立页面永远读不到自定义配色。
  if (isValidTheme(saved)) return /** @type {string} */ (saved);
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
  return 'dark';
}

/** @returns {number} */
function getSavedSidebarWidth() {
  const w = parseInt(safeStorage.get('qcli-sidebar-width', '240'), 10);
  if (w >= 160 && w <= 480) return w;
  return 240;
}

/** @returns {number} */
function getSavedFontSize() {
  const s = parseInt(safeStorage.get('qcli-font-size', '14'), 10);
  if (s >= 8 && s <= 32 && s !== 14) return s;
  return 14;
}

/** @returns {'zh'|'en'|'ja'} */
function getSavedLanguage() {
  const lang = safeStorage.get('qcli-lang');
  if (lang === 'en' || lang === 'zh' || lang === 'ja') return lang;
  return 'zh';
}

const initialState = {
  /** @type {'dark'|'light'} */
  theme: getSavedTheme(),
  /** @type {boolean} */
  sidebarCollapsed: safeStorage.get('qcli-sidebar-collapsed') === '1',
  /** @type {number} */
  sidebarWidth: getSavedSidebarWidth(),
  /** @type {number} */
  terminalFontSize: getSavedFontSize(),
  /** @type {string} */
  language: getSavedLanguage(),
  /** @type {boolean} */
  rightPanelVisible: false,
  /** @type {boolean} */
  chatDrawerOpen: safeStorage.get('qcli-chat-open') === '1',
  /** @type {number} */
  chatDrawerHeight: (() => {
    const h = parseInt(safeStorage.get('qcli-chat-height', '280'), 10);
    if (h >= 120) return h;
    return 280;
  })(),
};

export const uiStore = createStore(initialState);

// ── Persistence helpers (auto-save to localStorage on change) ──
uiStore.subscribe((state) => {
  safeStorage.set('qcli-theme', state.theme);
  safeStorage.set('qcli-sidebar-collapsed', state.sidebarCollapsed ? '1' : '0');
  safeStorage.set('qcli-sidebar-width', String(state.sidebarWidth));
  safeStorage.set('qcli-font-size', String(state.terminalFontSize));
  safeStorage.set('qcli-lang', state.language);
  safeStorage.set('qcli-chat-open', state.chatDrawerOpen ? '1' : '0');
  safeStorage.set('qcli-chat-height', String(state.chatDrawerHeight));
});
