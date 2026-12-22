/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Workspace route — get / set the global working directory.
// The workspace drives the default cwd of new terminals and
// AI tool exec / file ops (see lib/workspace.js).
// ============================================================
const express = require('express');
const { getWorkspace, setWorkspace } = require('../lib/workspace');
const workspaceIndex = require('../lib/workspace-index');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../lib/http-error');

/**
 * Create an Express router for workspace endpoints.
 * @returns {express.Router}
 */
function createRouter() {
  const router = express.Router();

  // GET /api/workspace → current workspace directory
  router.get('/workspace', (req, res) => {
    res.json({ workspace: getWorkspace() });
  });

  // POST /api/workspace  Body: { dir }
  // Sets the global workspace. Requires a valid access token off-loopback
  // (mounted under requireToken in routes/index.js).
  router.post('/workspace', (req, res) => {
    const { dir } = (req.body || {});
    if (!dir || typeof dir !== 'string' || dir.trim().length === 0) {
      return res.status(400).json({ error: 'dir is required (absolute or relative path)' });
    }
    try {
      const abs = setWorkspace(dir);
      return res.json({ workspace: abs });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  });

  // GET /api/workspace/index → 索引状态（是否启用 / 当前工作区 / 文件数 / 是否 stale）
  router.get('/workspace/index', (req, res) => {
    res.json(workspaceIndex.getStatus());
  });

  // POST /api/workspace/index/rebuild → 立即按需重建索引（需启用总开关）
  router.post('/workspace/index/rebuild', async (req, res) => {
    if (!workspaceIndex.isEnabled()) {
      return res.status(400).json({ error: 'workspace index disabled (set HESI_WORKSPACE_INDEX=1)' });
    }
    try {
      const idx = await workspaceIndex.rebuild(getWorkspace());
      return res.json({ ok: true, files: idx ? idx.files : 0, workspace: idx ? idx.workspace : null });
    } catch (e) {
      return respondInternalError(req, res, e);
    }
  });

  return router;
}

module.exports = { createRouter };
