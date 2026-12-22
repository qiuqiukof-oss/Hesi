/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// BrowserManager — single instance managing CDP connection lifecycle.
//
// Extracted from routes/browser.js so route files can share one instance
// without browser.js becoming a 1900-line god file.
// ============================================================
const { getEnabledScripts, matchesUrlPattern } = require('../browser-scripts');
const { saveStorageState } = require('../../lib/browser-profiles');

/**
 * Lazily load Playwright's chromium.
 * Playwright is now an OPTIONAL dependency — if it isn't installed, browser
 * features fail with a clear error at call time instead of crashing server
 * startup (which a top-level `require('playwright')` would do).
 * @returns {import('playwright').Chromium}
 */
function getChromium() {
  let pw;
  try {
    pw = require('playwright');
  } catch (e) {
    throw new Error('Playwright is not installed. Run `npm install playwright` to enable browser automation features.');
  }
  return pw.chromium;
}

class BrowserManager {
  constructor() {
    this.browser = null;
    this.cdpUrl = DEFAULT_CDP_URL;
    this.connected = false;
    this.retries = 0;
    this.healthTimer = null;
    this._persistTimer = null;
    this._pagesCache = [];
    this.networkMonitoring = false;
    // 农场 context 空闲回收（30min 无活动自动 close）
    this.idleReaperTimer = null;
    this._startIdleReaper();
  }

  /**
   * 连接到已有的 Edge/Chrome 实例 (CDP)
   * @param {string} [cdpUrl] - CDP 端点 URL，默认 http://127.0.0.1:9222
   */
  async connect(cdpUrl) {
    const url = cdpUrl || DEFAULT_CDP_URL;
    this.cdpUrl = url;
    // 注意：重试计数只在连接成功时（下方 this.retries = 0）重置。
    // 此处切勿重置，否则 ensureConnected 的 MAX_RETRIES 守卫与指数退避将失效，
    // 导致浏览器断开后陷入无限 1s 重连风暴。

    // 先试探 CDP 端点是否存活
    try {
      const probe = await fetch(`${url}/json/version`).catch(() => null);
      if (!probe || !probe.ok) {
        throw new Error(`CDP endpoint ${url} 无响应。请确保 Edge/Chrome 已用 --remote-debugging-port=9222 启动`);
      }
    } catch (err) {
      if (err.message.includes('CDP endpoint')) throw err;
      throw new Error(`无法连接到 ${url} — ${err.message}。请确认 Edge/Chrome 已开启远程调试端口`);
    }

    // 通过 CDP 连接
    this.browser = await getChromium().connectOverCDP(url);
    this.connected = true;
    this.retries = 0;

    // 注入隐身脚本 (隐藏自动化特征)
    await this._applyStealth();

    // 注入用户启用的浏览器脚本
    await this._applyUserScripts();

    // 启动健康检查
    this._startHealthCheck();

    // 持久化农场会话：定时把 cookies/localStorage 落盘，避免被强关丢登录态
    this._startPersistTimer();

    // 返回摘要信息
    const pages = this.browser.contexts()[0]?.pages() || [];
    const tabs = pages.map((p, i) => ({
      index: i,
      url: p.url(),
      title: p.url().startsWith('about:') ? '(new tab)' : '',
    }));

    return {
      connected: true,
      browser: this.browser.version() || 'unknown',
      tabs,
      tabCount: tabs.length,
    };
  }

  /**
   * 确保 CDP 浏览器可用（企业版：员工网内远程默认 CDP 模式）。
   * 未连接时自动拉起 headless 浏览器并连接——AI/员工首次调用浏览器工具即触发，
   * 无需手动托盘「打开 CDP 模式」。幂等：已连接直接返回。
   * @returns {Promise<{ connected: boolean, autoLaunched?: boolean, error?: string }>}
   */
  async ensureReady() {
    if (this.browser && this.connected && this.browser.isConnected()) {
      return { connected: true };
    }
    try {
      // 懒拉起：探测 9222 → 未监听则 spawn headless Edge/Chrome（lib/cdp-auto-launch）
      const launcher = require('../../lib/cdp-auto-launch');
      const launched = await launcher.ensureBrowserLaunched();
      if (!launched.ok) {
        console.warn(`[Browser] CDP 自动拉起失败: ${launched.reason}`);
      }
      // 连接（含端口就绪等待；若 9222 仍无响应会抛「CDP endpoint 无响应」）
      await this.ensureConnected();
      return { connected: true, autoLaunched: launched.ok };
    } catch (err) {
      console.warn(`[Browser] ensureReady 失败: ${err && err.message}`);
      return { connected: false, error: err && err.message };
    }
  }

