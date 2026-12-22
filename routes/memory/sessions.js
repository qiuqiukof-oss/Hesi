/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// /api/memory/sessions — list / create / get / rename / delete sessions.
'use strict';

const express = require('express');
const MemoryStore = require('../../lib/memory');
const schema = require('../../lib/memory/schema');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../../lib/http-error');

const router = express.Router();

/** 当前调用者身份（挂载处 requireAuth 保证存在）。 */
function viewerOf(req) {
  return { userId: (req.user && req.user.id) || '', role: (req.user && req.user.role) || 'guest' };
}

/** Phase2 per-user：会话可见性——无主（ownerId 空，老数据/圆桌共享）或本人；admin 全量。 */
function isVisible(s, viewer) {
  if (viewer.role === 'admin') return true;
  return !s.ownerId || s.ownerId === viewer.userId;
}

/** 批次B-1（审查v4 #1）：对象级可见性——单条路由统一收口（读/写都查）。
 * 不存在或不可见统一 404（不泄露他人会话存在性）；可见则挂 req._session 继续。
 * 圆桌/共享会话（ownerId 空）不受影响。 */
function loadVisible(req, res, next) {
  const viewer = viewerOf(req);
  const s = MemoryStore.get(req.params.id);
  if (!s || !isVisible(s, viewer)) return res.status(404).json({ error: 'session not found' });
  req._session = s;
  next();
}

router.get('/', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const limit = Number.parseInt(req.query.limit, 10) || 0;
  const viewer = viewerOf(req);
  const sessions = MemoryStore.list({ q, limit }).filter((s) => isVisible(s, viewer));
  res.json({ sessions });
});

router.post('/', (req, res) => {
  const { title, model, provider } = req.body || {};
  const id = schema.createSessionId();
  MemoryStore.ensure(id, {
    title: typeof title === 'string' && title.trim() ? title.trim() : '新会话',
    model: model || '',
    provider: provider || '',
    ownerId: (req.user && req.user.id) || '',
  });
  res.status(201).json({ id });
});

// ── Recycle bin (soft-deleted sessions) ──
// These must be declared before '/:id' so '/trash' isn't captured by the
// param route.
router.get('/trash', (req, res) => {
  const viewer = viewerOf(req);
  const sessions = MemoryStore.listTrash().filter((s) => isVisible(s, viewer));
  res.json({ sessions });
});

// 批次B-1：trash 单条操作（restore/purge）走 listTrash 校验归属
// （get() 对 trashed 会话返回 null，不能复用 loadVisible）。
function loadVisibleTrash(req, res, next) {
  const viewer = viewerOf(req);
  const tr = (MemoryStore.listTrash() || []).find((x) => x && x.id === req.params.id);
  if (!tr || !isVisible(tr, viewer)) return res.status(404).json({ error: 'trashed session not found' });
  req._trashSession = tr;
  next();
}

