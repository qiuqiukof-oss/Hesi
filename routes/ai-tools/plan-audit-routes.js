/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 审批审计只读端点（Phase 2「好用」）
// 两种口味：JSON 给前端渲染，纯文本给人直接看（浏览器打开即读，无需工具）。
// 单独成文件：plan-routes.js 已逼近单文件反臃肿红线。
'use strict';

const { queryApprovals, renderApprovalsText } = require('../../lib/plan-audit');

function mountAuditRoutes(router) {
  router.get('/audit', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const execId = typeof req.query.execId === 'string' ? req.query.execId : undefined;
    res.json({ ok: true, items: queryApprovals({ execId, since: req.query.since, limit }) });
  });

  router.get('/audit.txt', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const execId = typeof req.query.execId === 'string' ? req.query.execId : undefined;
    res.type('text/plain; charset=utf-8')
      .send(renderApprovalsText(queryApprovals({ execId, since: req.query.since, limit })));
  });
}

module.exports = { mountAuditRoutes };
