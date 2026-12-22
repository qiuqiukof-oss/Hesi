/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// @ts-check
// ============================================================
// Mesh 节点身份（仅 Node 端）
//
// Hesi 节点首次启用 mesh 时生成 ECDH(P-256)+Ed25519 密钥对，落 data/mesh/identity.json
// （权限 0600）。私钥仅留本机，不进仓库/记忆/日志。
// 浏览器端身份在客户端生成（localStorage），与此文件无关——去中心化、零账号。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { dataPath } = require('../config');
const crypto = require('./crypto');

function meshDir() {
  // G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
  const base = dataPath('mesh');
  try { if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true }); } catch { /* ignore */ }
  return base;
}

const IDENTITY_FILE = path.join(meshDir(), 'identity.json');

function loadIdentity() {
  try {
    if (fs.existsSync(IDENTITY_FILE)) {
      const raw = JSON.parse(fs.readFileSync(IDENTITY_FILE, 'utf-8'));
      if (raw && raw.dh && raw.ed25519) return raw;
    }
  } catch { /* fall through to create */ }
  return null;
}

async function ensureIdentity() {
  const existing = loadIdentity();
  if (existing) return existing;
  const id = await crypto.generateIdentity();
  const record = Object.assign({ id: uuidv4(), createdAt: Date.now() }, id);
  try {
    fs.writeFileSync(IDENTITY_FILE, JSON.stringify(record, null, 2), { mode: 0o600 });
  } catch (e) {
    // 写盘失败不应阻断 mesh 启动；返回内存身份（重启后重新生成）
    console.warn('[mesh] 无法持久化节点身份：', e.message);
  }
  return record;
}

// 仅取公钥（供 presence 广播节点标识），绝不外泄私钥。
function publicNodeId() {
  const id = loadIdentity();
  return id ? id.ed25519.pub : null;
}

module.exports = { ensureIdentity, loadIdentity, meshDir, publicNodeId, IDENTITY_FILE };
