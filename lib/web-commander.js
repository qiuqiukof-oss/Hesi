/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// page.evaluate 回调运行在页面上下文，DOM 全局由此声明（与 lib/mesh/crypto.js 同法）
/* global window, document, location */
// ============================================================
// Web Commander — 云端指挥官网页会话传输核心（Gemini / ChatGPT）
//
// 定位：只负责“传输层”与协议解析，不依赖 MCP / express，便于单测。
//   - 引擎选择器适配（集中在 ENGINES，前端改版时只改这里）
//   - 页面状态读取 / 异常识别（登录失效、验证码、限流、UI 改版）
//   - 打开会话、发送消息、等待流式回复结束、提取最后一条 assistant 回复
//   - 协议块解析与校验（<<<ALIGN>>> / <<<CMD_JSON>>> / <<<PROJECT_DONE>>>）
//
// 约束：只操作 Hesi 已连接的 CDP 浏览器（端口 9222）中的农场会话页面，
// 不自行启动无头浏览器；有头、明文可见、可人工接管。
// ============================================================
'use strict';

const ENGINES = {
  gemini: {
    name: 'gemini',
    displayName: 'Gemini',
    url: 'https://gemini.google.com/app',
    hostPattern: /gemini\.google\.com/i,
    composer: [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea .ql-editor',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]',
      'textarea[aria-label*="输入"]',
      'textarea',
    ],
    sendButton: [
      'button.send-button',
      'button[aria-label*="发送"]',
      'button[aria-label*="Send"]',
      'button[aria-label*="提交"]',
    ],
    stopButton: [
      'button[aria-label*="停止"]',
      'button[aria-label*="Stop"]',
      'button[data-test-id="stop-button"]',
    ],
    assistantMessage: [
      'model-response message-content',
      'model-response .markdown',
      'message-content',
      'model-response',
    ],
    loginUrlPatterns: [/accounts\.google\.com/i, /\/signin/i, /\/ServiceLogin/i],
    loginTextPatterns: [/Sign in to continue/i, /登录以继续/, /请登录/],
    captchaTextPatterns: [/verify you are human/i, /确认您是真人/i, /进行人机身份验证/i, /人机身份验证/i, /checking your browser/i],
    rateLimitTextPatterns: [/you(?:'ve| have) reached.*limit/i, /limit reached/i, /rate limit/i, /too many requests/i, /已达上限/i, /达到上限/i, /请求过多/i, /额度已用完/i, /稍后再试/i],
    enterSends: true,
  },
  chatgpt: {
    name: 'chatgpt',
    displayName: 'ChatGPT',
    url: 'https://chatgpt.com/',
    hostPattern: /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/i,
    composer: [
      'div#prompt-textarea[contenteditable="true"]',
      '#prompt-textarea',
      'div[contenteditable="true"].ProseMirror',
      'div.ProseMirror[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"][data-testid="prompt-textarea"]',
      'textarea#prompt-textarea',
    ],
    sendButton: [
      'button[data-testid="send-button"]',
      'button[aria-label*="发送"]',
      'button[aria-label*="Send"]',
      'button[aria-label*="Send message"]',
    ],
    stopButton: [
      'button[data-testid="stop-button"]',
      'button[aria-label*="停止"]',
      'button[aria-label*="Stop"]',
    ],
    assistantMessage: [
      // 2026 新界面（DIL 响应节点，无 data-message-author-role / data-testid）
      '[data-dil-response]',
      // 经典界面
      'div[data-message-author-role="assistant"]',
      'article[data-testid^="conversation-turn"] .markdown',
      'article[data-testid^="conversation-turn"]',
      '.markdown',
    ],
    loginUrlPatterns: [/auth\.openai\.com/i, /\/auth\/login/i, /\/login/i],
    loginTextPatterns: [/Sign in to ChatGPT/i, /Log in to ChatGPT/i, /登录以继续/, /免费注册/],
    captchaTextPatterns: [
      /verify you are human/i, /确认您是真人/i, /just a moment/i, /checking your browser/i,
      /进行人机身份验证/i, /人机验证/i,
      // Cloudflare 中文挑战页标题常为「请稍候…」，正文只有扩展注入内容
      /(^|\n)\s*请稍候…?\s*(\n|$)/, /检查您的浏览器/, /challenge-platform/i,
    ],
    rateLimitTextPatterns: [/you(?:'ve| have) reached.*limit/i, /limit reached/i, /rate limit/i, /too many requests/i, /usage limit/i, /已达上限/i, /达到上限/i, /请求过多/i, /稍后再试/i, /消息数量已达上限/i],
    enterSends: true,
  },
};

const MARKERS = {
  align: { start: '<<<ALIGN>>>', end: '<<<END_ALIGN>>>', kind: 'align' },
  cmd: { start: '<<<CMD_JSON>>>', end: '<<<END_CMD>>>', kind: 'cmd' },
  done: { start: '<<<PROJECT_DONE>>>', end: '<<<END_DONE>>>', kind: 'done' },
};

const ACTION_TYPES = ['write_file', 'edit_file', 'run_command', 'verify', 'asset_edit', 'manual_confirm'];

/** @param {string} engine */
function normalizeEngine(engine) {
  const e = String(engine || '').trim().toLowerCase();
  if (e === 'gemini' || e === 'google') return 'gemini';
  if (e === 'chatgpt' || e === 'gpt' || e === 'openai') return 'chatgpt';
  throw new Error(`不支持的引擎: ${engine}（可选 gemini / chatgpt）`);
}

/** @param {string} engine */
function getEngineConfig(engine) {
  const name = normalizeEngine(engine);
  return ENGINES[name];
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * 识别协议哨兵块是否存在。
 * @param {string} text
 */
function detectMarkers(text) {
  const s = String(text || '');
  const align = s.includes(MARKERS.align.start) || s.includes(MARKERS.align.end);
  const cmd = s.includes(MARKERS.cmd.start) || s.includes(MARKERS.cmd.end);
  const done = s.includes(MARKERS.done.start) || s.includes(MARKERS.done.end);
  return { align, cmd, done, any: align || cmd || done };
}

/**
 * 截取两个哨兵之间的内容（找不到起始/结束返回 null）。
 * @param {string} text
 * @param {string} start
 * @param {string} end
 * @returns {string|null}
 */
function sliceBetween(text, start, end) {
  const s = String(text || '');
  const i = s.indexOf(start);
  if (i < 0) return null;
  const from = i + start.length;
  const j = s.indexOf(end, from);
  return s.slice(from, j >= 0 ? j : undefined).trim();
}

/**
 * 尝试把模型输出里的 JSON 修成可解析（去掉代码栅栏、尾逗号、智能引号）。
 * @param {string} raw
 * @returns {{ ok: boolean, data?: any, error?: string }}
 */
function parseJsonLoose(raw) {
  if (raw == null) return { ok: false, error: 'empty' };
  let s = String(raw).trim();
  // 去掉 ```json ... ``` 代码栅栏
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  // 若前后有说明文字，截取首个 { 到末个 }
  if (!s.startsWith('{') && !s.startsWith('[')) {
    const a = s.indexOf('{'); const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) s = s.slice(a, b + 1);
  }
  try {
    return { ok: true, data: JSON.parse(s) };
  } catch (e1) {
    try {
      let repaired = s
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/\/\/[^\n\r]*/g, '');
      return { ok: true, data: JSON.parse(repaired) };
    } catch (e2) {
      return { ok: false, error: (e2 && e2.message) || 'invalid JSON' };
    }
  }
}

/**
 * 解析指挥官回复中的协议块。
 * @param {string} text
 * @returns {{ kind: 'align'|'cmd'|'done'|'prose'|'invalid', data?: any, content?: string, raw?: string, error?: string|null }}
 */
function extractBlock(s, start, end) {
  const i = s.indexOf(start);
  if (i < 0) return null;
  const from = i + start.length;
  const j = s.indexOf(end, from);
  if (j < 0) return null;
  return s.slice(from, j).trim();
}

function parseProtocolReply(text) {
  const s = String(text || '').trim();
  const cmdRaw = extractBlock(s, MARKERS.cmd.start, MARKERS.cmd.end);
  if (cmdRaw != null) {
    const parsed = parseJsonLoose(cmdRaw);
    if (!parsed.ok) {
      return { kind: 'invalid', raw: cmdRaw, error: `CMD_JSON 解析失败: ${parsed.error}` };
    }
    return { kind: 'cmd', data: parsed.data, raw: cmdRaw, error: null };
  }
  const doneRaw = extractBlock(s, MARKERS.done.start, MARKERS.done.end);
  if (doneRaw != null) {
    const parsed = parseJsonLoose(doneRaw);
    if (!parsed.ok) {
      // 完成块允许 JSON 为空/损坏时降级为 content，不阻塞收尾
      return { kind: 'done', data: null, content: doneRaw, raw: doneRaw, error: `PROJECT_DONE JSON 解析失败: ${parsed.error}` };
    }
    return { kind: 'done', data: parsed.data, raw: doneRaw, error: null };
  }
  const alignRaw = extractBlock(s, MARKERS.align.start, MARKERS.align.end);
  if (alignRaw != null) {
    return { kind: 'align', data: null, content: alignRaw, raw: alignRaw, error: null };
  }
  // 没有完整哨兵：若出现哨兵开头但缺结尾，视为损坏
  if (s.includes(MARKERS.cmd.start) || s.includes(MARKERS.done.start) || s.includes(MARKERS.align.start)) {
    return { kind: 'invalid', raw: s, error: '协议块缺少结束哨兵' };
  }
  return { kind: 'prose', raw: s, error: 'missing protocol block' };
}

/**
 * 校验执行指令（step）结构。返回 { valid, errors }。
 * @param {any} cmd
 */
function validateCommand(cmd) {
  /** @type {string[]} */
  const errors = [];
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    return { valid: false, errors: ['指令必须是 JSON 对象'] };
  }
  if (typeof cmd.step_id !== 'number' && typeof cmd.step_id !== 'string') errors.push('缺少 step_id');
  if (typeof cmd.title !== 'string' || !cmd.title.trim()) errors.push('缺少 title');
  if (typeof cmd.action_type !== 'string' || !ACTION_TYPES.includes(cmd.action_type)) {
    errors.push(`action_type 非法（允许: ${ACTION_TYPES.join(' / ')}）`);
  }
  if (!cmd.payload || typeof cmd.payload !== 'object' || Array.isArray(cmd.payload)) {
    errors.push('缺少 payload 对象');
  }
  if (typeof cmd.verify_rule !== 'string') errors.push('缺少 verify_rule 字符串');
  if (cmd.payload && typeof cmd.payload === 'object') {
    const p = cmd.payload;
    switch (cmd.action_type) {
      case 'write_file':
        if (typeof p.path !== 'string' || !p.path.trim()) errors.push('write_file 缺少 payload.path');
        if (typeof p.content !== 'string') errors.push('write_file 缺少 payload.content');
        break;
      case 'edit_file':
        if (typeof p.path !== 'string' || !p.path.trim()) errors.push('edit_file 缺少 payload.path');
        if (typeof p.search !== 'string' || typeof p.replace !== 'string') errors.push('edit_file 缺少 payload.search / payload.replace');
        break;
      case 'run_command':
        if (typeof p.command !== 'string' || !p.command.trim()) errors.push('run_command 缺少 payload.command');
        break;
      case 'verify':
        if (!Array.isArray(p.checks) || p.checks.length === 0) errors.push('verify 缺少 payload.checks 数组');
        break;
      case 'asset_edit':
        if (typeof p.description !== 'string' || !p.description.trim()) errors.push('asset_edit 缺少 payload.description');
        break;
      case 'manual_confirm':
        if (typeof p.question !== 'string' || !p.question.trim()) errors.push('manual_confirm 缺少 payload.question');
        break;
      default: break;
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * 根据页面读取结果判断状态。
 * @param {{ url?: string, title?: string, bodyTail?: string, captchaFrame?: boolean, hasComposer?: boolean }} pageState
 * @param {{ loginUrlPatterns?: RegExp[], loginTextPatterns?: RegExp[], captchaTextPatterns?: RegExp[], rateLimitTextPatterns?: RegExp[] }} [cfg]
 * @returns {{ status: 'ok'|'login_required'|'captcha'|'rate_limited'|'ui_changed', reason: string }}
 */
function classifyPageState(pageState, cfg) {
  const c = cfg || {};
  const url = String(pageState.url || '');
  const tail = String(pageState.bodyTail || '');
  const title = String(pageState.title || '');
  const hasComposer = !!pageState.hasComposer;
  const testAny = (patterns, text) => Array.isArray(patterns) && patterns.some((re) => {
    try { return re instanceof RegExp ? re.test(text) : false; } catch (e) { return false; }
  });

  if (pageState.captchaFrame) return { status: 'captcha', reason: '检测到验证码 iframe' };
  if (testAny(c.captchaTextPatterns, `${title}\n${tail}`)) return { status: 'captcha', reason: '检测到人机验证文案' };
  if (testAny(c.loginUrlPatterns, url)) return { status: 'login_required', reason: '页面跳转到登录页' };
  if (!hasComposer && testAny(c.loginTextPatterns, `${title}\n${tail}`)) {
    return { status: 'login_required', reason: '检测到登录提示' };
  }
  if (testAny(c.rateLimitTextPatterns, tail)) return { status: 'rate_limited', reason: '检测到额度/频率限制提示' };
  if (!hasComposer) return { status: 'ui_changed', reason: '未找到输入框（页面可能未加载完成或前端改版）' };
  return { status: 'ok', reason: 'ok' };
}

/**
 * 文本截断：保留头尾。
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {{ text: string, truncated: boolean, originalLength: number }}
 */
function truncateForTransport(text, maxChars = 60000) {
  const s = String(text || '');
  if (s.length <= maxChars) return { text: s, truncated: false, originalLength: s.length };
  const keepHead = Math.floor(maxChars * 0.6);
  const keepTail = maxChars - keepHead;
  const omitted = s.length - keepHead - keepTail;
  return {
    text: `${s.slice(0, keepHead)}\n\n...[truncated ${omitted} chars]...\n\n${s.slice(-keepTail)}`,
    truncated: true,
    originalLength: s.length,
  };
}

/**
 * 完成判定纯函数。
 * @param {{ generating?: boolean, text?: string, prevText?: string, stableForMs?: number, stableMs?: number, requireMarker?: boolean, markers?: { any?: boolean } }} input
 */
function completionVerdict(input) {
  const { generating, text, prevText, stableForMs = 0, stableMs = 2500, requireMarker, markers } = input || {};
  if (generating) return { done: false, reason: 'generating' };
  if (!text || !String(text).trim()) return { done: false, reason: 'empty_reply' };
  if (prevText != null && text === prevText) return { done: false, reason: 'unchanged' };
  if (requireMarker && !(markers && markers.any)) return { done: false, reason: 'no_marker' };
  if (stableForMs < stableMs) return { done: false, reason: 'unstable' };
  return { done: true, reason: 'complete' };
}

/** 拼装页面读取脚本参数（只传可序列化的字符串选择器）。 */
function selectorPayload(cfg) {
  return {
    composer: cfg.composer || [],
    sendButton: cfg.sendButton || [],
    stopButton: cfg.stopButton || [],
    assistantMessage: cfg.assistantMessage || [],
  };
}

/**
 * 在页面内读取 commander 所需状态（不修改页面）。
 * @param {import('playwright').Page} page
 * @param {string} engine
 */
async function readPageState(page, engine) {
  const cfg = getEngineConfig(engine);
  const payload = selectorPayload(cfg);
  const raw = await page.evaluate((p) => {
    const isVisible = (el) => {
      if (!el) return false;
      try {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const s = window.getComputedStyle(el);
        return s && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
      } catch (e) { return false; }
    };
    const pickFirstVisible = (sels) => {
      for (const sel of sels) {
        let els;
        try { els = document.querySelectorAll(sel); } catch (e) { continue; }
        for (const el of els) if (isVisible(el)) return el;
      }
      return null;
    };
    const pickLastVisible = (sels) => {
      for (const sel of sels) {
        let els;
        try { els = document.querySelectorAll(sel); } catch (e) { continue; }
        let found = null;
        for (const el of els) if (isVisible(el)) found = el;
        if (found) return found;
      }
      return null;
    };
    const composer = pickFirstVisible(p.composer);
    let composerText = '';
    if (composer) {
      try { composerText = (typeof composer.value === 'string') ? composer.value : (composer.innerText || composer.textContent || ''); } catch (e) { composerText = ''; }
    }
    const stopHit = pickFirstVisible(p.stopButton);
    let generating = !!stopHit;
    if (!generating) {
      try {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        generating = btns.some((b) => {
          if (!isVisible(b)) return false;
          const label = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''} ${b.getAttribute('title') || ''}`;
          if (/listening|收听|朗读/i.test(label)) return false;
          return /(stop|停止|中止)/i.test(label);
        });
      } catch (e) { /* ignore */ }
    }
    const assistant = pickLastVisible(p.assistantMessage);
    let assistantText = '';
    let assistantCount = 0;
    if (assistant) {
      try { assistantText = assistant.innerText || assistant.textContent || ''; } catch (e) { assistantText = ''; }
      // 统计当前命中层级的可见 assistant 消息数（用于判断是否出现了新一轮回复）
      for (const sel of p.assistantMessage) {
        let els;
        try { els = document.querySelectorAll(sel); } catch (e) { continue; }
        const vis = Array.from(els).filter(isVisible);
        if (vis.length) { assistantCount = vis.length; break; }
      }
    }
    let captchaFrame = false;
    try {
      captchaFrame = Array.from(document.querySelectorAll('iframe')).some((f) => isVisible(f) && /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile/i.test(f.src || ''));
    } catch (e) { /* ignore */ }
    const body = document.body ? (document.body.innerText || '') : '';
    return {
      url: location.href,
      title: document.title || '',
      hasComposer: !!composer,
      composerText: composerText.trim(),
      sendVisible: !!pickFirstVisible(p.sendButton),
      stopVisible: generating,
      assistantFound: !!assistant,
      assistantCount,
      assistantText: assistantText.trim(),
      captchaFrame,
      bodyTail: body.slice(-2500),
      readyState: document.readyState,
    };
  }, payload);
  const verdict = classifyPageState(raw, cfg);
  return {
    ...raw,
    status: verdict.status,
    statusReason: verdict.reason,
    generating: !!raw.stopVisible,
    logged_in: verdict.status !== 'login_required',
  };
}

/**
 * 找到首个可见的 locator。
 * @param {import('playwright').Page} page
 * @param {string[]} selectors
 */
async function findVisibleLocator(page, selectors) {
  for (const sel of selectors || []) {
    let loc;
    try { loc = page.locator(sel); } catch (e) { continue; }
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const item = loc.nth(i);
      const vis = await item.isVisible().catch(() => false);
      if (vis) return item;
    }
  }
  return null;
}

/**
 * 打开（或导航到）指定引擎的会话页面。仅导航目标页，不触碰 Hesi 管理页。
 * @param {import('playwright').Page} page
 * @param {string} engine
 * @param {{ fresh?: boolean, navTimeoutMs?: number }} [opts]
 */
async function openCommanderPage(page, engine, opts = {}) {
  const cfg = getEngineConfig(engine);
  const fresh = opts.fresh !== false;
  if (fresh) {
    await page.goto(cfg.url, { waitUntil: 'domcontentloaded', timeout: opts.navTimeoutMs || 45000 }).catch(() => {});
  }
  // 等待页面就绪（SPA 冷加载/跳转需要时间；遇到验证码页等待最多 6s 看是否自动通过）
  const readyTimeoutMs = opts.readyTimeoutMs == null ? 20000 : opts.readyTimeoutMs;
  const readyStarted = Date.now();
  let state;
  for (;;) {
    await sleep(600);
    try {
      state = await readPageState(page, engine);
    } catch (e) {
      if (Date.now() - readyStarted >= readyTimeoutMs) throw e;
      continue;
    }
    if (state.status === 'ok') break;
    const waited = Date.now() - readyStarted;
    if (state.status === 'captcha' && waited >= 6000) break;
    if ((state.status === 'login_required' || state.status === 'rate_limited') && waited >= 3000) break;
    if (waited >= readyTimeoutMs) break;
  }
  return {
    ok: state.status === 'ok',
    status: state.status,
    statusReason: state.statusReason,
    url: state.url,
    title: state.title,
    logged_in: state.logged_in,
    composer_ready: state.hasComposer,
    generating: state.generating,
    state,
  };
}

/**
 * 向输入框填入文本（优先 fill，失败回退 click + insertText）。
 * @param {import('playwright').Page} page
 * @param {import('playwright').Locator} composer
 * @param {string} text
 */
async function fillComposer(page, composer, text) {
  try {
    await composer.fill(text, { timeout: 6000 });
    return true;
  } catch (e) { /* fallback below */ }
  try {
    await composer.click({ timeout: 5000 });
    try { await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); } catch (e) { /* ignore */ }
    await page.keyboard.insertText(text);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 发送一条消息并等待回复结束。
 * @param {import('playwright').Page} page
 * @param {string} engine
 * @param {string} text
 * @param {{ timeoutMs?: number, pollMs?: number, stableMs?: number, requireMarker?: boolean, maxChars?: number, onEvent?: (evt: object) => void }} [opts]
 */
async function askCommander(page, engine, text, opts = {}) {
  const cfg = getEngineConfig(engine);
  const timeoutMs = opts.timeoutMs == null ? 180000 : opts.timeoutMs;
  const pollMs = opts.pollMs == null ? 700 : opts.pollMs;
  const stableMs = opts.stableMs == null ? 2500 : opts.stableMs;
  const requireMarker = opts.requireMarker !== false;
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const inputText = String(text || '');
  if (!inputText.trim()) return { ok: false, status: 'empty_input', text: '', markers: detectMarkers(''), elapsed_ms: 0 };

  const before = await readPageState(page, engine);
  if (before.status !== 'ok') {
    return {
      ok: false, status: before.status, statusReason: before.statusReason,
      url: before.url, text: before.assistantText || '', markers: detectMarkers(before.assistantText || ''),
      elapsed_ms: elapsed(),
    };
  }
  const prevAssistantText = before.assistantText || '';
  const prevAssistantCount = before.assistantCount || 0;
  const composer = await findVisibleLocator(page, cfg.composer);
  if (!composer) {
    return { ok: false, status: 'ui_changed', statusReason: '未找到可见输入框', text: '', markers: detectMarkers(''), elapsed_ms: elapsed() };
  }
  const filled = await fillComposer(page, composer, inputText);
  if (!filled) {
    return { ok: false, status: 'ui_changed', statusReason: '无法向输入框写入文本', text: '', markers: detectMarkers(''), elapsed_ms: elapsed() };
  }
  await sleep(350 + Math.floor(Math.random() * 400));

  // 发送：默认 Enter；若输入框内容未被清空，回退点发送按钮
  try { await page.keyboard.press('Enter'); } catch (e) { /* ignore */ }
  await sleep(900);
  let afterSend = await readPageState(page, engine);
  if (!afterSend.generating && afterSend.composerText && afterSend.composerText.length >= Math.min(20, Math.max(4, inputText.trim().length * 0.8))) {
    const sendBtn = await findVisibleLocator(page, cfg.sendButton);
    if (sendBtn) await sendBtn.click({ timeout: 4000 }).catch(() => {});
    else if (cfg.enterSends) await page.keyboard.press('Enter').catch(() => {});
    await sleep(600);
    afterSend = await readPageState(page, engine);
  }
  if (typeof opts.onEvent === 'function') {
    try { opts.onEvent({ event: 'sent', elapsed_ms: elapsed() }); } catch (e) { /* ignore */ }
  }

  let lastText = '';
  let lastChangeAt = Date.now();
  let sawGenerating = false;
  const deadline = started + Math.max(1000, timeoutMs);

  while (Date.now() < deadline) {
    await sleep(pollMs);
    let st;
    try {
      st = await readPageState(page, engine);
    } catch (e) {
      // 页面可能正在跳转/刷新，稍后重试
      continue;
    }
    if (st.status !== 'ok') {
      const t = st.assistantText || '';
      return {
        ok: false, status: st.status, statusReason: st.statusReason, engine: cfg.name,
        url: st.url, text: truncateForTransport(t, opts.maxChars).text,
        markers: detectMarkers(t), elapsed_ms: elapsed(),
      };
    }
    if (st.generating) sawGenerating = true;
    const t = st.assistantText || '';
    const markers = detectMarkers(t);
    if (t !== lastText) {
      lastText = t;
      lastChangeAt = Date.now();
    }
    const stableForMs = Date.now() - lastChangeAt;
    // 对话中新增了 assistant 节点时，即便文本与上一轮恰好相同也应视为“已变化”
    const grewNewReply = (st.assistantCount || 0) > prevAssistantCount;
    const verdict = completionVerdict({
      generating: st.generating,
      text: t,
      prevText: grewNewReply ? null : prevAssistantText,
      stableForMs,
      stableMs,
      requireMarker,
      markers,
    });
    if (verdict.done) {
      const trunc = truncateForTransport(t, opts.maxChars);
      return {
        ok: true,
        status: markers.any ? 'ok' : 'ok_no_marker',
        engine: cfg.name,
        url: st.url,
        text: trunc.text,
        truncated: trunc.truncated,
        original_chars: trunc.originalLength,
        markers,
        elapsed_ms: elapsed(),
        saw_generating: sawGenerating,
      };
    }
    // 发送后页面可能先跳转/重渲染（此时回复节点短暂为空），因此空回复判定要保守：
    // 至少等待 max(12s, 3×stableMs) 且生成标志消失、文本仍为空，才返回 empty_reply。
    if (verdict.reason === 'empty_reply' && !st.generating && stableForMs >= stableMs
      && elapsed() > Math.max(12000, stableMs * 3)) {
      return {
        ok: false,
        status: 'empty_reply',
        statusReason: '生成已结束但未提取到回复文本',
        engine: cfg.name,
        url: st.url,
        text: '',
        markers,
        elapsed_ms: elapsed(),
        saw_generating: sawGenerating,
      };
    }
  }

  // 超时：返回当前已抓到的最后回复，便于上层决定等待/人工接管
  let finalText = lastText;
  let finalUrl = '';
  try {
    const st = await readPageState(page, engine);
    finalText = st.assistantText || finalText;
    finalUrl = st.url;
  } catch (e) { /* ignore */ }
  const trunc = truncateForTransport(finalText, opts.maxChars);
  return {
    ok: false,
    status: 'timeout',
    statusReason: `等待回复超时（${timeoutMs}ms）`,
    engine: cfg.name,
    url: finalUrl,
    text: trunc.text,
    truncated: trunc.truncated,
    markers: detectMarkers(finalText),
    elapsed_ms: elapsed(),
  };
}

/**
 * 开新会话（导航到引擎首页）；如提供 firstMessage 则直接发送并等待回复。
 * @param {import('playwright').Page} page
 * @param {string} engine
 * @param {{ firstMessage?: string, timeoutMs?: number, onEvent?: (evt: object) => void }} [opts]
 */
async function newChatCommander(page, engine, opts = {}) {
  const opened = await openCommanderPage(page, engine, { fresh: true });
  if (!opened.ok || !opts.firstMessage) return opened;
  const asked = await askCommander(page, engine, opts.firstMessage, { timeoutMs: opts.timeoutMs, onEvent: opts.onEvent });
  return { ...opened, reply: asked };
}

/**
 * 生成协议首条消息（固定提示词 + 任务卡）。
 * @param {string} protocolPrompt
 * @param {string} taskCard
 */
function buildInitMessage(protocolPrompt, taskCard) {
  return `${protocolPrompt}\n\n===== TASK_CARD =====\n${taskCard}`;
}

module.exports = {
  ENGINES,
  MARKERS,
  ACTION_TYPES,
  normalizeEngine,
  getEngineConfig,
  detectMarkers,
  sliceBetween,
  parseJsonLoose,
  parseProtocolReply,
  validateCommand,
  classifyPageState,
  truncateForTransport,
  completionVerdict,
  readPageState,
  findVisibleLocator,
  openCommanderPage,
  askCommander,
  newChatCommander,
  buildInitMessage,
};
