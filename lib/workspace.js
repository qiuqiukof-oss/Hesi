/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Global workspace directory — single source of truth for:
//   - default cwd of newly spawned terminals (ws-handler.js / ws/pty.js)
//   - default cwd of AI tool exec / file ops (routes/tools.js)
// Settable at runtime via POST /api/workspace (requires token on non-loopback).
// ============================================================
const path = require('path');
const fs = require('fs');
const { DATA_DIR, dataPath } = require('./config');

// 工作区持久化（2026-08-05 修复）：此前纯内存，重启服务必回 process.cwd()。
// 存 data/workspace.json（data/ 不入库），setWorkspace 写盘，启动时读盘恢复。
// G5 收敛：经 lib/config dataPath() 取路径，HESI_DATA_DIR 生效。
const WORKSPACE_FILE = dataPath('workspace.json');

// ── per-user 个人工作区（MCP 桥 v2：文件同步先行的锚点）──
// 全局工作区（getWorkspace）是团队共享资产库，保持不变；个人工作区是每个账号
// 自己的数据目录（DATA_DIR/user-workspaces/<uid>/），AI 处理个人任务 + 与员工
// 本机 ~/Hesi 双向同步都在这里。userId 是 crypto.randomUUID()（安全字符），
// 此处仍做白名单校验防目录穿越。
const USER_WS_ROOT = path.join(DATA_DIR, 'user-workspaces');

function safeUserId(userId) {
  const s = String(userId || '').trim();
  return /^[a-zA-Z0-9._-]{1,64}$/.test(s) ? s : null;
}

// ── 团队共享区（2026-08-15 权限平衡方案阶段二 A）──
// 员工可存储位 = 个人工作区（data/user-workspaces/<uid>）已内置在允许根内；
// 如需团队共享目录（云盘/共享盘），管理员设 HESI_SHARED_ROOTS（逗号分隔绝对路径），
// AI 文件工具 / 终端 / CLI Agent 的允许根 = [个人沙箱] + HESI_SHARED_ROOTS。
// 默认空 = 不启用，行为零变化。仅收录存在的目录（无效条目静默跳过）。
function getSharedRoots() {
  const env = String(process.env.HESI_SHARED_ROOTS || '').trim();
  if (!env) return [];
  const out = [];
  for (const s of env.split(',')) {
    const t = String(s || '').trim();
    if (!t) continue;
    try {
      const abs = path.resolve(t);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) out.push(abs);
    } catch { /* 无效条目忽略 */ }
  }
  return out;
}

/**
 * 返回某账号的个人工作区绝对路径（不存在则创建）。
 * @param {string} userId
 * @returns {string}
 */
