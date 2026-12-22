/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Team Workspaces API (B2) — foundational CRUD
// Mounted at /api/workspaces
// ============================================================
const express = require('express');
const teams = require('../lib/teams');
const session = require('../lib/auth/session');
const providerClient = require('../lib/llm-provider/provider-client');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../lib/http-error');

// 协作空间（Workspace）REST 层。
// 提供两类能力：
//  1) 既有：工作区 CRUD / 成员管理（B2 基座，详见 lib/teams.js）。
//  2) 新增：Mesh 会话"人-AI 同线程存档一处"——
//     GET/POST /:id/messages 落盘消息；POST /:id/agent 让 AI 在同一线程接话
//     （复用 providerClient.chat，自动本地/云端回落）。AI 通道为明文，仅供非涉密协作。

// 护栏：人-AI 桥接发给 LLM 的历史窗口。40 条已限条数，再叠加字符硬上限，
// 防止长线程逐轮膨胀 token（请求驱动，非自动循环，故无需摘要）。
const AGENT_HISTORY_LIMIT = 40;
const AGENT_HISTORY_MAX_CHARS = 6000;

// 取最近 limit 条，并在总字符超限时从最旧端裁剪，保留最新的上下文。
function buildAgentHistory(wsId) {
  const hist = teams.listMessages(wsId, AGENT_HISTORY_LIMIT)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content || '' }));
  let total = hist.reduce((s, m) => s + (m.content.length || 0), 0);
  while (total > AGENT_HISTORY_MAX_CHARS && hist.length > 1) {
    const dropped = hist.shift();
    total -= dropped.content.length || 0;
  }
  return hist;
}

function createRouter() {
  const router = express.Router();

  // 批次B-2（审查v4 #2）：协作空间成员校验——admin/owner/成员放行；老数据
  // members 缺失时 fail-closed（仅 owner/admin）。不存在统一 404。
  function requireMember(req, res, next) {
    const w = teams.getWorkspace(req.params.id);
    if (!w) return res.status(404).json({ error: 'workspace not found' });
    const me = req.user && req.user.id;
    const isAdmin = (req.user && req.user.role) === 'admin';
    const isOwner = !!w.ownerId && w.ownerId === me;
    const members = Array.isArray(w.members) ? w.members : [];
    if (isAdmin || isOwner || (me && members.includes(me))) {
      req._workspace = w;
      return next();
    }
    return res.status(403).json({ error: '无权访问该工作区' });
  }

  // 成员管理：仅 owner/admin（批次B-2——原 addMember 无任何权限校验，任意登录
  // 用户可把自己/他人加入任意 workspace）。
  function requireOwner(req, res, next) {
    const w = teams.getWorkspace(req.params.id);
    if (!w) return res.status(404).json({ error: 'workspace not found' });
    const me = req.user && req.user.id;
    const isAdmin = (req.user && req.user.role) === 'admin';
    if (isAdmin || (w.ownerId && w.ownerId === me)) {
      req._workspace = w;
      return next();
    }
    return res.status(403).json({ error: '仅工作区所有者或管理员可管理成员' });
  }

  // GET /api/workspaces — workspaces the caller belongs to
  router.get('/', session.requireAuth, (req, res) => {
    const list = teams.listWorkspacesForUser(req.user && req.user.id);
    res.json({ workspaces: list });
  });

  // POST /api/workspaces — create (caller becomes owner)
  router.post('/', session.requireAuth, (req, res) => {
    const { name } = req.body || {};
    try {
      const ws = teams.createWorkspace({ name, ownerId: req.user && req.user.id });
      res.json({ workspace: ws });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // POST /api/workspaces/:id/members — add a member (owner/admin)
  router.post('/:id/members', session.requireAuth, requireOwner, (req, res) => {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId required' });
    try {
      const ws = teams.addMember(req.params.id, userId);
      res.json({ workspace: ws });
    } catch (e) {
      res.status(404).json({ error: e.message });
    }
  });

  // ── Mesh 会话：人-人 / 人-AI 同线程「存档一处」──

  // GET /api/workspaces/:id/messages — 读取线程消息
  router.get('/:id/messages', session.requireAuth, requireMember, (req, res) => {
    const msgs = teams.listMessages(req.params.id);
    if (msgs === null) return res.status(404).json({ error: 'workspace not found' });
    res.json({ messages: msgs });
  });

  // POST /api/workspaces/:id/messages — 人发言落盘
  router.post('/:id/messages', session.requireAuth, requireMember, (req, res) => {
    const { content } = req.body || {};
    if (!content) return res.status(400).json({ error: 'content required' });
    const m = teams.addMessage(req.params.id, {
      role: 'user', content, userId: req.user && req.user.id, name: req.user && req.user.username,
    });
    if (!m) return res.status(404).json({ error: 'workspace not found' });
    res.json({ message: m });
  });

  // POST /api/workspaces/:id/agent — 在同线程里让 AI 接话（人-AI 讨论）
  // 复用 providerClient.chat（自动本地/云端回落），把回复与上文一起存档。
  router.post('/:id/agent', session.requireAuth, requireMember, async (req, res) => {
    const wsId = req.params.id;
    const w = req._workspace || teams.getWorkspace(wsId);
    if (!w) return res.status(404).json({ error: 'workspace not found' });
    const history = buildAgentHistory(wsId);
    // 提问来源：优先用请求显式携带的 prompt；否则回退到线程里最后一条用户消息。
    let prompt = (req.body && req.body.prompt) || '';
    if (!prompt) {
      const lastUser = [...history].reverse().find((m) => m.role === 'user');
      prompt = lastUser ? lastUser.content : '';
    }
    if (!prompt) return res.status(400).json({ error: '无可回答的内容（先发一条消息或带 prompt）' });
    // 若 prompt 本就来自历史最后一条用户消息，则不重复追加，避免把同一句话发两遍给模型。
    const lastInHistory = history.length ? history[history.length - 1] : null;
    const messages = (lastInHistory && lastInHistory.role === 'user' && lastInHistory.content === prompt)
      ? history
      : [...history, { role: 'user', content: prompt }];
    try {
      const r = await providerClient.chat({ messages });
      if (!r.ok) return res.status(502).json({ error: r.error || 'AI 调用失败' });
      const aiMsg = teams.addMessage(wsId, { role: 'assistant', content: r.text, userId: null, name: 'AI' });
      res.json({ message: aiMsg, text: r.text, providerId: r.providerId });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  return router;
}

module.exports = { createRouter };
