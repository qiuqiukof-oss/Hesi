/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Expert Market Router — WorkBuddy 专家市场：来源统计 + 触发导入。
//
// 方案 §3.2 权限矩阵：
//   GET  /api/expert-market/summary  → config:read（全员可见）
//   POST /api/expert-market/import   → config:write（仅 admin）
// 挂载三件套由 routes/index.js 统一提供（requireToken + requireAuth + requireRoleByMethod）。
//
// 市场根目录解析顺序：
//   1. 环境变量 HESI_EXPERT_MARKET_DIR（推荐，服务启动前设置）
//   2. 最近一次成功导入时持久化的 data/experts/.market-dir.json
//   3. POST /import 请求体中的 dir（仅本次）
// ============================================================
const express = require('express');
const expertImporter = require('../ws/expert-import');
const expertRegistry = require('../ws/experts');

function createRouter() {
  const router = express.Router();

  // 市场摘要：来源分布 / 已导入 / 未导入清单（仅统计，不写盘）
  router.get('/summary', (req, res) => {
    try {
      const dir = expertImporter.resolveMarketDir();
      if (!dir) {
        return res.json({
          ok: false,
          error: '未配置市场目录：请设置环境变量 HESI_EXPERT_MARKET_DIR，或先成功执行一次导入',
          summary: null,
        });
      }
      const summary = expertImporter.buildMarketSummary(dir);
      res.json({ ok: true, summary });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 触发导入（幂等；force 覆盖变更记录）
  router.post('/import', async (req, res) => {
    try {
      const body = req.body || {};
      const dir = expertImporter.resolveMarketDir() || (body.dir && String(body.dir)) || '';
      if (!dir) {
        return res.status(400).json({
          ok: false,
          error: '缺少市场目录：设置 HESI_EXPERT_MARKET_DIR 或请求体传 dir',
        });
      }
      const report = await expertImporter.importPackages({
        dir,
        force: !!body.force,
        limit: body.limit ? Number(body.limit) : undefined,
      });
      expertImporter.persistMarketDir(dir);
      expertRegistry.invalidateImported();
      res.json({ ok: true, report });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

module.exports = { createRouter };
