/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Automations Router — 用户定时任务 REST 接口。
//
// 权限矩阵（方案 §3.2）：
//   GET    /                 → config:read + 路由内 owner 过滤（admin/leader 全部，其余仅自己；guest 403）
//   GET    /:id              → config:read + owner（非本人 404 隐藏存在性）
//   POST   /                 → workspaces:write（owner=req.user）
//   PUT    /:id              → workspaces:write + owner（非本人 403）
//   DELETE /:id              → workspaces:write + owner（非本人 403）
//   POST   /:id/run          → workspaces:write + owner（立即执行一次，异步返回）
//   POST   /from-template    → workspaces:write（从模板创建，status 继承 PAUSED）
//   GET    /:id/history      → config:read + owner
// 挂载三件套由 routes/index.js 统一提供（requireToken + requireAuth + requireRoleByMethod）。
// ============================================================
'use strict';

const express = require('express');
const automations = require('../ws/automations');
const automationTemplates = require('../ws/automation-templates');
const { runNow } = require('../lib/schedule-service');

function ensureNotGuest(req, res, next) {
  if (req.user && req.user.role === 'guest') {
    return res.status(403).json({ ok: false, error: '访客无权访问定时任务' });
  }
  next();
}

function createRouter() {
  const router = express.Router();
  router.use(ensureNotGuest);

  // 列表（owner 过滤：admin/leader 全部，其余仅自己）
  router.get('/', (req, res) => {
    try {
      const all = automations.list();
      const visible = req.user.role === 'admin' || req.user.role === 'leader'
        ? all
        : all.filter((a) => automations.canRead(req.user, a));
      res.json({ ok: true, automations: visible, total: visible.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 详情（非本人 404 隐藏存在性）
  router.get('/:id', (req, res) => {
    try {
      const a = automations.get(req.params.id);
      if (!a || !automations.canRead(req.user, a)) {
        return res.status(404).json({ ok: false, error: 'automation not found' });
      }
      res.json({ ok: true, automation: a });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 创建（owner=req.user；默认 ACTIVE）
  router.post('/', (req, res) => {
    try {
      const a = automations.create(req.body || {}, req.user);
      res.json({ ok: true, automation: a });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // 从模板创建（status 继承 PAUSED 防误触发；overrides 可覆盖字段）
  router.post('/from-template', (req, res) => {
    try {
      const body = req.body || {};
      const templateId = body.templateId || '';
      const template = automationTemplates.get(templateId);
      if (!template) return res.status(404).json({ ok: false, error: 'template not found' });
      const a = automations.createFromTemplate(template, body.overrides || {}, req.user);
      res.json({ ok: true, automation: a });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // 更新（owner 或 admin；leader 仅自己）
  router.put('/:id', (req, res) => {
    try {
      const a = automations.get(req.params.id);
      if (!a) return res.status(404).json({ ok: false, error: 'automation not found' });
      if (!automations.canWrite(req.user, a)) {
        return res.status(403).json({ ok: false, error: '无权修改他人的定时任务' });
      }
      const updated = automations.update(req.params.id, req.body || {});
      res.json({ ok: true, automation: updated });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // 删除（owner 或 admin；leader 仅自己）
  router.delete('/:id', (req, res) => {
    try {
      const a = automations.get(req.params.id);
      if (!a) return res.status(404).json({ ok: false, error: 'automation not found' });
      if (!automations.canWrite(req.user, a)) {
        return res.status(403).json({ ok: false, error: '无权删除他人的定时任务' });
      }
      automations.remove(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 立即执行一次（异步触发，返回 started）
  router.post('/:id/run', (req, res) => {
    try {
      const a = automations.get(req.params.id);
      if (!a) return res.status(404).json({ ok: false, error: 'automation not found' });
      if (!automations.canWrite(req.user, a)) {
        return res.status(403).json({ ok: false, error: '无权运行他人的定时任务' });
      }
      runNow(req.params.id, { cwd: process.cwd() }).catch((e) => {
        console.warn(`[automations] 手动运行失败 ${req.params.id}:`, e && e.message);
      });
      res.json({ ok: true, started: true, automationId: req.params.id });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 运行历史（owner 或 admin；leader 可读全部）
  router.get('/:id/history', (req, res) => {
    try {
      const a = automations.get(req.params.id);
      if (!a || !automations.canRead(req.user, a)) {
        return res.status(404).json({ ok: false, error: 'automation not found' });
      }
      const history = automations.listHistory(req.params.id);
      res.json({ ok: true, history });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

module.exports = { createRouter };
