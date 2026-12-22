/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Memory API router aggregator. Mounted at /api/memory by routes/index.js.
'use strict';

const express = require('express');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../../lib/http-error');
const sessionsRouter = require('./sessions');
const recallRouter = require('./recall');
const compactRouter = require('./compact');
const factsRouter = require('./facts');
const preferencesRouter = require('./preferences');
const MemoryStore = require('../../lib/memory');

function createMemoryRouter() {
  const router = express.Router();
  router.get('/health', (req, res) => res.json({ ok: true, enabled: MemoryStore.enabled }));

  // Import a legacy (pre-memory) message list as the first session.
  // Body: { messages: [{role, content, ...}], meta? }
  router.post('/import', (req, res) => {
    const { messages, meta } = req.body || {};
    if (!Array.isArray(messages) || !messages.length) {
      return res.status(400).json({ error: '"messages" (non-empty array) is required' });
    }
    MemoryStore.importLegacy(messages, meta || {})
      .then((s) => res.status(201).json({ id: s.id, title: s.title }))
      .catch((e) => respondInternalError(req, res, e));
  });

  router.use('/sessions', sessionsRouter);
  router.use('/recall', recallRouter);
  router.use('/compact', compactRouter);
  router.use('/facts', factsRouter);
  router.use('/preferences', preferencesRouter);
  return router;
}

module.exports = { createMemoryRouter };
