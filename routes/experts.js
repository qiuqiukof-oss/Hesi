/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Experts Router — 把 WorkBuddy 专家暴露为 Hesi 原生、可选用的角色。
// 与 skills / mcp-connectors 同源：连接器可接入调用，技能/专家已摄入为本机指令库。
//
// 方案 §3.2：GET 走 config:read（全员可见），POST 写走 config:write（仅 admin）。
// 挂载三件套由 routes/index.js 统一提供（requireToken + requireAuth + requireRoleByMethod）。
// ============================================================
const express = require('express');
const expertRegistry = require('../ws/experts');

function createRouter() {
  const router = express.Router();

  // 列出全部专家（含内置、自定义与 wb-import），支持 ?source=&q= 过滤
  router.get('/', (req, res) => {
    try {
      const source = req.query.source || '';
      const q = req.query.q || '';
      const experts = expertRegistry.list({ source, q });
      res.json({
        ok: true,
        experts,
        total: experts.length,
        filter: { source, q },
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 重新播种内置专家（保留自定义）
  router.post('/ingest', (req, res) => {
    try {
      const catalog = expertRegistry.reingest();
      res.json({ ok: true, count: catalog.experts.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 获取单个专家（含完整 persona 与 wb 元数据）
  router.get('/:id', (req, res) => {
    try {
      const e = expertRegistry.get(req.params.id);
      if (!e) return res.status(404).json({ ok: false, error: 'expert not found' });
      res.json({ ok: true, expert: e });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 获取专家头像（返回 PNG 图片；无头像 404）
  router.get('/:id/avatar', (req, res) => {
    try {
      const p = expertRegistry.avatarPath(req.params.id);
      if (!p) return res.status(404).json({ ok: false, error: 'avatar not found' });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(p);
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 新增/覆盖自定义专家
  router.post('/', (req, res) => {
    try {
      const body = req.body || {};
      if (!body.id || !body.name) return res.status(400).json({ ok: false, error: 'id and name required' });
      const expert = expertRegistry.addExpert({
        id: body.id,
        name: body.name,
        nameEn: body.nameEn,
        icon: body.icon,
        description: body.description,
        persona: body.persona,
        color: body.color,
        allowedSkills: body.allowedSkills,
        allowedConnectors: body.allowedConnectors,
      });
      res.json({ ok: true, expert });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

module.exports = { createRouter };
