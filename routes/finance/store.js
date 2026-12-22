/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Finance — data store helpers
//
// Reads/writes data/finance-data.json and provides a small uid()
// generator. Kept separate from the route module so the persistence
// layer can be reused/tested independently.
// ============================================================
const path = require('path');
const storage = require('../../lib/memory/storage');
const { dataPath } = require('../../lib/config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const DATA_FILE = dataPath('finance-data.json');

/**
 * Load finance data from JSON file.
 * @returns {{budgets:Array, settlements:Array, suggestions:Array}}
 */
function loadData() {
  // P1-1: 原子读（损坏回退 .bak）
  return storage.readJSON(DATA_FILE, { budgets: [], settlements: [], suggestions: [] });
}

/**
 * Save finance data to JSON file.
 * @param {object} data
 */
function saveData(data) {
  // P1-1: 原子写（temp + rename + .bak 兜底）
  storage.writeJSON(DATA_FILE, data);
}

/**
 * Generate a unique ID.
 * @returns {string}
 */
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

module.exports = { DATA_FILE, loadData, saveData, uid };
