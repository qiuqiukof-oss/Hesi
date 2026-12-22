/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// User Settings Router — per-user 轻量设置（Phase2 per-user）
//
// GET /api/settings/theme  → 当前登录用户主题（无则 null）
// PUT /api/settings/theme  → 保存当前登录用户主题 { theme }
//
// 挂在 requireAuth 之上（任何登录用户可存取**自己的**设置）；与主 settings 路由
// （config:write 闸）分开，避免普通用户被挡。userId 一律取 req.user.id，不信任前端。
// ============================================================
'use strict';

const express = require('express');
const userSettings = require('../lib/user-settings');
const { respondInternalError } = require('../lib/http-error');

function createUserSettingsRouter() {
  const router = express.Router();

  router.get('/settings/theme', (req, res) => {
    const uid = (req.user && req.user.id) || 'local';
    res.json({ theme: userSettings.getTheme(uid) });
  });

  router.put('/settings/theme', (req, res) => {
    try {
      const uid = (req.user && req.user.id) || 'local';
      const theme = userSettings.setTheme(uid, req.body && req.body.theme);
      if (!theme) return res.status(400).json({ error: 'invalid theme (仅支持 light/dark)' });
      res.json({ theme });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  // ── Phase3：个人人设覆盖档（per-user，覆盖全局默认档的字段）──
  router.get('/settings/profile', (req, res) => {
    const uid = (req.user && req.user.id) || 'local';
    res.json({ profile: userSettings.getProfile(uid) });
  });

  router.put('/settings/profile', (req, res) => {
    try {
      const uid = (req.user && req.user.id) || 'local';
      const profile = userSettings.setProfile(uid, req.body && req.body.profile);
      res.json({ profile });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  // ── 里程碑 Layer1：个人 LLM 提供商（BYOK）──
  // GET 不返回 apiKey 明文（仅 hasKey）；PUT 允许留空 apiKey 表示「保留原值」。
  // providers：注册表 id+name 列表（公开可读，供前端个人模型下拉，不落 config:write 闸）。
  router.get('/settings/llm', (req, res) => {
    const uid = (req.user && req.user.id) || 'local';
    const l = userSettings.getLLM(uid);
    const defs = (require('../lib/llm-provider/provider-config').getAllDefs() || [])
      .map((d) => ({ id: d.id, name: d.name || d.id }));
    res.json(Object.assign(
      l
        ? { provider: l.provider, baseUrl: l.baseUrl || '', model: l.model || '', hasKey: !!l.apiKey }
        : { provider: '', baseUrl: '', model: '', hasKey: false },
      { providers: defs }
    ));
  });

  router.put('/settings/llm', (req, res) => {
    try {
      const uid = (req.user && req.user.id) || 'local';
      const body = (req.body && req.body.llm) || req.body || {};
      if (body && body.reset) { userSettings.clearLLM(uid); return res.json({ ok: true, cleared: true }); }
      const saved = userSettings.setLLM(uid, body);
      if (!saved) return res.status(400).json({ error: 'invalid provider（须为已注册 provider 或 http(s) 地址）' });
      res.json({ ok: true, llm: saved });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  return router;
}

module.exports = { createUserSettingsRouter };
