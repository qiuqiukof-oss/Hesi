/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// KB-Bridge 鉴权 token 持久化
//
// 知识库桥（kb-bridge，端口 8900）默认随主服务一起拉起。此前 token 默认为空，
// 意味着本机任意进程都能无鉴权读取知识库（见审计 F-IMPACT N1）。这里把「首启
// 生成随机 token 并落盘到 data/kb-bridge.token」收敛为单一来源：
//   - 所有拉起方（tray / hesi up）生成或读取同一个 token，注入 KB_BRIDGE_TOKEN；
//   - kb-bridge 服务端读取同一 token 做 Bearer 校验；
//   - 内置 kb_search 工具读取同一 token 附带 Authorization 头。
// token 文件位于 data/（已被 .gitignore 忽略），不会进入版本库。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dataPath } = require('./config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const TOKEN_FILE = dataPath('kb-bridge.token');

function readKbBridgeToken() {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * 读取已有 token；若不存在则生成随机 token 并原子落盘（首启）。
 * @returns {string} 当前生效的 KB-Bridge token（可能为空，仅当落盘失败）
 */
function ensureKbBridgeToken() {
  const existing = readKbBridgeToken();
  if (existing) return existing;
  const token = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    const tmp = `${TOKEN_FILE}.tmp`;
    fs.writeFileSync(tmp, token);
    fs.renameSync(tmp, TOKEN_FILE);
  } catch {
    // 落盘失败不应阻断启动；返回内存中的 token（本次进程内仍可用）。
    return token;
  }
  return token;
}

module.exports = { readKbBridgeToken, ensureKbBridgeToken, TOKEN_FILE };
