/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 全局功能开关 API（2026-08-14）
// ------------------------------------------------------------
// GET  /api/features/page-entries        — 入口开关列表（登录即可读，前端渲染用）
// PUT  /api/features/page-entries/:id    — 启用/关闭某入口（仅 admin）
// ============================================================
const express = require('express');
const flags = require('../lib/feature-flags');

function createRouter() {
  const router = express.Router();

  router.get('/page-entries', (req, res) => {
    res.json({ ok: true, entries: flags.listEntries() });
  });

  router.put('/page-entries/:id', (req, res) => {
    try {
      const role = (req.user && req.user.role) || 'guest';
      if (role !== 'admin') {
        return res.status(403).json({ error: '仅管理员可配置入口开关', hint: '请使用 admin 账号操作' });
      }
      const enabled = !!(req.body && req.body.enabled);
      const r = flags.setEntry(req.params.id, enabled);
      res.json({ ok: true, entry: r });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  return router;
}

module.exports = { createRouter };
