/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Browser route group: cross-session browser farm (isolated contexts).
// Handlers copied verbatim from the original routes/browser.js.
// ============================================================
const express = require('express');
const { browserManager } = require('./manager');
const { uidOf } = require('./identity');
const { profileKey, loadStorageState, saveStorageState } = require('../../lib/browser-profiles');

function createFarmRouter() {
  const router = express.Router();

  /**
   * 获取浏览器上下文列表（每个上下文是一个隔离的浏览会话）
   */
  router.get('/browser/farm/contexts', async (req, res) => {
    try {
      await browserManager.ensureConnected().catch(() => {
        throw new Error('未连接到浏览器');
      });

      // P2-3 脱敏：非 admin 只返回本人 context；admin 可见全部（owner 供管理）。
      const me = uidOf(req);
      const isAdmin = req.user && req.user.role === 'admin';
      const contexts = browserManager.browser.contexts() || [];
      const result = contexts
        .filter((ctx, idx) => isAdmin || idx === 0 || !ctx._owner || ctx._owner === me)
        .map((ctx, idx) => {
          const pages = ctx.pages();
          return {
            index: idx,
            id: `ctx-${idx}`,
            pages: pages.length,
            urls: pages.map(p => {
              try { return p.url(); } catch { return 'unknown'; }
            }).filter(u => !u.startsWith('about:')),
            active: ctx === browserManager._activeContext,
            owner: isAdmin ? (ctx._owner || null) : (ctx._owner === me ? me : null),
            createdAt: ctx._createdAt || null,
            persist: ctx._persistName || null,
          };
        });

      res.json({ success: true, contexts: result, activeContext: browserManager._activeContextIndex || 0 });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * 获取当前登录员工的私有浏览器会话（没有则自动创建）。
   * 企业版：员工网内远程登录后即拥有自己的隔离 CDP 会话，AI 在该会话内操作。
   */
  router.get('/browser/farm/mine', async (req, res) => {
    try {
      await browserManager.ensureReady();
      const me = (req.user && (req.user.id || req.user.username)) || 'local';

      // 复用已有归属本员工的 context
      const contexts = browserManager.browser.contexts() || [];
      const mine = contexts.find((ctx) => ctx._owner === me);
      if (mine) {
        const idx = contexts.indexOf(mine);
        // 切换到此上下文（保证 AI 后续操作落在本人会话）
        browserManager._activeContext = mine;
        browserManager._activeContextIndex = idx;
        browserManager.touchContext(mine);
        return res.json({
          success: true,
          context: {
            index: idx,
            id: `ctx-${idx}`,
            label: mine._label,
            owner: me,
            pages: mine.pages().length,
            createdAt: mine._createdAt || null,
          },
          reused: true,
        });
      }

      // 没有则创建（P2-1 数量保护）
      const maxGlobal = Number(process.env.HESI_FARM_MAX_CONTEXTS) > 0 ? Number(process.env.HESI_FARM_MAX_CONTEXTS) : 12;
      const contextsNow = browserManager.browser.contexts() || [];
      if (contextsNow.length >= maxGlobal) {
        return res.status(429).json({ success: false, error: `浏览器会话已达全局上限（${maxGlobal}），请先关闭空闲会话` });
      }
      const context = await browserManager.browser.newContext({
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        colorScheme: 'light',
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      });
      context._createdAt = Date.now();
      context._owner = me;
      context._label = `${req.user && req.user.username ? req.user.username : 'local'} 的会话`;
      await pageToBlank(context);

      browserManager._activeContext = context;
      browserManager._activeContextIndex = browserManager.browser.contexts().indexOf(context);
      browserManager.touchContext(context);

      res.json({
        success: true,
        context: {
          index: browserManager._activeContextIndex,
          id: `ctx-${browserManager._activeContextIndex}`,
          label: context._label,
          owner: me,
          pages: 1,
          createdAt: context._createdAt,
        },
        reused: false,
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * 在指定 context 中打开空白页
   */
  async function pageToBlank(context) {
    const page = await context.newPage();
    await page.goto('about:blank');
  }

  /**
   * 创建新的隔离浏览器上下文（新会话）
   */
  router.post('/browser/farm/create', async (req, res) => {
    try {
      await browserManager.ensureReady();

      // P2-1 数量上限：全局 MAX_FARM_CONTEXTS（默认 12）+ 每用户 MAX_FARM_CONTEXTS_PER_USER（默认 3）
      const maxGlobal = Number(process.env.HESI_FARM_MAX_CONTEXTS) > 0 ? Number(process.env.HESI_FARM_MAX_CONTEXTS) : 12;
      const maxPerUser = Number(process.env.HESI_FARM_MAX_CONTEXTS_PER_USER) > 0 ? Number(process.env.HESI_FARM_MAX_CONTEXTS_PER_USER) : 3;
      const contexts = browserManager.browser.contexts() || [];
      if (contexts.length >= maxGlobal) {
        return res.status(429).json({ success: false, error: `浏览器会话已达全局上限（${maxGlobal}），请先关闭空闲会话` });
      }
      const me = uidOf(req);
      const mineCount = contexts.filter((c) => c._owner === me).length;
      if (me !== 'local' && mineCount >= maxPerUser) {
        return res.status(429).json({ success: false, error: `您已有 ${mineCount} 个会话（上限 ${maxPerUser}），请复用现有会话或先关闭` });
      }

      // 可选持久化：persist 给一个会话名（如 "github-me"），cookies/localStorage 会
      // 落盘到 data/browser-profiles/，下次用同名创建会话时自动恢复登录态。
      const persistName = typeof req.body.persist === 'string' ? req.body.persist.trim() : '';
      let persistKey = null;
      let savedState = null;
      if (persistName) {
        try { persistKey = profileKey(persistName); } catch (e) {
          return res.status(400).json({ success: false, error: e.message });
        }
        savedState = loadStorageState(persistKey);
      }

      const context = await browserManager.browser.newContext({
        userAgent: req.body.userAgent || undefined,
        locale: req.body.locale || 'zh-CN',
        timezoneId: req.body.timezoneId || 'Asia/Shanghai',
        colorScheme: req.body.colorScheme || 'light',
        ...(savedState ? { storageState: savedState } : {}),
      });

      // 注入隐身脚本
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      });

      // 标记创建时间 + 归属（员工私有会话：按 req.user 隔离，AI 只操作本人 context）
      context._createdAt = Date.now();
      const owner = me;
      context._owner = owner;
      context._label = req.body.label || `会话 ${browserManager.browser.contexts().length}`;
      context._persistKey = persistKey;
      context._persistName = persistName || null;

      // 在新上下文中打开一个空白页
      const page = await context.newPage();
      await page.goto('about:blank');

      // 切换到此上下文
      browserManager._activeContext = context;
      browserManager._activeContextIndex = browserManager.browser.contexts().indexOf(context);
      browserManager.touchContext(context);

      const idx = browserManager.browser.contexts().indexOf(context);

      res.json({
        success: true,
        context: {
          index: idx,
          id: `ctx-${idx}`,
          label: context._label,
          owner,
          pages: 1,
          createdAt: context._createdAt,
          persist: persistName || null,
          restored: !!savedState,
        },
        message: persistName
          ? (savedState
            ? `新浏览器会话 #${idx} 已创建，已恢复持久化登录态「${persistName}」`
            : `新浏览器会话 #${idx} 已创建（持久化「${persistName}」，关闭/退出时自动保存登录态）`)
          : `新浏览器会话 #${idx} 已创建`,
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * 切换到指定浏览器上下文
   */
  router.post('/browser/farm/switch', async (req, res) => {
    try {
      const { index } = req.body;
      if (typeof index !== 'number') {
        return res.status(400).json({ success: false, error: 'index 参数必填（数字）' });
      }

      await browserManager.ensureReady();
      const contexts = browserManager.browser.contexts();

      if (index < 0 || index >= contexts.length) {
        return res.status(400).json({ success: false, error: `上下文索引 ${index} 超出范围（共 ${contexts.length} 个）` });
      }

      // P1-1 最小闸：非 admin 只能切换到本人归属的 context（防跨用户窥探）
      const me = uidOf(req);
      const isAdmin = req.user && req.user.role === 'admin';
      const target = contexts[index];
      if (!isAdmin && target._owner && target._owner !== me) {
        return res.status(403).json({ success: false, error: '无权切换到该会话（归属他人）' });
      }

      browserManager._activeContext = contexts[index];
      browserManager._activeContextIndex = index;
      browserManager.touchContext(contexts[index]);

      // 将该上下文的第一个非空白页设为活跃
      const pages = contexts[index].pages();
      const activePage = pages.find(p => !p.url().startsWith('about:')) || pages[0];
      if (activePage) {
        await activePage.bringToFront().catch(() => {});
      }

      res.json({
        success: true,
        contextIndex: index,
        pages: pages.length,
        activePageUrl: activePage ? activePage.url() : null,
        message: `已切换到会话 #${index}`,
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * 关闭浏览器上下文
   */
  router.post('/browser/farm/close', async (req, res) => {
    try {
      const { index } = req.body;
      if (typeof index !== 'number') {
        return res.status(400).json({ success: false, error: 'index 参数必填（数字）' });
      }

      await browserManager.ensureReady();
      const contexts = browserManager.browser.contexts();

      if (index < 0 || index >= contexts.length) {
        return res.status(400).json({ success: false, error: `上下文索引 ${index} 超出范围` });
      }

      // 不能关闭默认上下文（索引 0）
      if (index === 0) {
        return res.status(400).json({ success: false, error: '不能关闭默认浏览器上下文' });
      }

      // P1-1 最小闸：非 admin 只能关闭本人归属的 context
      const me = uidOf(req);
      const isAdmin = req.user && req.user.role === 'admin';
      const target = contexts[index];
      if (!isAdmin && target._owner && target._owner !== me) {
        return res.status(403).json({ success: false, error: '无权关闭该会话（归属他人）' });
      }

      // 持久化会话：关闭前先把 cookies/localStorage 落盘
      if (target._persistKey) {
        await saveStorageState(target._persistKey, target).catch(() => false);
      }
      await target.close();

      // 如果关闭的是活跃上下文，切回默认
      if (browserManager._activeContextIndex === index) {
        const remaining = browserManager.browser.contexts();
        browserManager._activeContext = remaining[0];
        browserManager._activeContextIndex = 0;
      }

      res.json({ success: true, message: `会话 #${index} 已关闭` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

module.exports = createFarmRouter;
