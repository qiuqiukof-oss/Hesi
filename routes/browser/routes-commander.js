/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Browser route group: /browser/commander/* — 云端指挥官网页会话传输层
//
// 只操作 Hesi 已连接的 CDP 浏览器（端口 9222）中已登录的 Gemini / ChatGPT
// 页面（有头、明文可见、可人工接管），不自行启动独立浏览器实例。
//
// 页面选择策略（见 resolveEnginePage）：
//   1. 显式 contextIndex：只用该 context，复用/新建匹配页；
//   2. 否则在已打开的页面里找 URL 命中引擎域名的 tab（优先活跃 context、
//      其次默认 context 0，即托盘打开的持久化浏览器窗口）；
//   3. 都没有则在默认 context 0 新建一个 tab 并打开引擎首页（复用
//      data/cdp-profile 里已保存的登录态，不会碰 Hesi 管理页）。
// ============================================================
const express = require('express');
const { browserManager } = require('./manager');
const { uidOf } = require('./identity');
const {
  normalizeEngine,
  getEngineConfig,
  openCommanderPage,
  askCommander,
  readPageState,
  parseProtocolReply,
  truncateForTransport,
} = require('../../lib/web-commander');

/** 该 context 是否允许调用者使用（与 routes-farm 的归属闸一致）。 */
function canUseContext(req, ctx) {
  if (!ctx) return false;
  const isAdmin = req.user && req.user.role === 'admin';
  if (isAdmin) return true;
  const me = uidOf(req);
  return !ctx._owner || ctx._owner === me;
}

function isClosed(ctx) {
  if (!ctx) return true;
  try { if (typeof ctx.isClosed === 'function') return ctx.isClosed(); } catch { /* fallthrough */ }
  try { ctx.pages(); return false; } catch { return true; }
}

/**
 * 找出某个引擎对应的页面；找不到则按策略新建（仅新建页面，不触碰其他 tab）。
 * @param {import('playwright').Page} [page]
 * @returns {Promise<{ page: import('playwright').Page, context: any, contextIndex: number, created: boolean }|null>}
 */
async function resolveEnginePage(req, engine, opts = {}) {
  const cfg = getEngineConfig(engine);
  const contexts = (browserManager.browser && browserManager.browser.contexts()) || [];
  if (contexts.length === 0) return null;

  const matches = (p) => {
    try {
      const u = p.url() || '';
      return cfg.hostPattern.test(u) || cfg.hostPattern.test(safeHost(u));
    } catch (e) { return false; }
  };

  // 1) 显式 contextIndex
  if (typeof opts.contextIndex === 'number') {
    const idx = opts.contextIndex;
    const ctx = contexts[idx];
    if (!ctx || isClosed(ctx)) {
      const err = new Error(`contextIndex ${idx} 不存在或已关闭`);
      err.code = 'INVALID_CONTEXT';
      throw err;
    }
    if (!canUseContext(req, ctx)) {
      const err = new Error('无权使用该浏览器会话（归属他人）');
      err.code = 'FORBIDDEN_CONTEXT';
      throw err;
    }
    const pages = ctx.pages().filter(matches);
    if (pages.length > 0) {
      return { page: pages[pages.length - 1], context: ctx, contextIndex: idx, created: false };
    }
    if (opts.create !== false) {
      const page = await ctx.newPage();
      browserManager.touchContext && browserManager.touchContext(ctx);
      return { page, context: ctx, contextIndex: idx, created: true };
    }
    return null;
  }

  // 2) 优先顺序：当前活跃 context → 默认 context 0 → 其余 context
  const order = [];
  const pushIdx = (i) => {
    if (i >= 0 && i < contexts.length && !order.includes(i)) order.push(i);
  };
  const activeIdx = contexts.indexOf(browserManager._activeContext);
  pushIdx(activeIdx);
  pushIdx(0);
  for (let i = 1; i < contexts.length; i++) pushIdx(i);

  for (const idx of order) {
    const ctx = contexts[idx];
    if (isClosed(ctx) || !canUseContext(req, ctx)) continue;
    const pages = ctx.pages().filter(matches);
    if (pages.length > 0) {
      return { page: pages[pages.length - 1], context: ctx, contextIndex: idx, created: false };
    }
  }

  if (opts.create === false) return null;

  // 3) 新建：默认 context 0（真实持久化 profile，保留登录态），否则第一个可用 context
  let targetIdx = 0;
  if (isClosed(contexts[0]) || !canUseContext(req, contexts[0])) {
    targetIdx = order.find((i) => !isClosed(contexts[i]) && canUseContext(req, contexts[i]));
  }
  if (targetIdx == null) return null;
  const ctx = contexts[targetIdx];
  const page = await ctx.newPage();
  browserManager.touchContext && browserManager.touchContext(ctx);
  return { page, context: ctx, contextIndex: targetIdx, created: true };
}

