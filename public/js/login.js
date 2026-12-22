/**
 * 透明登录页逻辑（v0.9.3）—— 免 build 独立脚本，由 /login.html 引入。
 *
 * 行为：
 *   - 拉取公开端点 /api/auth/status 决定形态：
 *       authed        → 直接跳回 next（或首页）
 *       needsSetup    → 首次设置管理员账号（bootstrap）
 *       其余 exposed   → 登录表单
 *   - 登录/设置成功后，服务端下发 httpOnly 会话 cookie，前端重定向回应用。
 *   - 暴露（非回环）时显示一行安全提示。
 *   - 未登录视图含"新手引导"自动轮播气泡。
 */
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const form = $('form');
  const userEl = $('user');
  const passEl = $('pass');
  const confirmEl = $('confirm');
  const errEl = $('err');
  const titleEl = $('title');
  const subEl = $('sub');
  const noteEl = $('exposure-note');
  const submitEl = $('submit');
  const lblUser = $('lbl-user');
  const lblPass = $('lbl-pass');
  const lblConfirm = $('lbl-confirm');
  const setupTokenEl = $('setup-token');
  const lblSetupToken = $('lbl-setup-token');
  const setupTokenNote = $('setup-token-note');

  const tips = [
    '对话：在底部输入框提问，支持多模型与工具调用。',
    '多维表格：把数据变成可协作看板，支持实时同步。',
    '知识库：把文档交给 Hesi，问答时自动检索相关内容。',
    '协同空间：和队友共享工作区，AI 在其中帮你推进任务。',
    '连接器：接入外部服务，把能力扩展成可调用工具。',
  ];

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderOnboarding() {
    const list = $('ob-list');
    let i = 0;
    function show() {
      const div = document.createElement('div');
      div.className = 'ob-item';
      div.textContent = tips[i]; // tips 为硬编码静态文案，无用户输入，安全
      list.replaceChildren(div);
      i = (i + 1) % tips.length;
    }
    show();
    setInterval(show, 3500);
  }

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { ok: r.ok, status: r.status, data: data };
      });
    });
  }

  function redirectNext() {
    const params = new URLSearchParams(location.search);
    let next = params.get('next') || '/';
    // next 必须经过编码传入；拦截开放重定向（绝对协议 / 协议相对 URL）。
    if (next.indexOf('://') !== -1 || next.indexOf('//') === 0) next = '/';
    location.href = next;
  }

  function showError(msg) { errEl.textContent = msg || ''; }

  function doLogout() {
    api('POST', '/api/auth/logout').then(function () { location.reload(); })
      .catch(function () { location.reload(); });
  }

  function renderStatusBar(data) {
    const el = $('auth-status');
    if (!el) return;
    const exp = data.exposure || {};
    if (data.authed && data.user) {
      el.innerHTML = '<span class="sb-dot on"></span><span>已登录为 ' +
        escapeHtml(data.user.username) + '</span><button id="sb-logout">退出</button>';
      el.querySelector('#sb-logout').addEventListener('click', doLogout);
    } else if (exp.level === 'loopback') {
      el.innerHTML = '<span class="sb-dot on"></span><span>本机访问 · 免登录自动进入</span>';
    } else if (data.needsSetup) {
      el.innerHTML = '<span class="sb-dot off"></span><span>首次使用 · 请创建管理员账号</span>';
    } else {
      el.innerHTML = '<span class="sb-dot off"></span><span>局域网访问 · 请登录后继续</span>';
    }
    el.hidden = false;
  }

  // data: /api/auth/status 的响应。回环时其中带 setupToken，直接回填，机主无需翻控制台。
  function enterSetup(data) {
    const needToken = !!(data && data.setupTokenRequired);
    const presetToken = (data && data.setupToken) || '';
    titleEl.textContent = '首次设置';
    subEl.textContent = '创建管理员账号（老板权限）。设置后请牢记密码。';
    lblUser.textContent = '管理员用户名';
    // 与服务端 assertPasswordStrength 保持一致（少于 8 位服务端会直接 400）
    lblPass.textContent = '管理员密码（至少 8 位）';
    lblConfirm.hidden = false;
    confirmEl.hidden = false;
    if (needToken) {
      setupTokenEl.hidden = false;
      lblSetupToken.hidden = false;
      if (presetToken) {
        setupTokenEl.value = presetToken;
        setupTokenNote.hidden = true;
      } else {
        setupTokenNote.hidden = false;
      }
    }
    submitEl.textContent = '创建并进入';
    form.onsubmit = function (e) {
      e.preventDefault();
      showError('');
      const u = userEl.value.trim();
      const p = passEl.value;
      const c = confirmEl.value;
      if (!u || !p) return showError('请填写用户名和密码');
      if (p.length < 8) return showError('密码至少 8 位');
      if (p !== c) return showError('两次输入的密码不一致');
      const body = { username: u, password: p };
      // 服务端 bootstrap 强制校验一次性令牌（防局域网抢先注册），必须带上。
      const tok = (setupTokenEl.value || '').trim();
      if (tok) body.setupToken = tok;
      if (needToken && !tok) return showError('请填写设置令牌（见服务端 data/setup-token.txt 或控制台「首次设置令牌：」）');
      api('POST', '/api/auth/bootstrap', body).then(function (r) {
        if (r.ok) return redirectNext();
        // 服务端把「去哪儿找令牌」放在 hint 里，必须一并展示，否则用户只看到一句"无效或缺失"。
        const d = r.data || {};
        let msg = d.error || ('设置失败 (' + r.status + ')');
        if (d.hint) msg += ' ' + d.hint;
        showError(msg);
      }).catch(function (e2) { showError('网络错误：' + (e2 && e2.message)); });
    };
  }

  function enterLogin() {
    titleEl.textContent = '登录';
    subEl.textContent = '登录以使用 Hesi（合思）。';
    lblUser.textContent = '用户名';
    lblPass.textContent = '密码';
    lblConfirm.hidden = true;
    confirmEl.hidden = true;
    submitEl.textContent = '登录';
    form.onsubmit = function (e) {
      e.preventDefault();
      showError('');
      const u = userEl.value.trim();
      const p = passEl.value;
      if (!u || !p) return showError('请填写用户名和密码');
      api('POST', '/api/auth/login', { username: u, password: p }).then(function (r) {
        if (r.ok) return redirectNext();
        showError((r.data && r.data.error) || ('登录失败 (' + r.status + ')'));
      }).catch(function (e2) { showError('网络错误：' + (e2 && e2.message)); });
    };
  }

  function init() {
    renderOnboarding();
    api('GET', '/api/auth/status').then(function (r) {
      if (!r.ok || !r.data) { showError('无法连接服务'); return; }
      renderStatusBar(r.data);
      if (r.data.authed) return redirectNext();
      if (r.data.exposure && r.data.exposure.level !== 'loopback') noteEl.hidden = false;
      if (r.data.needsSetup) enterSetup(r.data);
      else enterLogin();
    }).catch(function () { showError('网络错误'); });
  }

  init();
})();