function getUserWorkspace(userId) {
  const key = safeUserId(userId);
  if (!key) throw new Error('invalid user id for workspace');
  const dir = path.join(USER_WS_ROOT, key);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** @returns {string|null} 磁盘上持久化的工作区（存在且为目录时），否则 null */
function loadPersisted() {
  try {
    const d = JSON.parse(fs.readFileSync(WORKSPACE_FILE, 'utf-8'));
    if (d && typeof d.dir === 'string' && fs.existsSync(d.dir) && fs.statSync(d.dir).isDirectory()) {
      return d.dir;
    }
  } catch (e) { /* 文件不存在或损坏 → 用默认 */ }
  return null;
}

/** @type {string} */
let _workspace = loadPersisted() || process.cwd();

/** best-effort 写盘；失败不阻断内存态 */
function persist(abs) {
  try {
    const dir = path.dirname(WORKSPACE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(WORKSPACE_FILE, JSON.stringify({ dir: abs, updatedAt: Date.now() }, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[workspace] persist failed (non-fatal):', e.message);
  }
}

/**
 * @returns {string} absolute current workspace directory
 */
function getWorkspace() {
  return _workspace;
}

/**
 * 计算某个身份的「AI 文件工具」作用域根目录（单一事实源）。
 *
 * 设计（见 .workbuddy/11/A-B文件工具沙箱-实施方案.md）：
 *  - admin                                  → 团队共享全局工作区（getWorkspace）
 *  - HESI_TERMINAL_CWD=global 显式覆盖       → 全局（单机自用希望 AI 工具碰全局）
 *  - 其余有效身份（user/viewer/guest/leader）→ 该账号个人工作区
 *                                        data/user-workspaces/<uid>/，实现账号间隔离且
 *                                        不碰共享区；无有效身份（未登录内部自调用降级）回退全局。
 *
 * 这是「非 admin→沙箱」的权威判定，所有 AI 文件工具（终端 cwd / 读写文件 / 列目录）
 * 统一经此收敛，避免分散硬编码。
 * @param {{role?:string, userId?:string}} opts
 * @returns {string}
 */
function resolveToolBaseDir(opts) {
  const role = (opts && opts.role) || 'guest';
  const userId = opts && opts.userId;
  if (role === 'admin' || String(process.env.HESI_TERMINAL_CWD || '').trim() === 'global') {
    return getWorkspace();
  }
  if (userId && userId !== 'local' && userId !== 'system') {
    try {
      return getUserWorkspace(userId);
    } catch (e) {
      // fail-closed（2026-08-13 审查修复）：个人沙箱解析失败**不再回退全局工作区**
      // （非 admin 落全局 = 越权写面）。返回净化后的沙箱路径（目录不存在 → 后续
      // spawn/写操作失败即拒绝），而不是全局目录。
      console.warn('[workspace] resolveToolBaseDir sandbox resolve failed (fail-closed):', e && e.message);
      return sandboxFallbackPath(userId);
    }
  }
  return getWorkspace();
}

/** 净化 userId 后的沙箱路径（fail-closed 回退：宁可路径无效也不落全局；目录不存在时调用方会失败即拒绝）。 */
function sandboxFallbackPath(userId) {
  const safe = String(userId || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  return path.join(USER_WS_ROOT, safe || 'invalid-user');
}

/**
 * Set the global workspace directory.
 * @param {string} dir - directory path (absolute or relative to cwd)
 * @returns {string} absolute resolved, validated path
 * @throws {Error} if dir does not exist or is not a directory
 */
function setWorkspace(dir) {
  if (!dir || typeof dir !== 'string') {
    throw new Error('workspace directory is required');
  }
  const abs = path.resolve(dir);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    throw new Error(`workspace directory does not exist: ${  abs}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`workspace path is not a directory: ${  abs}`);
  }
  _workspace = abs;
  persist(abs);
  // 换工作区后异步重建工作区文件索引（best-effort，总开关 HESI_WORKSPACE_INDEX）。
  // 懒加载避免与 workspace-index 的循环依赖；失败仅 warn，不影响工作区设置。
  try {
    const wsi = require('./workspace-index');
    if (wsi.isEnabled()) wsi.rebuildAsync(abs);
  } catch (e) {
    console.warn('[workspace] index rebuild skipped (non-fatal):', e && e.message);
  }
  return abs;
}

/**
 * 计算 CLI Agent / 交互式终端的启动 cwd（执行面收敛单一事实源）。
 * admin / 未鉴本机（id 缺失或 'system'/'local'）→ 全局工作区（机主/运维自由）；
 * 其余有效身份（user/viewer/guest/leader）→ 本人个人沙箱，实现账号间隔离。
 *
 * 与 resolveToolBaseDir 同源（均收口到本模块），供 ws/agent.js、ws-handler.js、
 * ws/orchestrator.js 三处启动 PTY 时统一调用，避免分散硬编码导致漂移。
 * @param {{role?:string, userId?:string}} opts
 * @returns {string}
 */
function resolveAgentCwd(opts) {
  const role = (opts && opts.role) || 'guest';
  const userId = opts && opts.userId;
  const isAdmin = role === 'admin';
  if (isAdmin || !userId || userId === 'system' || userId === 'local') {
    return getWorkspace();
  }
  try {
    return getUserWorkspace(userId);
  } catch (e) {
    // fail-closed（2026-08-13 审查修复）：非 admin 沙箱解析失败不再回退全局；
    // 返回净化路径（目录不存在 → pty.spawn ENOENT → 启动被拒）。
    console.warn('[workspace] resolveAgentCwd sandbox resolve failed (fail-closed):', e && e.message);
    return sandboxFallbackPath(userId);
  }
}

module.exports = { getWorkspace, setWorkspace, getUserWorkspace, safeUserId, resolveToolBaseDir, resolveAgentCwd, getSharedRoots };
