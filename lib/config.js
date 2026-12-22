/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Hesi Platform Config — central env wiring for enterprise features
//
// This module is the single place new product-config env vars are read.
// It is intentionally independent from mcp/config.js (which serves the MCP
// subprocess). No external dependencies — pure Node.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// DATA_DIR 默认在仓库内 data/；可用 HESI_DATA_DIR 覆盖（迁移数据盘 / 测试隔离）。
const DATA_DIR = process.env.HESI_DATA_DIR
  ? path.resolve(process.env.HESI_DATA_DIR)
  : path.join(__dirname, '..', 'data');

function ensureDataDir() {
  try { if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true }); }
  catch { /* ignore */ }
}

// ── dataPath() ──
// G5（Phase 4 #5）：data/ 子路径统一从本函数取。此前各模块自行拼
// `path.join(__dirname, '..', 'data', ...)` 或重复读 HESI_DATA_DIR，漂移风险高。
// 例：dataPath('experts') → <DATA_DIR>/experts；dataPath('tables') → <DATA_DIR>/tables。
function dataPath(...segments) {
  return path.join(DATA_DIR, ...segments);
}

// ── AUTH_MODE ──
// 'local'      → 个人/单机模式（默认）：等同 admin，无需登录；适合本机自用。
// 'enterprise' → 企业/多用户模式（A1）：强制账号体系，全员需有效会话；
//                角色闸生效（admin/user/viewer/guest），适合公司局域网部署。
//
// 局域网（公司）场景推荐配置（让团队共享同一台 Hesi 服务端）：
//   AUTH_MODE=enterprise
//   HOST=0.0.0.0                       # 或具体网卡 IP，暴露到局域网（默认仅 loopback）
//   HESI_BOOTSTRAP_ADMIN_USER=...      # 首启引导管理员账号
//   HESI_BOOTSTRAP_ADMIN_PASS=...
//   HESI_DATA_DIR=/path/to/shared      # 可选：数据盘共享 / 迁移
// 说明：企业模式下「全局默认人设档」(POST /api/memory/preferences/profile)
//       仅 config:write（admin）可写，避免任意成员篡改全员 AI 行为。
const AUTH_MODE = (process.env.AUTH_MODE || 'local').toLowerCase();

// ── getAuthMode() ──
// 运行时读取（非加载期快照），供策略判定使用。与 AUTH_MODE 加载期常量分离：
// 启动期配置（HOST / 数据目录等）用 AUTH_MODE 常量；运行期策略（封顶档位、暴露判定、
// evaluate 开关）用本函数，避免测试/运维在运行时注入 AUTH_MODE 时口径漂移。
function getAuthMode() {
  return (process.env.AUTH_MODE || 'local').toLowerCase();
}
function isEnterpriseNow() {
  return getAuthMode() === 'enterprise';
}

// ── SESSION_SECRET ──
// Signs stateless session tokens. Persisted to a 0600 file so tokens survive
// restarts; generated on first run if unset.
let SESSION_SECRET = process.env.SESSION_SECRET || '';
if (!SESSION_SECRET) {
  const secretFile = path.join(DATA_DIR, '.session-secret');
  try {
    if (fs.existsSync(secretFile)) {
      SESSION_SECRET = fs.readFileSync(secretFile, 'utf-8').trim();
    } else {
      ensureDataDir();
      SESSION_SECRET = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, SESSION_SECRET, { mode: 0o600 });
    }
  } catch {
    SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  }
}

const AUDIT_RETENTION_DAYS = parseInt(process.env.AUDIT_RETENTION_DAYS, 10) || 90;
const TELEMETRY_OPT_IN = process.env.TELEMETRY_OPT_IN === '1';

// Audit log path (append-only JSONL). Falls back to data/audit.jsonl.
const AUDIT_LOG = process.env.QCLI_AUDIT_LOG || path.join(DATA_DIR, 'audit.jsonl');

// License / capability gating (B1)
const LICENSE_MODE = (process.env.HESI_LICENSE_MODE || 'community').toLowerCase();
const LICENSE_FILE = path.join(DATA_DIR, 'license.json');

// Account store (A1)
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');

// Telemetry aggregate store (C1)
const TELEMETRY_FILE = path.join(DATA_DIR, 'telemetry.json');

// First-run bootstrap admin (set via env for headless setup)
const BOOTSTRAP_ADMIN_USER = process.env.HESI_BOOTSTRAP_ADMIN_USER || '';
const BOOTSTRAP_ADMIN_PASS = process.env.HESI_BOOTSTRAP_ADMIN_PASS || '';

// ── Capacity / quota guardrails (enterprise multi-user, wave2 C1-C4) ──
// 全部「只加不收紧」：默认值均 > 现状（agent 4/24 vs 旧 3；PTY 8/40 vs 旧无上限），
// per-user 保证每人至少可用额度，全局硬顶防单用户/异常占满整服。
// 清单集中于此，供 P3 发布说明与 .env.example 引用。
const QCLI_MAX_AGENTS_PER_USER = parseInt(process.env.QCLI_MAX_AGENTS_PER_USER, 10) || 4;   // 每用户并发 Agent（含同步委派 + 异步池）
const QCLI_MAX_AGENTS_GLOBAL = parseInt(process.env.QCLI_MAX_AGENTS_GLOBAL, 10) || 24;       // 全局并发 Agent 硬顶
const QCLI_MAX_PTY_PER_USER = parseInt(process.env.QCLI_MAX_PTY_PER_USER, 10) || 8;          // 每用户 PTY 会话（Agent/终端，含孤儿）
const QCLI_MAX_PTY_GLOBAL = parseInt(process.env.QCLI_MAX_PTY_GLOBAL, 10) || 40;             // 全局 PTY 会话硬顶
const HESI_WS_MAX_CONNECTIONS_PER_USER = parseInt(process.env.HESI_WS_MAX_CONNECTIONS_PER_USER, 10) || 40; // 每用户 WS 连接数
const HESI_WS_MAX_CONNECTIONS = parseInt(process.env.HESI_WS_MAX_CONNECTIONS, 10) || 400;     // 全局 WS 连接数
const HESI_WS_MAX_PAYLOAD = parseInt(process.env.HESI_WS_MAX_PAYLOAD, 10) || 100 * 1024 * 1024; // WS 帧上限（100MB，等同 ws 库默认，仅显式化）

module.exports = {
  DATA_DIR,
  dataPath,
  AUTH_MODE,
  getAuthMode,
  isEnterprise: AUTH_MODE === 'enterprise',
  isEnterpriseNow,
  SESSION_SECRET,
  AUDIT_RETENTION_DAYS,
  TELEMETRY_OPT_IN,
  AUDIT_LOG,
  LICENSE_MODE,
  LICENSE_FILE,
  ACCOUNTS_FILE,
  TELEMETRY_FILE,
  BOOTSTRAP_ADMIN_USER,
  BOOTSTRAP_ADMIN_PASS,
  QCLI_MAX_AGENTS_PER_USER,
  QCLI_MAX_AGENTS_GLOBAL,
  QCLI_MAX_PTY_PER_USER,
  QCLI_MAX_PTY_GLOBAL,
  HESI_WS_MAX_CONNECTIONS_PER_USER,
  HESI_WS_MAX_CONNECTIONS,
  HESI_WS_MAX_PAYLOAD,
};
