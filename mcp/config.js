/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// MCP Config — environment variables with sensible defaults
// ============================================================

/**
 * 判定 Hesi 服务是否跑 HTTPS（与 lib/server-factory.js 同一判定逻辑）。
 * 直接 require server-factory 会形成循环依赖（server-factory 又 require mcp），
 * 故复制其判定核心：显式证书 env 或内置证书存在 → https。
 * 注意：MCP 子进程由父进程 spawn，环境变量继承；服务端启动时若用内置证书
 * 但未设 env，这里无法感知——因此 server.js 启动时应导出 HESI_HTTPS=1 给子进程。
 */
function isHttps() {
  if (process.env.HESI_HTTPS === '1') return true;
  if (process.env.HESI_HTTPS === '0') return false;
  if (process.env.HESI_SSL_CERT || process.env.HESI_SSL_KEY) return true;
  // 内置证书兜底：hesi-certs/server.pem 存在 → https（与 server-factory 一致）
  try {
    const fs = require('fs');
    const path = require('path');
    const certPath = process.env.HESI_CERTS_DIR || path.join(__dirname, '..', 'hesi-certs', 'server.pem');
    return fs.existsSync(certPath);
  } catch { return false; }
}

const config = {
  // ── Hesi API / WS endpoints ──
  // 必须与 server.js 的实际端口一致（默认 4264）。优先用 QCLI_API_URL 覆盖，
  // 否则回退到 process.env.PORT（MCP 子进程从父进程继承该环境变量），
  // 再回退到 4264。切勿硬编码 3001（旧默认值，会导致 MCP 工具全部打错端口）。
  // ⚠️ HTTPS 联动（2026-08-15 修复）：Hesi 默认启用 HTTPS（内置证书兜底）后，
  // MCP 若仍用 http:// 请求 4264 会被 301 重定向 → fetch 失败 → 工具全部「连接未建立」。
  // 与 lib/server-factory.js 同一事实源判定协议，QCLI_API_URL 显式覆盖仍优先。
  apiBase: process.env.QCLI_API_URL || (isHttps() ? `https://127.0.0.1:${process.env.PORT || 4264}/api` : `http://127.0.0.1:${process.env.PORT || 4264}/api`),
  wsUrl: process.env.QCLI_WS_URL || (isHttps() ? `wss://127.0.0.1:${process.env.PORT || 4264}` : `ws://127.0.0.1:${process.env.PORT || 4264}`),

  // ── Session defaults ──
  cmdTimeout: parseInt(process.env.QCLI_CMD_TIMEOUT, 10) || 15000,
  cmdDrainMs: parseInt(process.env.QCLI_CMD_DRAIN, 10) || 2000,
  sessionTtlMs: parseInt(process.env.QCLI_SESSION_TTL, 10) || 900000, // 15 min
  maxSessions: parseInt(process.env.QCLI_MAX_SESSIONS, 10) || 10,
  ringBufferSize: parseInt(process.env.QCLI_RING_BUFFER, 10) || 5000,
  wsConnectTimeoutMs: parseInt(process.env.QCLI_WS_TIMEOUT, 10) || 10000, // 10s

  // ── Security ──
  mcpToken: process.env.QCLI_MCP_TOKEN || "",
  policyPath: process.env.QCLI_POLICY_PATH || "",

  // ── Server metadata ──
  serverName: "qcli-hub",
  serverVersion: "1.2.0",
};

module.exports = config;