  /**
   * 确保 CDP 连接有效，断开时自动重连
   */
  async ensureConnected() {
    if (this.browser && this.connected && this.browser.isConnected()) {
      return true;
    }

    const isFirstConnect = !this.browser && !this.connected;
    if (!isFirstConnect && this.retries >= MAX_RETRIES) {
      throw new Error(`CDP 重连失败（已重试 ${MAX_RETRIES} 次），请检查浏览器是否仍在运行`);
    }

    const delay = isFirstConnect ? 0 : Math.min(1000 * Math.pow(2, this.retries), 60000);
    this.retries++;

    // 清理旧连接
    try { await this.browser?.close(); } catch (e) { console.warn('[Browser] cleanup error on retry:', e?.message); }

    // 等待后重试（首连不延迟）
    await new Promise(r => { setTimeout(r, delay); });
    await this.connect(this.cdpUrl);
    return true;
  }

  /**
   * 获取当前活跃页面（用户最后交互的那个 tab）
   * 优先使用调用者本人的农场上下文（P1-1 跨用户隔离）：传入 userId 时，
   * 若该用户有归属 context 则用其 context，否则回退进程级 _activeContext
   * （单机 local / 未建农场会话场景）。
   * @param {string} [userId] 调用者身份（req.user.id 或 username）
   */
  async getActivePage(userId) {
    await this.ensureConnected();

    // P1-1：按用户归一到本人 context（存在则用），防止员工操作抢占/可见他人会话
    let targetContext = this._activeContext;
    if (userId && this.browser) {
      const active = this._activeContext;
      if (active && active._owner === userId && !this._isContextClosed(active)) {
        // 当前活跃会话就属于调用者（同一用户可能有多个持久化会话，尊重最近切换）
        targetContext = active;
      } else {
        const mine = (this.browser.contexts() || []).find((ctx) => ctx._owner === userId && !this._isContextClosed(ctx));
        if (mine) targetContext = mine;
      }
    }
    if (!targetContext || this._isContextClosed(targetContext)) {
      // 活跃 context 已关闭（如刚被空闲回收）→ 回退到第一个可用 context
      const contexts = this.browser ? this.browser.contexts() : [];
      targetContext = contexts.find((c) => !this._isContextClosed(c)) || null;
    }
    if (!targetContext) throw new Error('浏览器无可用上下文');
    this.touchContext(targetContext); // AI 操作即刷新活动时间（防空闲误回收）

    const pages = targetContext.pages();
    if (pages.length === 0) throw new Error('浏览器没有打开的 tab');

    // 返回第一个非 about:blank 的页面，或第一个页面
    const activePage = pages.find(p => !p.url().startsWith('about:')) || pages[0];
    return activePage;
  }

  /** Playwright context 是否已关闭（close 后 pages() 抛错，isClosed 优先） */
  _isContextClosed(ctx) {
    if (!ctx) return true;
    try { if (typeof ctx.isClosed === 'function') return ctx.isClosed(); } catch { /* fallthrough */ }
    try { ctx.pages(); return false; } catch { return true; }
  }

  /**
   * 获取活跃页面的状态快照
   */
  async getPageState(page) {
    try {
      const url = page.url();
      const title = await page.title().catch(() => '');
      const ready = await page.evaluate(() => document.readyState === 'complete').catch(() => false);
      return { url, title, ready };
    } catch {
      return { url: 'unknown', title: '页面不可访问', ready: false };
    }
  }

