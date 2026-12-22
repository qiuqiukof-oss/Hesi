/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
// ============================================================
// Auth Gate — transparent login for the browser console.
//
// 透明登录（v0.9.3）：后端对非回环绑定的 /api 路由强制 requireAuth。本脚本：
//   1. 探测 GET /api/auth/me 了解是否已登录；
//   2. 已登录 → 显示登录态 chip + 退出；
//   3. 401（暴露且未登录）→ 在当前主页（欢迎全景）之上盖半透明登录浮层：主页可见但不可操作；
//      /login.html 仍保留为独立整页入口（直链 / 退出后回环场景）。
//   4. 本机回环免登录，直接以 admin 进入，零摩擦。
// 登录成功后服务端下发 `hesi_session` httpOnly cookie，浏览器同源 fetch 自动携带，
// 无需手动 token 拼接，bundle 不被触碰。
//
// Self-contained: injects its own DOM + minimal styles so it works uniformly
// on the main console and the standalone management pages (no shared CSS needed).
// Loaded as a plain <script> (not bundled) — safe to drop onto any page.
// ============================================================
(function () {
  'use strict';

  const CHIP_ID = 'hesi-auth-chip';
  const STYLE_ID = 'hesi-auth-style';

  const css = `
  #hesi-auth-chip{position:fixed;left:94px;bottom:4px;z-index:9000;
    display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:14px;
    font:11px/1.2 system-ui,-apple-system,'Segoe UI',sans-serif;cursor:default;
    background:rgba(20,22,28,.92);color:#e8e8ec;border:1px solid rgba(255,255,255,.12);
    box-shadow:0 4px 18px rgba(0,0,0,.35);backdrop-filter:blur(6px);}
  #hesi-auth-chip .ha-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;}
  #hesi-auth-chip .ha-dot.on{background:#3ec46d;}
  #hesi-auth-chip .ha-dot.off{background:#e0a440;}
  #hesi-auth-chip button{margin-left:4px;border:0;background:rgba(255,255,255,.12);
    color:inherit;font:inherit;padding:3px 8px;border-radius:11px;cursor:pointer;}
  #hesi-auth-chip button:hover{background:rgba(255,255,255,.22);}
  #hesi-auth-overlay{position:fixed;inset:0;z-index:9500;display:flex;align-items:center;
    justify-content:center;background:rgba(8,10,16,.28);backdrop-filter:blur(6px);}
  #hesi-auth-overlay .ha-modal{width:320px;max-width:90vw;background:#1b1d24;color:#e8e8ec;
    border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:22px;
    box-shadow:0 18px 60px rgba(0,0,0,.5);font-family:system-ui,-apple-system,'Segoe UI',sans-serif;}
  #hesi-auth-overlay h2{margin:0 0 6px;font-size:17px;display:flex;align-items:center;gap:8px;}
  #hesi-auth-overlay .ha-sub{font-size:12px;color:#9aa3b2;margin:0 0 14px;}
  #hesi-auth-overlay .ha-tips{font-size:11px;color:#7a8398;margin-top:14px;line-height:1.5;min-height:30px;
    border-top:1px solid rgba(255,255,255,.08);padding-top:10px;}
  #hesi-auth-overlay label{display:block;font-size:12px;color:#aab;margin:10px 0 4px;}
  #hesi-auth-overlay input{width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;
    border:1px solid rgba(255,255,255,.18);background:#101218;color:#eee;font-size:14px;}
  #hesi-auth-overlay .ha-err{color:#ff7a7a;font-size:12px;margin-top:8px;min-height:14px;}
  #hesi-auth-overlay .ha-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;}
  #hesi-auth-overlay button.ha-btn{padding:8px 16px;border-radius:8px;border:0;cursor:pointer;font-size:14px;}
  #hesi-auth-overlay button.ha-primary{background:#3b82f6;color:#fff;}
  #hesi-auth-overlay button.ha-primary:hover{background:#2f6fd6;}
  #hesi-auth-overlay button.ha-ghost{background:rgba(255,255,255,.1);color:#eee;}
  `;

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = css;
    document.head.appendChild(s);
  }

  // 本组件是自包含的独立 <script>（不进 bundle），故内联一份最小转义实现，
  // 而不是依赖 public/escape.js —— 管理页与主控台都能原样引入。
  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then((r) => Promise.resolve({ ok: r.ok, status: r.status, data: r.json() }))
      .then(async (x) => ({ ok: x.ok, status: x.status, data: await x.data.catch(() => ({})) }));
  }

  function ensureChip() {
    let chip = document.getElementById(CHIP_ID);
    if (chip) return chip;
    chip = document.createElement('div');
    chip.id = CHIP_ID;
    chip.style.display = 'none';
    document.body.appendChild(chip);
    return chip;
  }

  function onAuthed(user) {
    const chip = ensureChip();
    const name = (user && user.username) || '用户';
    chip.innerHTML = '<span class="ha-dot on"></span><span>👤 ' + escapeHtml(name) + '</span>' +
      '<button id="ha-logout">退出</button>';
    chip.style.display = 'inline-flex';
    chip.querySelector('#ha-logout').addEventListener('click', doLogout);
    // 重新探测记忆子系统（现在同源 fetch 会自动带上 hesi_session cookie）
    const Q = window.QCLI || {};
    if (Q.MemorySession && typeof Q.MemorySession.ensureEnabled === 'function') {
      Q.MemorySession.ensureEnabled().catch(function () {});
    }
    document.dispatchEvent(new CustomEvent('hesi:authed', { detail: { user: user } }));
  }

  function showLocal() {
    const chip = ensureChip();
    chip.style.display = 'none';
    chip.innerHTML = '';
  }

  function doLogout() {
    api('POST', '/api/auth/logout').then(function () {
      // 退出后整页刷新：init 会据暴露状态决定跳登录页或维持本机免登录。
      location.reload();
    }).catch(function () { location.reload(); });
  }

  function showLoginOverlay() {
    if (document.getElementById('hesi-auth-overlay')) return;
    api('GET', '/api/auth/status').then(function (r) {
      renderOverlay((r && r.data) || {});
    }).catch(function () { renderOverlay({}); });
  }

  function renderOverlay(st) {
    if (document.getElementById('hesi-auth-overlay')) return;
    const mode = st.needsSetup ? 'setup' : 'login';
    const lvl = st.exposure && st.exposure.level;
    let expo = '';
    if (lvl === 'loopback') expo = '本机访问';
    else if (lvl === 'lan') expo = '局域网访问';
    else if (lvl === 'public') expo = '公网访问';
    const title = mode === 'setup' ? '首次设置管理员' : '登录 Hesi';
    let sub;
    if (mode === 'setup') {
      sub = st.setupTokenRequired
        ? '需要一次性设置令牌：见服务端 data/setup-token.txt 或控制台「首次设置令牌：」。'
        : '首次启动，请创建管理员账号。';
    } else sub = expo ? expo + ' · 请登录后继续' : '请登录后继续';
    // 请求来自本机时 /api/auth/status 会直接回带 setupToken（机主本人），自动填充免翻控制台。
    const setupTokenField = (mode === 'setup' && st.setupTokenRequired)
      ? '<label>设置令牌</label><input id="ha-setup-token" type="text" autocomplete="off" value="'
        + escapeHtml(st.setupToken || '') + '" placeholder="data/setup-token.txt 里的令牌" />'
      : '';
    const overlay = document.createElement('div');
    overlay.id = 'hesi-auth-overlay';
    overlay.innerHTML =
      '<div class="ha-modal">' +
        '<h2>🔐 ' + escapeHtml(title) + '</h2>' +
        '<div class="ha-sub">' + escapeHtml(sub) + '</div>' +
        '<form id="ha-form">' +
          '<label>' + (mode === 'setup' ? '管理员账号' : '账号') + '</label>' +
          '<input id="ha-user" autocomplete="username" placeholder="' + (mode === 'setup' ? 'admin' : '用户名') + '" />' +
          setupTokenField +
          '<label>密码</label>' +
          '<input id="ha-pass" type="password" autocomplete="current-password" placeholder="••••••" />' +
          '<div class="ha-err" id="ha-err"></div>' +
          '<div class="ha-actions">' +
            '<button type="submit" class="ha-btn ha-primary" id="ha-submit">' + (mode === 'setup' ? '创建并进入' : '登录') + '</button>' +
          '</div>' +
        '</form>' +
        '<div class="ha-tips" id="ha-tips"></div>' +
      '</div>';
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    const tips = [
      '对话：在底部输入框提问，支持多模型与工具调用。',
      '多维表格：把数据变成可协作看板，支持实时同步。',
      '知识库：把文档交给 Hesi，问答时自动检索相关内容。',
      '协同空间：和队友共享工作区，AI 在其中帮你推进任务。',
      '连接器：接入外部服务，把能力扩展成可调用工具。',
    ];
    const tipEl = overlay.querySelector('#ha-tips');
    let ti = 0;
    if (tipEl) {
      tipEl.textContent = tips[0];
      setInterval(function () { ti = (ti + 1) % tips.length; if (tipEl) tipEl.textContent = tips[ti]; }, 3500);
    }
    const form = overlay.querySelector('#ha-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      const user = overlay.querySelector('#ha-user').value.trim();
      const pass = overlay.querySelector('#ha-pass').value;
      const errEl = overlay.querySelector('#ha-err');
      if (!user || !pass) { errEl.textContent = '请填写账号和密码'; return; }
      const url = mode === 'setup' ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = mode === 'setup'
        ? { username: user, password: pass, role: 'admin', setupToken: (overlay.querySelector('#ha-setup-token') && overlay.querySelector('#ha-setup-token').value) || '' }
        : { username: user, password: pass };
      api('POST', url, body).then(function (res) {
        if (res.ok) {
          overlay.remove();
          document.body.style.overflow = '';
          location.reload();
        } else {
          // hint 里带着「去哪儿找设置令牌」，漏掉它用户就只看到一句"无效或缺失"。
          const d = res.data || {};
          let m = d.error || d.message || '登录失败';
          if (d.hint) m += ' ' + d.hint;
          errEl.textContent = m;
        }
      }).catch(function () { errEl.textContent = '网络错误'; });
    });
  }

  function init() {
    injectStyle();
    api('GET', '/api/auth/me').then(function (r) {
      if (r.ok && r.data) {
        const user = r.data.user;
        if (user) onAuthed(user);
        else showLocal(); // 本机回环自动 admin
      } else if (r.status === 401) {
        // 暴露且未登录 → 在当前主页之上盖半透明登录浮层（主页全景可见但不可操作）。
        showLoginOverlay();
      } else {
        showLocal();
      }
    }).catch(function () {
      // 网络/服务端未就绪：先隐藏，不阻塞控制台
      showLocal();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
