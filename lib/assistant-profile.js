/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 助手人设持久化（Personalization defaults）
//
// 让「人设 / 角色 / 自定义指令 / 语言」成为**可持久化的默认档**，
// 而非每次请求都要前端传。chat 侧 routes/chat/personalization.js 的
// composePersonalization() 已能在单轮注入这些字段；本模块负责把"默认值"
// 落到磁盘，使「设定一次、全域生效」，补全推广文案「设定人设风格」的落地。
//
// 存储：data/assistant-profile.json；文件缺失/损坏 → 返回 null（不回归现状）。
// 空配置时 chat 侧回退到既有 DEFAULT_HARD_METRICS，行为不变。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'assistant-profile.json');

// 允许的字段与取值（与 personalization.js 的模板 key 对齐）。
const ALLOWED = {
  persona: ['balanced', 'terse', 'rigorous', 'socratic', 'creative', 'casual'],
  role: null, // 任意 expertId 字符串或 'default'
  customInstructions: null, // 自由文本
  language: ['zh', 'en', 'auto'],
};

// 护栏：人设档会被注入每一轮 system prompt，必须限大小防止 token 膨胀。
const MAX_ROLE = 64;                 // 角色标识上限
const MAX_CUSTOM_INSTRUCTIONS = 2000; // 自定义指令上限（≈500 token）
const MAX_TOTAL = 4000;              // 整档注入字符硬上限（role+instructions 合计）

function read() {
  try {
    if (!fs.existsSync(FILE)) return null;
    const obj = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
    if (!obj || typeof obj !== 'object') return null;
    return obj;
  } catch {
    return null;
  }
}

function write(profile) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(profile, null, 2), 'utf-8');
    fs.renameSync(tmp, FILE);
    return profile;
  } catch (e) {
    console.error('[assistant-profile] write failed:', e.message);
    return null;
  }
}

/** 归一化并裁剪外部输入，丢弃非法字段，强制字符上限防 token 膨胀。 */
function sanitize(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  if (ALLOWED.persona.includes(input.persona)) out.persona = input.persona;
  if (typeof input.role === 'string' && input.role.trim()) {
    out.role = input.role.trim().slice(0, MAX_ROLE);
  }
  let custom = '';
  if (typeof input.customInstructions === 'string') {
    custom = input.customInstructions.slice(0, MAX_CUSTOM_INSTRUCTIONS);
  }
  // 整档硬上限：role + customInstructions 合计超过则裁剪自定义指令。
  const used = (out.role ? out.role.length : 0);
  if (used + custom.length > MAX_TOTAL) {
    custom = custom.slice(0, Math.max(0, MAX_TOTAL - used));
  }
  if (custom) out.customInstructions = custom;
  if (ALLOWED.language.includes(input.language)) out.language = input.language;
  return out;
}

function get() {
  return read();
}

/** 保存默认人设档（整体覆盖，经 sanitize）。返回保存后的档或 null。 */
function set(input) {
  const clean = sanitize(input);
  return write(clean);
}

module.exports = {
  FILE, get, set, sanitize,
  MAX_ROLE, MAX_CUSTOM_INSTRUCTIONS, MAX_TOTAL,
};