  /**
   * 断开 CDP 连接并清理
   */
  async disconnect() {
    this._stopHealthCheck();
    this._stopIdleReaper();
    this._stopPersistTimer();
    try {
      await this.browser?.close();
    } catch (e) { console.warn('[Browser] disconnect error:', e?.message); }
    this.browser = null;
    this.connected = false;
    this.networkMonitoring = false;
  }

  /** 当前网络监控是否处于激活状态（前端轮询用） */
  getNetworkMonitoring() {
    return this.networkMonitoring;
  }

  /**
   * 启动健康检查定时器
   */
  _startHealthCheck() {
    this._stopHealthCheck();
    this.healthTimer = setInterval(async () => {
      try {
        const probe = await fetch(`${this.cdpUrl}/json/version`).catch(() => null);
        if (!probe || !probe.ok) {
          console.log('[Browser] 健康检查：CDP 端点无响应，尝试重连...');
          this.connected = false;
          await this.ensureConnected().catch(() => {});
        }
      } catch {
        // 静默，下次检查再说
      }
    }, HEALTH_CHECK_INTERVAL);
    this.healthTimer.unref(); // Don't prevent process exit
  }

  _stopHealthCheck() {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  // ──────────────────────────────────────────────
  // 农场 context 空闲回收：员工私有会话长期无活动自动关闭，释放浏览器资源。
  // 时间阈值 env HESI_FARM_IDLE_TIMEOUT_MS（默认 30 分钟），扫描间隔 60s。
  // 安全：ctx-0（Hesi 管理页）与当前活跃 context 永不回收。
  // ──────────────────────────────────────────────
  _startIdleReaper() {
    this._stopIdleReaper();
    this.idleReaperTimer = setInterval(() => {
      this._reapIdleContexts().catch(() => {});
      // 持久化农场会话：每分钟把 cookies/localStorage 落盘一次，避免浏览器被强关丢登录态
      this.savePersistentContexts().catch(() => {});
    }, 60_000);
    this.idleReaperTimer.unref(); // Don't prevent process exit
  }

  _stopIdleReaper() {
    if (this.idleReaperTimer) {
      clearInterval(this.idleReaperTimer);
      this.idleReaperTimer = null;
    }
  }

  /** 标记某 context 最近活动（farm 操作 / AI 调用时调用） */
  touchContext(ctx) {
    if (ctx) ctx._lastActiveAt = Date.now();
  }

  _startPersistTimer() {
    if (this._persistTimer) return;
    this._persistTimer = setInterval(() => {
      this.savePersistentContexts().catch(() => {});
    }, 60_000);
    if (typeof this._persistTimer.unref === 'function') this._persistTimer.unref();
  }

  _stopPersistTimer() {
    if (this._persistTimer) {
      clearInterval(this._persistTimer);
      this._persistTimer = null;
    }
  }

  /**
   * 把所有带 _persistKey 的农场会话的 storageState 落盘（cookies + localStorage）。
   * 调用时机：空闲回收关闭前、定时器兜底、服务退出前。
   */
  async savePersistentContexts() {
    const alive = this.browser && this.connected
      && (typeof this.browser.isConnected !== 'function' || this.browser.isConnected());
    const contexts = alive ? (this.browser.contexts() || []) : [];
    const jobs = [];
    for (const ctx of contexts) {
      if (ctx && ctx._persistKey && !this._isContextClosed(ctx)) {
        jobs.push(saveStorageState(ctx._persistKey, ctx).catch(() => false));
      }
    }
    return Promise.all(jobs);
  }

  async _reapIdleContexts() {
    if (!this.browser || !this.connected) return;
    const timeoutMs = (() => {
      const v = Number(process.env.HESI_FARM_IDLE_TIMEOUT_MS);
      return Number.isFinite(v) && v > 0 ? v : 30 * 60 * 1000;
    })();
    const now = Date.now();
    const contexts = this.browser.contexts() || [];
    for (let i = 1; i < contexts.length; i++) {
      const ctx = contexts[i];
      // ctx-0 是 Hesi 管理页上下文，永不回收
      if (i === 0) continue;
      // 当前活跃 context 不回收（正在用）
      if (ctx === this._activeContext) continue;
      const last = ctx._lastActiveAt || ctx._createdAt || 0;
      if (now - last > timeoutMs) {
        try {
          const owner = ctx._owner || '?';
          const label = ctx._label || `ctx-${i}`;
          // 持久化会话：关闭前先落盘 cookies/localStorage，登录态不丢
          if (ctx._persistKey) {
            await saveStorageState(ctx._persistKey, ctx).catch(() => false);
          }
          // P2-2 修复：await close，避免回收日志与实际关闭时序差；
          // 且不依赖旧索引——close 后统一用 indexOf 重算活跃索引。
          await ctx.close().catch(() => {});
          const remaining = this.browser ? this.browser.contexts() : [];
          // 若刚关闭的是活跃 context，把活跃指针重定位到 ctx-0（管理页）
          if (this._activeContext === ctx) {
            this._activeContext = remaining[0] || null;
            this._activeContextIndex = 0;
          } else {
            // 索引错位修复：重算为当前对象在新数组中的真实位置
            this._activeContextIndex = this._activeContext ? remaining.indexOf(this._activeContext) : 0;
            if (this._activeContextIndex < 0) this._activeContextIndex = 0;
          }
          console.log(`[Browser] 空闲回收：${label}（owner=${owner}，空闲 ${Math.round((now - last) / 60000)}min）已关闭`);
        } catch (e) { /* context already closed */ }
      }
    }
  }

  /**
   * 注入隐身脚本：隐藏 Playwright/CDP 自动化特征
   */
  async _applyStealth() {
    const context = this.browser.contexts()[0];
    if (!context) return;

    await context.addInitScript(() => {
      // 隐藏 webdriver 标记
      Object.defineProperty(navigator, 'webdriver', {
        get: () => undefined,
      });
      // 伪装 plugins 长度（自动化浏览器通常为 0）
      Object.defineProperty(navigator, 'plugins', {
        get: () => [1, 2, 3, 4, 5],
      });
      // 伪装 languages
      Object.defineProperty(navigator, 'languages', {
        get: () => ['zh-CN', 'zh', 'en'],
      });
      // 覆盖 chrome.runtime 检测
      if (window.chrome) {
        window.chrome.runtime = window.chrome.runtime || {};
      }
    });
  }

  /**
   * 注入用户启用的浏览器脚本（用户脚本系统）。
   * 使用 context.addInitScript() 注入，所有启用的脚本在页面创建时自动执行。
   *
   * 注意：
   * - Playwright 的 context.addInitScript() 固定为 document-start 执行，不支持 runAt 参数
   * - URL 匹配需要在脚本内部自行判断（如 if (location.href.includes(...))）
   * - 脚本对所有已存在和新创建的页面生效
   * - 对于连接时已有的标签页，脚本在下次页面导航时触发
   */
  async _applyUserScripts() {
    const context = this.browser.contexts()[0];
    if (!context) return;

    const scripts = getEnabledScripts();
    if (scripts.length === 0) return;

    for (const script of scripts) {
      try {
        // 包裹脚本：添加自执行 URL 匹配包装
        // 这样脚本只在其匹配的 URL 上执行，不影响其他页面
        const wrappedCode = `
(function() {
  // Auto-generated wrapper for user script "${script.name}"
  // URL pattern: ${script.urlPattern}
  if (!${matchesUrlPattern.toString()}("${script.urlPattern.replace(/"/g, '\\"')}", location.href)) return;
  ${script.code}
})();
`;
        await context.addInitScript(wrappedCode);
        console.log(`[BrowserScripts] Injected "${script.name}" (pattern: ${script.urlPattern})`);
      } catch (err) {
        console.warn(`[BrowserScripts] Failed to inject "${script.name}": ${err.message}`);
      }
    }

    if (scripts.length > 0) {
      console.log(`[BrowserScripts] Applied ${scripts.length} user script(s)`);
    }
  }
}

// 从 helpers.js 引入配置常量（避免循环依赖副作用，常量均为字面量）
const { DEFAULT_CDP_URL, MAX_RETRIES, HEALTH_CHECK_INTERVAL } = require('./helpers');

// ── 全局单例 ──
const browserManager = new BrowserManager();

module.exports = { BrowserManager, browserManager };
