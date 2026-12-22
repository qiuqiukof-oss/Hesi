/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 内容工作区（Workspace）REST + 页面路由 —— P0 基座
// 挂载方式与其他本地功能（tables / mesh）一致：不带 requireToken（本地回环 +
// localOriginGuard 已防护），保证本地模式下开箱即用。
const express = require('express');
const path = require('path');
const nodes = require('../lib/workspace-nodes');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../lib/http-error');

function createRouter({ workspaceHub } = {}) {
  const router = express.Router();

  // 节点变更广播（P1 实时协作）：写操作后通知订阅端。列表变更走
  // workspace:list（工作区页刷新列表），文档内容走 doc:<id>（doc 页重拉）。
  // 节流由 WorkspaceHub.publishThrottled 负责；广播失败不影响写结果。
  function publish(channel, hint) {
    if (!workspaceHub) return;
    try {
      workspaceHub.publishThrottled(channel, {
        type: 'wsync:update',
        channel,
        updatedAt: Date.now(),
        hint,
      });
    } catch (e) { /* best-effort */ }
  }
  function publishList() { publish('workspace:list', { op: 'list' }); }
  function publishDoc(id) { publish(`doc:${id}`, { op: 'content' }); }

  router.get('/workspace-nodes', (req, res) => {
    res.json({ nodes: nodes.listNodes() });
  });

  // 集合级路由必须放在 /:id 参数路由之前，否则会被 :id 抢先匹配
  router.get('/workspace-nodes/tags', (req, res) => {
    res.json({ tags: nodes.getAllTags() });
  });

  router.get('/workspace-nodes/graph', (req, res) => {
    res.json(nodes.getGraph());
  });

  // ── P3 · 知识库搜索（L1 BM25 + 可选 L2 向量重排）──
  // 集合级路由必须放在 /:id 参数路由之前，否则会被 :id 抢先匹配
  router.get('/workspace-nodes/search', async (req, res) => {
    const q = String(req.query.q || '');
    const semantic = req.query.semantic === '1' || req.query.semantic === 'true';
    const topK = parseInt(req.query.topK || '10', 10) || 10;
    const offset = parseInt(req.query.offset || '0', 10) || 0;
    try {
      const results = nodes.searchNotes(q, { topK, offset, semantic });
      res.json({ results, semantic, offset, embeddingEnabled: nodes.embeddingEnabled() });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  router.get('/workspace-nodes/:id', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n) return res.status(404).json({ error: 'node not found' });
    res.json({ node: n });
  });

  router.post('/workspace-nodes', (req, res) => {
    const { kind, name } = (req.body || {});
    try {
      const n = nodes.createNode({ kind, name });
      publishList();
      res.json({ ok: true, node: n });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  router.put('/workspace-nodes/:id', (req, res) => {
    const { name, realtime } = (req.body || {});
    const n = nodes.updateNodeMeta(req.params.id, { name, realtime });
    if (!n) return res.status(404).json({ error: 'node not found' });
    publishList();
    res.json({ ok: true, node: n });
  });

  router.post('/workspace-nodes/reindex-vec', async (req, res) => {
    try {
      const r = await nodes.reindexVectors();
      res.json({ ok: true, ...r });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  // 按 ref 反查节点（实时同步：表格/文档/deck 都能定位到 nodeId）
  router.get('/workspace-nodes/by-ref/:ref', (req, res) => {
    const n = nodes.findByRef(decodeURIComponent(req.params.ref));
    if (!n) return res.status(404).json({ error: 'node not found' });
    res.json({ node: n });
  });

  // 把已有外部对象（如 Bitable）登记为工作区节点（实时协作开启时按需创建）
  router.post('/workspace-nodes/register', (req, res) => {
    const { ref, kind, name } = (req.body || {});
    try {
      const n = nodes.registerRefNode({ ref, kind, name });
      publishList();
      res.json({ ok: true, node: n });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // ── P5 · deck 导出 PPTX（无依赖 OOXML 打包）──
  router.get('/workspace-nodes/:id/export-pptx', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n || n.kind !== 'deck') return res.status(404).json({ error: 'deck not found' });
    try {
      const exportPptx = require('../lib/pptx-export');
      const buf = exportPptx(nodes.readDeck(n.id));
      const asciiName = `${(n.name || 'presentation').replace(/[^\p{L}\p{N}_-]/gu, '_').replace(/[^\x20-\x7e]/g, '') || 'presentation'  }.pptx`;
      const utfName = encodeURIComponent(`${n.name || 'presentation'}.pptx`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
      res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${utfName}`);
      res.send(Buffer.from(buf));
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  router.delete('/workspace-nodes/:id', (req, res) => {
    const ok = nodes.deleteNode(req.params.id);
    publishList();
    res.json({ ok });
  });

  // 内容读写（doc=md，deck=json 文本）
  router.get('/workspace-nodes/:id/content', (req, res) => {
    const c = nodes.readContent(req.params.id);
    if (c === null) return res.status(404).json({ error: 'no content' });
    res.json({ content: c });
  });

  router.put('/workspace-nodes/:id/content', (req, res) => {
    const { content, baseVersion } = (req.body || {});
    const result = nodes.writeContent(req.params.id, content, baseVersion);
    if (result === false) return res.status(404).json({ error: 'node not found' });
    if (result && result.conflict) {
      return res.status(409).json({ ok: false, conflict: true, error: '文档已被他人修改，请刷新后重试', current: result.current });
    }
    publishDoc(req.params.id);
    res.json({ ok: true, version: result.version });
  });

  // ── P2 · 版本历史 / 回滚（写前快照，保留最近 20 版）──
  router.get('/workspace-nodes/:id/versions', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n) return res.status(404).json({ error: 'node not found' });
    res.json({ versions: nodes.listVersions(req.params.id) });
  });

  router.post('/workspace-nodes/:id/restore', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n) return res.status(404).json({ error: 'node not found' });
    const ok = nodes.restoreVersion(req.params.id, req.body && req.body.ts);
    if (!ok) return res.status(400).json({ error: '版本不存在或回滚失败' });
    publishDoc(req.params.id);
    res.json({ ok: true });
  });

  // ── P1/P2 · Obsidian 链接 / 标签 / 关系图 ──
  router.get('/workspace-nodes/:id/links', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n) return res.status(404).json({ error: 'node not found' });
    res.json({ links: nodes.getNodeLinks(req.params.id) });
  });

  router.get('/workspace-nodes/:id/tags', (req, res) => {
    const n = nodes.getNode(req.params.id);
    if (!n) return res.status(404).json({ error: 'node not found' });
    const c = nodes.readContent(req.params.id);
    res.json({ tags: c == null ? [] : nodes.extractTags(c) });
  });

  return router;
}

function setupPageRoutes(app) {
  app.get('/workspace', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'workspace.html'));
  });
  app.get('/doc/:id', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'doc.html'));
  });
  app.get('/deck/:id', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'deck.html'));
  });
}

module.exports = { createRouter, setupPageRoutes };
