/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

// ============================================================
// DSH2 — 进程内 DeepSeek Harness 引擎路由（Phase 2）
//
// 与 Phase 1（子进程 + iframe）并行存在：
//   POST /api/dsh2/chat    SSE 流式聊天（复用 Hesi chat 的事件协议：
//                          token / reasoning / status / tool_call_start /
//                          tool_call_end / usage / [DONE]）
//   GET  /api/dsh2/status  引擎状态（模型/会话数）
//   POST /api/dsh2/reset   重置某会话的 DSH Agent（开新上下文）
// ============================================================

const express = require('express');
const { resolveToolBaseDir } = require('../lib/workspace');
const { getAuthMode } = require('../lib/config');

/**
 * 按登录身份解析 DSH Agent 的工作目录（与 AI 助手/CLI Agent 同一套沙箱规则，
 * 见 lib/workspace.js#resolveToolBaseDir）：
 *  - admin / 显式 global → 团队共享全局工作区
 *  - 其余有效身份         → data/user-workspaces/<uid>/ 个人沙箱（账号间隔离）
 *  - 未登录（内部调用）    → 全局（降级，与旧行为一致）
 * 绝不信任客户端传的 cwd（否则员工可把 DSH 指向任意目录读写）。
 * @param {object} req
 * @returns {string|undefined}
 */
function dshAgentCwd(req) {
  const u = req.user;
  if (!u) return undefined;
  return resolveToolBaseDir({ role: u.role, userId: u.id });
}

/** 动态加载 ESM 引擎（CJS require 不能直接吃 ESM，用 import()）。加载失败时清空缓存以允许下次重试。 */
let _enginePromise = null;
function engine() {
  if (!_enginePromise) {
    _enginePromise = import('../lib/dsh2/engine.mjs').catch((e) => {
      _enginePromise = null; // 失败后清空，下次请求重新尝试
      throw e;
    });
  }
  return _enginePromise;
}

function sseHeaders(res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

function writeFrame(res, payload) {
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch { /* client closed */ }
}

function createRouter() {
  const router = express.Router();

  // ── SSE 流式聊天（与 /api/chat 同一事件协议，前端管线零改动复用）──
  router.post('/dsh2/chat', async (req, res) => {
    const { messages, sessionId } = req.body || {};
    const list = Array.isArray(messages) ? messages : [];
    const last = list[list.length - 1];
    const text = last && typeof last.content === 'string' ? last.content : '';
    const sid = typeof sessionId === 'string' && sessionId ? sessionId : `dsh-${Date.now().toString(36)}`;

    if (!text.trim()) {
      return res.status(400).json({ error: '消息内容不能为空' });
    }

    sseHeaders(res);

    let eng;
    try {
      eng = await engine();
    } catch (e) {
      writeFrame(res, { type: 'error', message: `DSH 引擎加载失败: ${e && e.message}` });
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    try {
      await eng.sendMessage(sid, text, {
        // 用户隔离（2026-08-16）：cwd 一律由服务端按登录身份计算，
        // 忽略客户端传入的 cwd —— 防止员工把 DSH 指向任意目录；
        // userId 参与 agent 缓存 key，防止跨用户 sessionId 误复用。
        cwd: dshAgentCwd(req),
        userId: req.user && req.user.id,
        onEvent: (payload) => writeFrame(res, payload),
      });
      writeFrame(res, { type: 'status', message: '✅ 完成' });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      // 常见可读错误提示
      if (/channel|model/i.test(msg)) {
        writeFrame(res, { type: 'error', message: `DSH 模型通道错误：${msg}（检查 HESI_DSH_MODEL 与端点是否支持该模型）` });
      } else if (/api[_-]?key|unauthorized|401|403/i.test(msg)) {
        writeFrame(res, { type: 'error', message: 'DSH 调用被拒：请检查模型服务里的 Key 是否有效' });
      } else {
        writeFrame(res, { type: 'error', message: `DSH 错误：${msg}` });
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });

  router.get('/dsh2/status', async (_req, res) => {
    // 当前沙箱模式由 Hesi 鉴权模式决定（用户不可改）：
    //   enterprise → workspace-write（受限写入，经审批）；local → danger-full-access（机主全开）
    const sandboxMode = getAuthMode() === 'enterprise' ? 'workspace-write' : 'danger-full-access';
    try {
      const eng = await engine();
      const st = await eng.getStatus();
      st.sandboxMode = sandboxMode;
      res.json(st);
    } catch (e) {
      res.json({ running: false, error: e && e.message ? e.message : String(e), sandboxMode });
    }
  });

  router.post('/dsh2/reset', async (req, res) => {
    const { sessionId } = req.body || {};
    if (!sessionId) return res.status(400).json({ error: 'sessionId 必填' });
    try {
      const eng = await engine();
      const reset = await eng.resetSession(sessionId, { userId: req.user && req.user.id });
      res.json({ ok: true, reset });
    } catch (e) {
      res.status(500).json({ ok: false, error: e && e.message ? e.message : String(e) });
    }
  });

  return router;
}

module.exports = { createRouter };