/** 从 URL 字符串里取 hostname（便于用 hostPattern 统一匹配）。 */
function safeHost(u) {
  try { return new URL(u).hostname; } catch (e) { return ''; }
}

function summaryState(st) {
  return {
    status: st.status,
    statusReason: st.statusReason,
    url: st.url,
    title: st.title,
    logged_in: st.logged_in,
    composer_ready: st.hasComposer,
    generating: st.generating,
    assistant_chars: (st.assistantText || '').length,
    markers: {
      align: /<<<ALIGN>>>/.test(st.assistantText || ''),
      cmd: /<<<CMD_JSON>>>/.test(st.assistantText || ''),
      done: /<<<PROJECT_DONE>>>/.test(st.assistantText || ''),
    },
  };
}

function createCommanderRouter() {
  const router = express.Router();

  // ──────────────────────────────────────────────
  // POST /api/browser/commander/open — 打开/复用引擎页面
  // ──────────────────────────────────────────────
  router.post('/browser/commander/open', async (req, res) => {
    try {
      const engine = normalizeEngine(req.body && req.body.engine);
      const ready = await browserManager.ensureReady();
      if (ready && ready.connected === false) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: ready.error || '无法连接 CDP 浏览器（9222）' });
      }
      if (!browserManager.browser || browserManager.browser.contexts().length === 0) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: '浏览器无可用上下文' });
      }
      const found = await resolveEnginePage(req, engine, {
        contextIndex: typeof req.body.contextIndex === 'number' ? req.body.contextIndex : undefined,
        create: true,
      });
      if (!found) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: '未找到可用的浏览器上下文' });
      }
      // 新建页面必须导航；已有引擎页面默认保留当前会话（fresh=true 才重载到首页）
      const needNav = found.created || req.body.fresh === true;
      const opened = await openCommanderPage(found.page, engine, { fresh: needNav });
      res.json({
        success: opened.ok,
        engine,
        status: opened.status,
        statusReason: opened.statusReason,
        url: opened.url,
        title: opened.title,
        logged_in: opened.logged_in,
        composer_ready: opened.composer_ready,
        generating: opened.generating,
        contextIndex: found.contextIndex,
        created: found.created,
      });
    } catch (err) {
      const code = err && err.code;
      if (code === 'INVALID_CONTEXT' || code === 'FORBIDDEN_CONTEXT' || /不支持的引擎/.test(err.message || '')) {
        return res.status(400).json({ success: false, error: err.message });
      }
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // POST /api/browser/commander/ask — 发送消息并等待回复
  // ──────────────────────────────────────────────
  router.post('/browser/commander/ask', async (req, res) => {
    try {
      const engine = normalizeEngine(req.body && req.body.engine);
      const text = req.body && req.body.text;
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ success: false, error: 'text 必填（非空字符串）' });
      }
      const ready = await browserManager.ensureReady();
      if (ready && ready.connected === false) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: ready.error || '无法连接 CDP 浏览器（9222）', text: '' });
      }
      const found = await resolveEnginePage(req, engine, { create: false });
      if (!found) {
        return res.json({
          success: false, engine, status: 'not_open',
          statusReason: '未找到该引擎已打开的页面，请先调用 commander_open',
          text: '', elapsed_ms: 0,
        });
      }
      const opts = {};
      if (Number.isFinite(Number(req.body.timeoutMs))) opts.timeoutMs = Number(req.body.timeoutMs);
      if (Number.isFinite(Number(req.body.pollMs))) opts.pollMs = Number(req.body.pollMs);
      if (Number.isFinite(Number(req.body.stableMs))) opts.stableMs = Number(req.body.stableMs);
      if (typeof req.body.requireMarker === 'boolean') opts.requireMarker = req.body.requireMarker;
      if (Number.isFinite(Number(req.body.maxChars))) opts.maxChars = Number(req.body.maxChars);
      const result = await askCommander(found.page, engine, text, opts);
      const protocol = result.text ? parseProtocolReply(result.text) : null;
      res.json({
        success: !!result.ok,
        engine,
        contextIndex: found.contextIndex,
        ...result,
        protocol,
      });
    } catch (err) {
      if (/不支持的引擎/.test(err.message || '')) {
        return res.status(400).json({ success: false, error: err.message });
      }
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // POST /api/browser/commander/new_chat — 新开会话（可选发首条消息）
  // ──────────────────────────────────────────────
  router.post('/browser/commander/new_chat', async (req, res) => {
    try {
      const engine = normalizeEngine(req.body && req.body.engine);
      const ready = await browserManager.ensureReady();
      if (ready && ready.connected === false) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: ready.error || '无法连接 CDP 浏览器（9222）' });
      }
      if (!browserManager.browser || browserManager.browser.contexts().length === 0) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: '浏览器无可用上下文' });
      }
      const found = await resolveEnginePage(req, engine, {
        contextIndex: typeof req.body.contextIndex === 'number' ? req.body.contextIndex : undefined,
        create: true,
      });
      if (!found) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: '未找到可用的浏览器上下文' });
      }
      const opened = await openCommanderPage(found.page, engine, { fresh: true });
      if (!opened.ok || !req.body.firstMessage) {
        return res.json({
          success: opened.ok,
          engine,
          status: opened.status,
          statusReason: opened.statusReason,
          url: opened.url,
          title: opened.title,
          logged_in: opened.logged_in,
          composer_ready: opened.composer_ready,
          generating: opened.generating,
          contextIndex: found.contextIndex,
          created: found.created,
        });
      }
      const opts = {};
      if (Number.isFinite(Number(req.body.timeoutMs))) opts.timeoutMs = Number(req.body.timeoutMs);
      if (typeof req.body.requireMarker === 'boolean') opts.requireMarker = req.body.requireMarker;
      const reply = await askCommander(found.page, engine, String(req.body.firstMessage), opts);
      const protocol = reply.text ? parseProtocolReply(reply.text) : null;
      res.json({
        success: !!reply.ok,
        engine,
        status: reply.status || opened.status,
        url: reply.url || opened.url,
        contextIndex: found.contextIndex,
        created: found.created,
        reply: { ...reply, protocol },
      });
    } catch (err) {
      const code = err && err.code;
      if (code === 'INVALID_CONTEXT' || code === 'FORBIDDEN_CONTEXT' || /不支持的引擎/.test(err.message || '')) {
        return res.status(400).json({ success: false, error: err.message });
      }
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // GET /api/browser/commander/status — 查询引擎页面状态
  // ──────────────────────────────────────────────
  router.get('/browser/commander/status', async (req, res) => {
    try {
      const engine = normalizeEngine(req.query && req.query.engine);
      const ready = await browserManager.ensureReady();
      if (ready && ready.connected === false) {
        return res.json({ success: true, engine, status: 'not_open', statusReason: ready.error || '无法连接 CDP 浏览器（9222）', page: null });
      }
      const found = await resolveEnginePage(req, engine, { create: false });
      if (!found) {
        return res.json({ success: true, engine, status: 'not_open', statusReason: '该引擎尚未在浏览器中打开', page: null });
      }
      const st = await readPageState(found.page, engine);
      res.json({
        success: true,
        engine,
        contextIndex: found.contextIndex,
        page: summaryState(st),
      });
    } catch (err) {
      if (/不支持的引擎/.test(err.message || '')) {
        return res.status(400).json({ success: false, error: err.message });
      }
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // POST /api/browser/commander/screenshot — 截取引擎页面（排障/人工核验）
  // ──────────────────────────────────────────────
  router.post('/browser/commander/screenshot', async (req, res) => {
    try {
      const engine = normalizeEngine(req.body && req.body.engine);
      const ready = await browserManager.ensureReady();
      if (ready && ready.connected === false) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: ready.error || '无法连接 CDP 浏览器（9222）', screenshot: null });
      }
      const found = await resolveEnginePage(req, engine, { create: false });
      if (!found) {
        return res.json({ success: false, engine, status: 'not_open', statusReason: '该引擎尚未在浏览器中打开', screenshot: null });
      }
      const st = await readPageState(found.page, engine);
      let screenshot = null;
      try {
        screenshot = await found.page.screenshot({ type: 'jpeg', quality: 60, fullPage: false }).then((buf) => buf.toString('base64'));
      } catch (e) { /* ignore */ }
      res.json({
        success: true,
        engine,
        contextIndex: found.contextIndex,
        status: st.status,
        statusReason: st.statusReason,
        url: st.url,
        title: st.title,
        screenshot,
        format: 'jpeg',
        truncated: false,
        text_preview: truncateForTransport(st.assistantText || '', 1200).text,
      });
    } catch (err) {
      if (/不支持的引擎/.test(err.message || '')) {
        return res.status(400).json({ success: false, error: err.message });
      }
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

module.exports = createCommanderRouter;
