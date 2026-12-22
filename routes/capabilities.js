/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Capabilities discovery endpoint — lets the built-in assistant / terminal
// agent dynamically learn about the "web endpoint" route. Extracted from
// routes/index.js (Phase-2 #7 split). Intentionally tokenless (the built-in
// assistant needs to discover it); remote access is gated by the M1 auth
// baseline when QCLI_ACCESS_TOKEN is set.
// ============================================================
const express = require('express');
const { listWebPaths, getCapabilityBriefing } = require('../ws/web-executor');

/**
 * @returns {import('express').Router}
 */
function createCapabilitiesRouter() {
  const router = express.Router();

  // ── 能力发现端点（无需 token）：让内置助手 / 终端 agent 动态知道「网页端点」这条路 ──
  router.get('/capabilities', (req, res) => {
    res.json({
      ok: true,
      webPaths: listWebPaths(),
      briefing: getCapabilityBriefing(),
      hint: '在 workflow:addTask 的任务上带 executor 字段即可把子任务路由到网页端点。',
    });
  });

  return router;
}

module.exports = createCapabilitiesRouter;
