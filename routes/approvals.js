/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 老板/部门领导审批 REST 接口（锁② 的老板侧）
//   GET  /api/approvals            列出审批（pending 优先）
//   POST /api/approvals/:id/approve 老板/部门领导批准 → 真实执行并回传结果
//   POST /api/approvals/:id/reject  老板/部门领导驳回
// 老板(admin) 与部门领导(leader) 均可访问；本地/个人模式 requireAuth 短路为 admin，行为不变。
// 批准路径复用 lib/approvals 的 applyApproval，避免与发起端逻辑分叉。
// ============================================================
'use strict';

const express = require('express');
const approvals = require('../lib/approvals');
const { requireAuth } = require('../lib/auth/session');
const { AUTH_MODE } = require('../lib/config');

// 老板(admin) 或部门领导(leader) 可访问审批面板；其余角色 403。
// 本地/个人模式 requireAuth 短路为 admin，故恒放行。
function ensureManager(req, res, next) {
  if (AUTH_MODE !== 'enterprise') return next();
  const role = req.user && req.user.role;
  if (role === 'admin' || role === 'leader') return next();
  return res.status(403).json({ error: '仅老板或部门领导可访问待审批' });
}

function createRouter() {
  const router = express.Router();

  router.get('/', requireAuth, ensureManager, (req, res) => {
    res.json({ approvals: approvals.list() });
  });

  router.post('/:id/approve', requireAuth, ensureManager, (req, res) => {
    const rec = approvals.resolve(req.params.id, true, req.user && req.user.username);
    if (!rec) return res.status(404).json({ error: 'approval not found or already resolved' });
    let result;
    try {
      result = approvals.applyApproval(rec.action, rec.params);
    } catch (e) {
      return res.status(500).json({ error: e.message, approval: rec });
    }
    res.json({ approval: rec, result });
  });

  router.post('/:id/reject', requireAuth, ensureManager, (req, res) => {
    const rec = approvals.resolve(req.params.id, false, req.user && req.user.username);
    if (!rec) return res.status(404).json({ error: 'approval not found or already resolved' });
    res.json({ approval: rec });
  });

  return router;
}

module.exports = { createRouter, ensureManager };