router.post('/trash/:id/restore', loadVisibleTrash, async (req, res) => {
  try {
    const ok = await MemoryStore.restore(req.params.id);
    if (!ok) return res.status(404).json({ error: 'trashed session not found' });
    res.json({ ok: true });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

router.delete('/trash/:id', loadVisibleTrash, (req, res) => {
  MemoryStore.purge(req.params.id);
  res.json({ ok: true });
});

router.get('/:id', loadVisible, (req, res) => {
  res.json(req._session);
});

// Append messages to an existing session (used by the chat panel after a turn
// finishes, so the AI reply is persisted). Idempotent merge by message id.
router.put('/:id/messages', loadVisible, (req, res) => {
  const { messages } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) {
    return res.status(400).json({ error: '"messages" (non-empty array) is required' });
  }
  try {
    MemoryStore.append(req.params.id, messages);
    res.json({ ok: true });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

router.patch('/:id', loadVisible, (req, res) => {
  const { title } = req.body || {};
  if (typeof title !== 'string' || !title.trim()) {
    return res.status(400).json({ error: '"title" (string) is required' });
  }
  const ok = MemoryStore.rename(req.params.id, title.trim());
  if (!ok) return res.status(404).json({ error: 'session not found' });
  res.json({ ok: true });
});

router.delete('/:id', loadVisible, (req, res) => {
  MemoryStore.remove(req.params.id);
  res.json({ ok: true });
});

// ── M2b (v0.3.1): 会话检查点 / 回滚 ──
router.post('/:id/checkpoint', loadVisible, (req, res) => {
  try {
    const ok = MemoryStore.checkpoint(req.params.id);
    if (!ok) return res.status(404).json({ error: 'session not found' });
    res.json({ ok: true });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

router.post('/:id/rollback', loadVisible, (req, res) => {
  try {
    const { turn } = req.body || {};
    let result;
    if (Number.isInteger(turn)) {
      result = MemoryStore.rollbackTo(req.params.id, turn);
      if (!result) return res.status(404).json({ error: 'checkpoint not found' });
    } else {
      const messages = MemoryStore.rollback(req.params.id);
      if (!messages) return res.status(404).json({ error: 'no checkpoint available' });
      result = { messages };
    }
    res.json({ ok: true, messages: result.messages || [], savings: result.savings || null });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

// ── 多轮回滚：列出某会话的检查点栈 ──
router.get('/:id/checkpoints', loadVisible, (req, res) => {
  try {
    const list = MemoryStore.listCheckpoints(req.params.id);
    res.json({ checkpoints: list });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

// ── P2.1 记忆时间轴：只读聚合 session 时间戳 + 压缩检查点 + 收益记录 ──
// 节点 = 消息（轮次/角色）+ 压缩检查点；按 ts 排序；turnMetrics 作为末尾收益聚合节点。
router.get('/:id/timeline', loadVisible, (req, res) => {
  try {
    const s = req._session;
    const checkpoints = MemoryStore.listCheckpoints(req.params.id) || [];
    const messages = Array.isArray(s.messages) ? s.messages : [];
    const turnMetrics = Array.isArray(s.turnMetrics) ? s.turnMetrics : [];
    const events = [];
    for (const m of messages) {
      events.push({
        kind: 'message',
        role: m.role || 'unknown',
        ts: m.ts || 0,
        id: m.id || null,
        preview: typeof m.content === 'string' ? m.content.slice(0, 240) : '',
        tokens: m.tokens || 0,
      });
    }
    for (const c of checkpoints) {
      events.push({ kind: 'checkpoint', ts: c.ts || 0, seq: c.seq, label: c.label || '' });
    }
    events.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const turns = turnMetrics.map((t, i) => ({
      index: i,
      estSaved: t.estSaved || 0,
      actualUsed: t.actualUsed || 0,
    }));
    res.json({
      sessionId: s.id,
      title: s.title || '',
      createdAt: s.createdAt || 0,
      updatedAt: s.updatedAt || 0,
      model: s.model || '',
      events,
      turns,
    });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

// Phase 2：回滚前的文件副作用预览（供前端二次确认弹窗列出将还原/删除的文件）
router.get('/:id/rollback-preview', loadVisible, (req, res) => {
  try {
    const seq = parseInt(req.query.seq, 10);
    if (!Number.isFinite(seq)) return res.status(400).json({ error: '"seq" query is required' });
    const files = MemoryStore.getRollbackPreview(req.params.id, seq);
    res.json({ files: files || [] });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

// ── M5 后续增强：追加一轮回合收益到 session.turnMetrics ──
router.post('/:id/turn-metrics', loadVisible, (req, res) => {
  const { metrics } = req.body || {};
  if (!metrics || typeof metrics !== 'object') {
    return res.status(400).json({ error: '"metrics" object is required' });
  }
  try {
    const ok = MemoryStore.appendTurnMetrics(req.params.id, metrics);
    if (!ok) return res.status(404).json({ error: 'session not found' });
    res.json({ ok: true });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

module.exports = router;
