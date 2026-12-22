/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Automation Templates Router — 自动化任务模板（内置 12 只读 + 用户自定义）。
//
// 权限矩阵（方案 §3.4）：
//   GET    /       → config:read（内置全部 + 自己的自定义；guest 403）
//   POST   /       → workspaces:write（保存自定义模板，owner=req.user）
//   DELETE /:id    → workspaces:write + owner（内置模板 403 禁止删）
// 挂载三件套由 routes/index.js 统一提供。
// ============================================================
'use strict';

const express = require('express');
const automationTemplates = require('../ws/automation-templates');

function ensureNotGuest(req, res, next) {
  if (req.user && req.user.role === 'guest') {
    return res.status(403).json({ ok: false, error: '访客无权访问模板库' });
  }
  next();
}

function createRouter() {
  const router = express.Router();
  router.use(ensureNotGuest);

  // 模板列表：内置全部 + 自己的自定义
  router.get('/', (req, res) => {
    try {
      const templates = automationTemplates.list(req.user);
      res.json({ ok: true, templates, total: templates.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 保存用户自定义模板（status 恒 PAUSED；owner=req.user）
  router.post('/', (req, res) => {
    try {
      const t = automationTemplates.create(req.body || {}, req.user);
      res.json({ ok: true, template: t });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // 删除自定义模板（内置模板 403 禁止删；非本人 404 隐藏存在性）
  router.delete('/:id', (req, res) => {
    try {
      const t = automationTemplates.get(req.params.id);
      if (!t) return res.status(404).json({ ok: false, error: 'template not found' });
      if (t.builtin) {
        return res.status(403).json({ ok: false, error: '内置模板为只读，不可删除' });
      }
      if (!t.owner || t.owner.id !== req.user.id) {
        return res.status(404).json({ ok: false, error: 'template not found' });
      }
      automationTemplates.remove(req.params.id, req.user);
      res.json({ ok: true });
    } catch (e) {
      res.status(e && e.code === 'BUILTIN_READONLY' ? 403 : 500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

module.exports = { createRouter };
