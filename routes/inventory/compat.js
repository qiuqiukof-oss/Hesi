/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Compat — 宿主能力探测与版本适配层（v1.2 硬约束）
//
// 进销存必须是独立可移植模块：整体拷入 Hesi v0.7.x–v0.8.1 个人版
// 同样可用。宿主版本差异由本层屏蔽：
//   1. 权限：v0.9.2+ 有 requireRoleByMethod → 用之；旧版降级自带中间件
//   2. 审批：v0.9.1+ 有 lib/approvals → 用 withOwnerApproval；缺失直接执行
//      （个人版回环单机本就免审批，与 Hesi「本地模式自动放行」语义一致）
//   3. 数据目录：宿主有 lib/config → 用其 DATA_DIR（HESI_DATA_DIR || 仓库 data/）；
//      缺失（旧版/独立拷贝）回退 <cwd>/data
//   4. 实时广播：workspace-sync 缺失时跳过（前端刷新拉取兜底）
//
// 红线：零新增 npm 依赖；不 import 宿主 v0.9.x 专属模块（automations/experts 等）。
// ============================================================

'use strict';

const path = require("path");

// ── 能力探测（全部 try/require，缺能力返回 null）──
let _session = null;
let _approvals = null;
let _workspaceSync = null;
let _config = null;
try { _session = require('../../lib/auth/session'); } catch { _session = null; }
try { _approvals = require('../../lib/approvals'); } catch { _approvals = null; }
try { _workspaceSync = require('../../lib/workspace-sync'); } catch { _workspaceSync = null; }
try { _config = require('../../lib/config'); } catch { _config = null; }

const HAS_METHOD_PERM = !!( _session && typeof _session.requireRoleByMethod === 'function');
const HAS_APPROVALS = !!(_approvals && typeof _approvals.withOwnerApproval === 'function');
const HAS_SYNC = !!(_workspaceSync && typeof _workspaceSync.publishThrottled === 'function');

/**
 * 数据根目录（v1.2 R：宿主有 lib/config → DATA_DIR；缺失回退 HESI_DATA_DIR || cwd/data）。
 * @param {string} [cwd]
 * @returns {string} <dataRoot>/inventory
 */
function inventoryDataDir(cwd) {
  const root = _config
    ? _config.DATA_DIR
    : (process.env.HESI_DATA_DIR
        ? path.resolve(process.env.HESI_DATA_DIR)
        : path.join(cwd || process.cwd(), 'data'));
  return path.join(root, 'inventory');
}

/**
 * 权限挂载（版本适配）：优先宿主 requireRoleByMethod，旧版降级自带中间件。
 * 旧版（无方法级权限）语义：读=可登录可见；写=user 及以上。
 * @param {string} writePermission 写权限字符串（新版用）
 * @param {string} readPermission  读权限字符串（新版用）
 * @returns {Function} express 中间件
 */
function guard(writePermission, readPermission) {
  if (HAS_METHOD_PERM) {
    return _session.requireRoleByMethod(writePermission, readPermission);
  }
  // 降级：读=已登录即可；写=user/leader/admin（rbac 语义子集）
  return function legacyGuard(req, res, next) {
    const u = req.user || req.sessionUser || null;
    if (!u) return res.status(401).json({ ok: false, error: 'unauthorized' });
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const role = u.role || 'viewer';
    if (role === 'admin' || role === 'leader' || role === 'user') return next();
    return res.status(403).json({ ok: false, error: 'Insufficient permissions' });
  };
}

/**
 * 审批桥（版本适配）：有 approvals → 返回 withOwnerApproval 包装；无 → null（直接执行）。
 * @returns {{ withOwnerApproval: Function|null, hasApprovals: boolean }}
 */
function approvalBridge() {
  return {
    hasApprovals: HAS_APPROVALS,
    withOwnerApproval: HAS_APPROVALS
      ? (opts) => _approvals.withOwnerApproval(opts)
      : null,
  };
}

/**
 * 实时广播（版本适配）：有 workspace-sync → 返回 publishThrottled；无 → noop。
 * @returns {Function} (channel, payload) => void
 */
function broadcaster() {
  if (!HAS_SYNC) return () => {};
  const sync = _workspaceSync.getInstance ? _workspaceSync.getInstance() : _workspaceSync;
  return (channel, payload) => {
    try { sync.publishThrottled(channel, payload); } catch { /* 广播失败不影响主流程 */ }
  };
}

module.exports = {
  inventoryDataDir,
  guard,
  approvalBridge,
  broadcaster,
  HAS_METHOD_PERM,
  HAS_APPROVALS,
  HAS_SYNC,
  capabilities: { methodPerm: HAS_METHOD_PERM, approvals: HAS_APPROVALS, sync: HAS_SYNC },
};
