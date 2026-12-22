/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 首启安全引导（P0-4）
//
// 当未设置 QCLI_ACCESS_TOKEN 时，生成并持久化一个"建议访问令牌"，
// 让用户在局域网 / 公网暴露场景下能快速启用访问控制，避免"裸奔"。
// 设计要点：
//   - 本地回环开放模式（默认、无 token）不强制、不打扰——仅打印一行 info。
//   - 非回环暴露（HOST=0.0.0.0 等）且无 token → 打印醒目 WARN + 具体命令。
//   - 生成的令牌稳定：已写入 data/hesi.env 则复用，避免每次重启都变。
//   - data/hesi.env 落在 gitignore 的 data/ 下，不会污染仓库。
//   - 本模块只"建议"，不自动注入运行环境；用户需 source / 设 env 后重启才能真正生效
//     （access-auth 在模块加载时读 QCLI_ACCESS_TOKEN）。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./config');

const SUGGEST_FILE = path.join(DATA_DIR, 'hesi.env');

function genToken() {
  return crypto.randomBytes(24).toString('hex');
}

/**
 * 读取或生成"建议 token"（稳定：已存在则复用）。
 * 生成的令牌会写入 data/hesi.env 方便 `source`。
 * @returns {string}
 */
function getSuggestedToken() {
  try {
    if (fs.existsSync(SUGGEST_FILE)) {
      const txt = fs.readFileSync(SUGGEST_FILE, 'utf-8');
      const m = txt.match(/QCLI_ACCESS_TOKEN\s*=\s*(\S+)/);
      if (m && m[1]) return m[1];
    }
  } catch { /* ignore */ }
  const token = genToken();
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      SUGGEST_FILE,
      `# 自动生成的建议访问令牌（首次启动引导）。\n` +
      `# 复制下面一行到启动环境，或 source 本文件后重启服务即可生效。\n` +
      `QCLI_ACCESS_TOKEN=${token}\n`,
      'utf-8',
    );
  } catch { /* ignore */ }
  return token;
}

/**
 * 生成面向控制台的引导文案。
 *
 * 按暴露分级给出不同措辞——此前只有"公网 / 0.0.0.0"会走告警分支，绑定到
 * 192.168.x.x 反而会打印"仅本机回环可访问"，与事实相反（见 lib/exposure.js）。
 *
 * @param {{level:'loopback'|'lan'|'public', token:string, host:string}} opts
 * @returns {string[]} 每一行一条
 */
function formatGuidance({ level, token, host }) {
  const lines = [];
  if (level === 'loopback') {
    lines.push('[info] 本地开放模式（未设置 QCLI_ACCESS_TOKEN）：仅本机回环可访问，适合个人使用。');
    lines.push(`       如需远程 / 局域网访问，建议设置令牌：export QCLI_ACCESS_TOKEN=${  token}`);
    return lines;
  }

  const who = level === 'lan' ? '同一局域网内的任何人' : '任何能路由到本机的人';
  lines.push('');
  lines.push(`[SECURITY] 检测到服务绑定到非回环地址（${  host  }），但未设置 QCLI_ACCESS_TOKEN。`);
  lines.push(`           ${  who  }都能无令牌访问终端 / 文件系统 / 连接器。请立即设置访问令牌：`);
  lines.push('');
  lines.push(`   export QCLI_ACCESS_TOKEN=${  token}`);
  lines.push('   # 或写入 .env / 启动环境后重启服务');
  lines.push('');
  lines.push('   # 已自动写入 data/hesi.env，可执行：source data/hesi.env && <启动命令>');
  lines.push('');
  return lines;
}

module.exports = { getSuggestedToken, formatGuidance, SUGGEST_FILE };
