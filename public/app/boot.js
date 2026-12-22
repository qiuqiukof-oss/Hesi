/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Boot — 初始化入口、UI 面板事件绑定
//
// 原 app.js §18(部分) + §21 + §20(部分) + §22
// ============================================================

/** @typedef {import('../types').QCLI} QCLI */

import { state, dom, setupCategoryFilters } from '../state.js';
import { __ as _i18n__, setLanguage, applyLanguage, _locale } from '../i18n.js';
import { setReconnecting } from './shared.js';
import { initTerminal, restoreFontSize } from './terminal.js';
import { initSidebar, loadCLIs } from './sidebar.js';
import { getPreferredTheme, applyTheme, loadThemeFromServer, getStyle, applyStyle } from '../components/theme-switcher.js';
import { safeStorage } from '../lib/storage.js';
import { createPermissionPanel } from './permission-panel.js';
import { initQuotaStatus } from './quota-status.js';

const __ = _i18n__ || function(k) { return k; };

const Q = /** @type {QCLI} */ (window.QCLI || {});

// ──────────────────────────────────────────────
// Ctrl+I — toggle chat panel
// ──────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'i' && !e.repeat) {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    e.preventDefault();
    Q.ChatUI?.toggleChat?.();
  }
});

// ──────────────────────────────────────────────
// Inject spin keyframe animation
// ──────────────────────────────────────────────
(function injectSpinStyle() {
  const style = document.createElement('style');
  style.textContent = `
    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(style);
})();

// ──────────────────────────────────────────────
// Init — main entry point
// ──────────────────────────────────────────────
function init() {
  initTerminal();
  setupCategoryFilters();
  initSidebar();
  initQuotaStatus();

  // ── Connection Lost — click to reconnect ──
  if (dom.connectionLost) {
    dom.connectionLost.addEventListener('click', () => {      // Show spinner
      const spinner = dom.connectionLost.querySelector('.reconnect-spinner');
      if (spinner) spinner.classList.remove('hidden');
      dom.connectionLost.classList.remove('visible');

      setTimeout(() => {
        state.reconnectAttempts = 0;
        Q.showProgressBar?.();
        dom.welcomeOverlay.classList.remove('welcome-loaded');
        Q.wsConnect();
        loadCLIs();
        if (spinner) spinner.classList.add('hidden');
        setReconnecting(false);
      }, 500);
    });
  }

  // ── Wire up Custom CSS button ──
  const cssBtn = document.getElementById('custom-css-btn');
  if (cssBtn && Q.CustomCSS) {
    cssBtn.addEventListener('click', () => Q.CustomCSS.open());
  }

  // ── Wire up Settings button ──
  const settingsBtn = document.getElementById('settings-btn');
  if (settingsBtn && Q.Settings) {
    settingsBtn.addEventListener('click', () => Q.Settings.open());
  }

  // ── Wire up AI Settings modal ──
  const aiSettingsBtn = document.getElementById('ai-settings-btn');
  const aiSettingsOverlay = document.getElementById('ai-settings-overlay');
  const aiSettingsForm = document.getElementById('ai-settings-form');
  const aiSettingsCancel = document.getElementById('ai-settings-cancel');
  const aiSettingsStatus = document.getElementById('ai-settings-status');

  if (aiSettingsBtn && aiSettingsOverlay) {
    aiSettingsBtn.addEventListener('click', () => {
      // C 净化版（v0.8.0）：provider/API Key/模型/BaseURL 统一由后端「模型服务」配置，
      // 前端 AI 设置仅保留「规划/核查专用模型」+「推理强度」两个非敏感选择。
      const savedPlanModel = Q.ChatAPI?.getPlanModel?.() || '';
      const planModelEl = document.getElementById('ai-model-plan');
      if (planModelEl) planModelEl.value = savedPlanModel;
      // 推理强度开关：默认展开（无 provider/model 可判时按当前选择显示）
      const rcLabel = document.getElementById('ai-reasoning-label');
      const rcEl = document.getElementById('ai-reasoning-effort');
      if (rcLabel && rcEl) {
        rcLabel.classList.remove('hidden');
        rcEl.value = Q.ReasoningConfig?.getReasoningEffort?.() || 'standard';
      }
      // BYOK：加载个人模型配置（成员也能用；不配则回落公司默认）
      loadPersonalLLM();
      if (aiSettingsStatus) { aiSettingsStatus.classList.add('hidden'); aiSettingsStatus.textContent = ''; }
      aiSettingsOverlay.classList.remove('hidden');
    });

    aiSettingsOverlay.addEventListener('click', (e) => {
      if (e.target === aiSettingsOverlay) aiSettingsOverlay.classList.add('hidden');
    });
  }

  // ── 个人模型配置（BYOK）：加载 / 保存 / 清除 ──
  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function personalLlmEls() {
    return {
      prov: document.getElementById('ai-llm-provider'),
      key: document.getElementById('ai-llm-key'),
      base: document.getElementById('ai-llm-base'),
      model: document.getElementById('ai-llm-model'),
      hasKey: document.getElementById('ai-llm-haskey'),
    };
  }
  async function loadPersonalLLM() {
    const els = personalLlmEls();
    if (!els.prov) return;
    try {
      const d = await fetch('/api/settings/llm', { credentials: 'same-origin' }).then((r) => r.json());
      const defs = d.providers || [];
      let opts = '<option value="">（不指定 → 用公司默认）</option>'
        + defs.map((p) => `<option value="${escHtml(p.id)}"${d.provider === p.id ? ' selected' : ''}>${escHtml(p.name)}</option>`).join('');
      // 自定义 http(s) 地址 provider（不在注册表）：保留为文本项
      if (d.provider && !defs.some((p) => p.id === d.provider)) {
        opts += `<option value="${escHtml(d.provider)}" selected>${escHtml(d.provider)}（自定义地址）</option>`;
      }
      els.prov.innerHTML = opts;
      if (els.base) els.base.value = d.baseUrl || '';
      if (els.model) els.model.value = d.model || '';
      if (els.key) { els.key.value = ''; els.key.placeholder = d.hasKey ? '已配置（留空 = 保留）' : '粘贴你的 API Key'; }
      if (els.hasKey) {
        els.hasKey.textContent = d.hasKey ? '✓ 已配置 API Key（服务端存储，不回显明文）' : '';
        els.hasKey.classList.toggle('hidden', !d.hasKey);
      }
    } catch { /* 加载失败静默，表单保持空 */ }
  }
  async function savePersonalLLM() {
    const els = personalLlmEls();
    if (!els.prov) return true;
    try {
      const body = { llm: { provider: els.prov.value, apiKey: els.key ? els.key.value : '', baseUrl: els.base ? els.base.value : '', model: els.model ? els.model.value : '' } };
      const r = await fetch('/api/settings/llm', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (d.error) { if (aiSettingsStatus) { aiSettingsStatus.textContent = '✗ ' + d.error; aiSettingsStatus.className = 'ai-status err'; aiSettingsStatus.classList.remove('hidden'); } return false; }
      return true;
    } catch (e) {
      if (aiSettingsStatus) { aiSettingsStatus.textContent = '✗ 保存我的模型失败：' + (e && e.message); aiSettingsStatus.className = 'ai-status err'; aiSettingsStatus.classList.remove('hidden'); }
      return false;
    }
  }
  // 运行位置分段控件已随本机桥方案移除（BYOK 仅服务端模型）

  const clearPersonalLlmBtn = document.getElementById('ai-llm-clear');
  if (clearPersonalLlmBtn) {
    clearPersonalLlmBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/settings/llm', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ llm: { reset: true } }) });
        loadPersonalLLM();
        if (aiSettingsStatus) { aiSettingsStatus.textContent = '✔ 已清除个人模型配置（回公司默认）'; aiSettingsStatus.className = 'ai-status'; aiSettingsStatus.classList.remove('hidden'); }
      } catch { /* ignore */ }
    });
  }

  // ── 自助修改密码（账号信息区「修改密码」；改后旧会话全失效需重新登录）──
  const changePwdBtn = document.getElementById('about-change-password');
  const cpwdOverlay = document.getElementById('change-pwd-overlay');
  if (changePwdBtn && cpwdOverlay) {
    const cpwdOld = document.getElementById('cpwd-old');
    const cpwdNew = document.getElementById('cpwd-new');
    const cpwdConfirm = document.getElementById('cpwd-confirm');
    const cpwdForm = document.getElementById('change-pwd-form');
    const cpwdCancel = document.getElementById('cpwd-cancel');
    const cpwdStatus = document.getElementById('cpwd-status');
    changePwdBtn.addEventListener('click', () => {
      if (cpwdOld) cpwdOld.value = '';
      if (cpwdNew) cpwdNew.value = '';
      if (cpwdConfirm) cpwdConfirm.value = '';
      if (cpwdStatus) { cpwdStatus.classList.add('hidden'); cpwdStatus.textContent = ''; }
      cpwdOverlay.classList.remove('hidden');
    });
    cpwdOverlay.addEventListener('click', (e) => { if (e.target === cpwdOverlay) cpwdOverlay.classList.add('hidden'); });
    if (cpwdCancel) cpwdCancel.addEventListener('click', () => cpwdOverlay.classList.add('hidden'));
    if (cpwdForm) {
      cpwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const oldPwd = cpwdOld ? cpwdOld.value : '';
        const newPwd = cpwdNew ? cpwdNew.value : '';
        const confirm = cpwdConfirm ? cpwdConfirm.value : '';
        const show = (msg, isErr) => {
          if (!cpwdStatus) return;
          cpwdStatus.textContent = msg;
          cpwdStatus.className = 'ai-status' + (isErr ? ' err' : '');
          cpwdStatus.classList.remove('hidden');
        };
        if (!oldPwd || !newPwd) { show('请填写当前密码与新密码', true); return; }
        if (newPwd.length < 8) { show('新密码至少 8 位', true); return; }
        if (newPwd !== confirm) { show('两次输入的新密码不一致', true); return; }
        try {
          const r = await fetch('/api/auth/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ oldPassword: oldPwd, password: newPwd }),
          });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.ok) {
            show('✔ 密码已修改，正在跳转登录…');
            setTimeout(() => { location.href = '/login.html'; }, 1200);
          } else {
            show(d.error || '修改失败', true);
          }
        } catch (err) {
          show('修改失败：' + (err && err.message), true);
        }
      });
    }
  }

  if (aiSettingsForm && aiSettingsCancel) {
    aiSettingsCancel.addEventListener('click', () => {
      aiSettingsOverlay.classList.add('hidden');
    });

    aiSettingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const planModelEl = document.getElementById('ai-model-plan');
      const planModel = planModelEl ? planModelEl.value.trim() : '';
      Q.ChatAPI?.setPlanModel?.(planModel);

      // L3 (v0.7.5): 若当前模型支持推理强度，持久化用户选择
      const rcLabel = document.getElementById('ai-reasoning-label');
      const rcEl = document.getElementById('ai-reasoning-effort');
      if (rcLabel && rcEl && !rcLabel.classList.contains('hidden')) {
        Q.ReasoningConfig?.setReasoningEffort?.(rcEl.value);
      }

      // BYOK：保存个人模型配置（失败则中止关闭，错误已显示在状态条）
      const okLlm = await savePersonalLLM();
      if (!okLlm) return;

      if (aiSettingsStatus) {
        aiSettingsStatus.textContent = '\u2714 \u5df2\u4fdd\u5b58';
        aiSettingsStatus.className = 'ai-status';
        aiSettingsStatus.classList.remove('hidden');
      }
      setTimeout(() => aiSettingsOverlay.classList.add('hidden'), 1500);
    });

    // C 净化版：表单不再含 provider/model 输入，推理强度开关常显（由后端按模型判支持）
    const _syncReasoningVisibility = () => {
      const rcLabel = document.getElementById('ai-reasoning-label');
      const rcEl = document.getElementById('ai-reasoning-effort');
      if (!rcLabel || !rcEl) return;
      rcLabel.classList.remove('hidden');
      rcEl.value = Q.ReasoningConfig?.getReasoningEffort?.() || 'standard';
    };
    _syncReasoningVisibility();
  }

  // C 净化版：旧版浏览器 localStorage API Key 迁移清理（v0.8.0 起 key 全走后端）
  (async function migrateLegacyBrowserKey() {
    try {
      const { safeStorage } = await import('./lib/storage.js');
      const legacyKey = safeStorage.get('qcli-ai-key', '');
      if (legacyKey) {
        safeStorage.remove('qcli-ai-key');
        if (typeof Q.showToast === 'function') {
          Q.showToast('旧版浏览器 API Key 已停用：请到「模型服务」页配置（后端全链路生效）', 'info');
        }
      }
    } catch { /* ignore */ }
  })();

  // ── Wire up Personalization modal（个性化入口）──
  (function wirePersonalization() {
    const btn = document.getElementById('personalization-btn');
    const overlay = document.getElementById('personalization-overlay');
    const cancel = document.getElementById('personalization-cancel');
    const save = document.getElementById('personalization-save');
    const status = document.getElementById('personalization-status');
    const personaEl = document.getElementById('pers-persona');
    const roleEl = document.getElementById('pers-role');
    const customEl = document.getElementById('pers-custom');
    const memoryEl = document.getElementById('pers-memory');
    const permModeEl = document.getElementById('pers-perm-mode');
    const permReviewEl = document.getElementById('pers-perm-review');
    const permFullEl = document.getElementById('pers-perm-fullauto');
    const langEl = document.getElementById('pers-language');
    const exportBtn = document.getElementById('pers-export');
    const importBtn = document.getElementById('pers-import');
    const resetBtn = document.getElementById('pers-reset');
    if (!btn || !overlay) return;
    const P = () => Q.Personalization;

    // D3（方案 §4.1）：最近收藏的专家 id（≤20，most-recent-first）。
    // 与 /experts.html 共用 localStorage key `hesi-expert-favs`。
    function getExpertFavs() {
      try {
        const raw = safeStorage.get('hesi-expert-favs', '[]');
        const arr = JSON.parse(raw || '[]');
        return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(0, 20) : [];
      } catch {
        return [];
      }
    }

    // 页面加载即用 localStorage 当前档位初始化侧栏快捷按钮（不打开设置面板也同步）
    try {
      const initMode = (P()?.getPermissions?.() || {}).mode || 'default';
      permPanel.renderQuickButton(initMode);
    } catch { /* Personalization 未就绪时静默，下次打开面板会校正 */ }

    function showStatus(msg) {
      if (!status) return;
      status.textContent = msg;
      status.className = 'ai-status';
      status.classList.remove('hidden');
      setTimeout(() => status.classList.add('hidden'), 1800);
    }

    // 权限三档面板（档位 + 禁区清单 + 盾牌状态条），逻辑见 permission-panel.js
    const permPanel = createPermissionPanel({ onStatus: showStatus, onOpenSettings: openPanel });

    async function openPanel() {
      if (personaEl) personaEl.value = P()?.getPersona?.() || 'balanced';
      if (roleEl) {
        // D3（方案 §4.1）：角色下拉收敛为「内置 + 最近收藏(≤20) + 广场入口」，
        // 不再全量拉取 300-500 条 wb 专家（完整浏览交给 /experts.html）。
        const def = roleEl.querySelector('option[value="default"]');
        roleEl.innerHTML = '';
        if (def) roleEl.appendChild(def);
        try {
          const experts = await P().loadExperts();
          const favs = getExpertFavs();
          const favSet = new Set(favs);
          const seen = new Set();
          const shown = [];
          const pushOption = (e) => {
            if (!e || !e.id || seen.has(e.id)) return;
            seen.add(e.id);
            const o = document.createElement('option');
            o.value = e.id;
            o.textContent = `${e.icon || ''} ${e.name || e.id}`.trim();
            roleEl.appendChild(o);
            shown.push(e.id);
          };
          // 1) 内置专家（全部）
          (experts || []).filter((e) => e && e.id && e.source === 'builtin').forEach(pushOption);
          // 2) 最近收藏（≤20，去重内置，按收藏时间倒序）
          (experts || []).forEach((e) => {
            if (!e || !e.id || e.source === 'builtin' || !favSet.has(e.id)) return;
            if (shown.length >= 20) return;
            pushOption(e);
          });
          // 3) 当前角色（可能不在内置/收藏中，保证下拉不回退为空白）
          const curRole = P().getRole();
          if (curRole && curRole !== 'default' && !seen.has(curRole)) {
            const cur = (experts || []).find((e) => e && e.id === curRole);
            pushOption(cur || { id: curRole, name: curRole, icon: '🧑‍💼' });
          }
          // 4) 专家广场入口
          const plaza = document.createElement('option');
          plaza.value = '__plaza__';
          plaza.textContent = '🏪 专家广场…';
          roleEl.appendChild(plaza);
          roleEl.value = P().getRole();
          // 用 onchange 赋值（每次 openPanel 覆盖），避免重复 addEventListener 造成多次弹窗
          roleEl.onchange = () => {
            if (roleEl.value === '__plaza__') {
              window.open('/experts.html', '_blank');
              roleEl.value = P().getRole(); // 恢复为当前角色，避免误存 '__plaza__'
            }
          };
        } catch { /* ignore */ }
        roleEl.value = P().getRole();
      }
      if (customEl) customEl.value = P()?.getCustomInstructions?.() || '';
      if (memoryEl) memoryEl.checked = P()?.getMemoryEnabled?.() !== false;
      const perms = P()?.getPermissions?.() || { mode: 'default', autoReview: true, fullAuto: false };
      if (permReviewEl) permReviewEl.checked = perms.autoReview !== false;
      if (permFullEl) permFullEl.checked = perms.fullAuto === true;
      permPanel.fill(perms);
      if (langEl) langEl.value = P()?.getLanguage?.() || 'auto';

      // 账号信息（关于）区：与后端 /api/auth/me 同源，展示身份 / 账号ID / 版本 / 模式
      const aboutIdentity = document.getElementById('about-identity');
      const aboutUid = document.getElementById('about-userid');
      const aboutVer = document.getElementById('about-version');
      const aboutMode = document.getElementById('about-mode');
      try {
        const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json());
        const u = me && me.user;
        // 暴露当前角色给前端模块（如侧边栏 CLI 白名单开关按 admin/leader 显隐）
        if (u && u.role) { window.QCLI = window.QCLI || {}; window.QCLI.role = u.role; }
        if (aboutIdentity && u) {
          const roleLabel = (window.ROLE_LABEL || {})[u.role] || u.role || '—';
          aboutIdentity.textContent = `${u.username || u.id || '—'}（${roleLabel}）`;
        }
        if (aboutUid && u) aboutUid.textContent = u.id || '—';
        if (aboutVer) aboutVer.textContent = me.version || '—';
        if (aboutMode) aboutMode.textContent = me.mode || '—';
      } catch { /* 拉取失败保持占位符 */ }
      overlay.classList.remove('hidden');
    }

    btn.addEventListener('click', openPanel);
    // 账号信息：复制账号 ID（便于人工核对 / 配置）
    const copyIdBtn = document.getElementById('about-copy-id');
    if (copyIdBtn) {
      copyIdBtn.addEventListener('click', () => {
        const uidEl = document.getElementById('about-userid');
        const val = (uidEl && uidEl.textContent && uidEl.textContent.trim() !== '—' && uidEl.textContent.trim()) || '';
        if (!val) { showStatus('账号 ID 尚未加载'); return; }
        (navigator.clipboard ? navigator.clipboard.writeText(val) : Promise.reject(new Error('no-clipboard')))
          .then(() => showStatus('✔ 账号 ID 已复制'))
          .catch(() => {
            // 降级：老式 execCommand
            const ta = document.createElement('textarea');
            ta.value = val;
            ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); showStatus('✔ 账号 ID 已复制'); }
            catch { showStatus('复制失败，请手动选择'); }
            document.body.removeChild(ta);
          });
      });
    }
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); });
    if (cancel) cancel.addEventListener('click', () => overlay.classList.add('hidden'));
    if (save) save.addEventListener('click', () => {
      P()?.setPersona?.(personaEl ? personaEl.value : 'balanced');
      P()?.setRole?.(roleEl ? roleEl.value : 'default');
      P()?.setCustomInstructions?.(customEl ? customEl.value : '');
      P()?.setMemoryEnabled?.(memoryEl ? memoryEl.checked : true);
      const permTier = permPanel.collect() || { mode: permModeEl ? permModeEl.value : 'default' };
      P()?.setPermissions?.({
        mode: permTier.mode,
        denyList: permTier.denyList,
        autoReview: permReviewEl ? permReviewEl.checked : true,
        fullAuto: permFullEl ? permFullEl.checked : false,
      });
      P()?.setLanguage?.(langEl ? langEl.value : 'auto');
      showStatus('✔ 个性化已保存');
      setTimeout(() => overlay.classList.add('hidden'), 1200);
    });
    if (exportBtn) exportBtn.addEventListener('click', () => {
      const cfg = P()?.exportConfig?.() || {};
      const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'hesi-personalization.json';
      a.click();
      URL.revokeObjectURL(a.href);
      showStatus('✔ 已导出配置');
    });
    if (importBtn) importBtn.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'application/json';
      inp.onchange = () => {
        const f = inp.files && inp.files[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => {
          try { P()?.importConfig?.(JSON.parse(r.result)); showStatus('✔ 已导入，点保存生效'); }
          catch { showStatus('⚠ 配置解析失败'); }
        };
        r.readAsText(f);
      };
      inp.click();
    });
    if (resetBtn) resetBtn.addEventListener('click', () => {
      P()?.reset?.();
      showStatus('✔ 已重置为默认');
      openPanel();
    });
  })();

  // ── Load workflows & agents ──
  Q.Workflows?.loadWorkflows?.();
  Q.Agents?.loadAgents?.();

  // ── Request notification permission ──
  Q.requestNotificationPermission?.();

  // ── Render pinned output ──
  Q.renderPinnedList?.();

  // ── Wire terminal context menu ──
  const ctxMenu = document.getElementById('terminal-context-menu');
  if (ctxMenu) {
    document.addEventListener('click', (e) => {
      if (!ctxMenu.contains(e.target) && Q.hideContextMenu) Q.hideContextMenu();
    });
    document.getElementById('ctx-copy')?.addEventListener('click', () => { Q.copySelection?.(); });
    document.getElementById('ctx-pin')?.addEventListener('click', () => { Q.pinSelectedOutput?.(); });
    document.getElementById('ctx-search-sel')?.addEventListener('click', () => { Q.searchSelection?.(); });
    document.getElementById('ctx-paste')?.addEventListener('click', () => { Q.pasteClipboard?.(); });
    document.getElementById('ctx-clear')?.addEventListener('click', () => {
      Q.hideContextMenu?.();
      if (Q.Tabs?.term) Q.Tabs.term.reset();
    });
    document.getElementById('ctx-search')?.addEventListener('click', () => {
      Q.hideContextMenu?.();
      Q.showSearchBar?.();
    });
  }

  // ── Wire pinned buttons ──
  document.getElementById('pinned-clear-btn')?.addEventListener('click', async () => {
    const store = Q.PinStore;
    if (store) {
      await store.clear();
      await Q.renderPinnedList?.();
      Q.showToast?.('\u5df2\u6e05\u9664\u6240\u6709\u56fa\u5b9a\u8f93\u51fa', 'info');
    }
  });
  // Pin report wiring is handled by pin-report.js (lazy bundle) to avoid duplicate bindings.

  // ── Wire history panel ──
  const historySearch = document.getElementById('history-search-input');
  if (historySearch) {
    historySearch.addEventListener('input', () => {
      Q.renderHistoryList?.(historySearch.value);
    });
  }
  document.getElementById('history-close-btn')?.addEventListener('click', () => { Q.closeHistoryPanel?.(); });
  document.getElementById('history-clear-btn')?.addEventListener('click', async () => {
    const store = Q.HistoryStore;
    if (store) {
      if (confirm('Clear all command history?')) {
        await store.clear();
        await Q.renderHistoryList?.('');
      }
    }
  });
  document.getElementById('history-panel')?.addEventListener('click', (e) => {
    const hp = document.getElementById('history-panel');
    const bg = document.getElementById('history-panel-bg');
    if (e.target === hp || e.target === bg) Q.closeHistoryPanel?.();
  });

  // ── Wire snippet panel ──
  document.getElementById('snippet-close-btn')?.addEventListener('click', () => { Q.closeSnippetPanel?.(); });
  document.getElementById('snippet-add-btn')?.addEventListener('click', () => {
    document.getElementById('add-snippet-modal')?.classList.remove('hidden');
    document.getElementById('snippet-name')?.focus();
  });
  document.getElementById('snippet-overlay')?.addEventListener('click', (e) => {
    const so = document.getElementById('snippet-overlay');
    const bg = document.getElementById('snippet-overlay-bg');
    if (e.target === so || e.target === bg) Q.closeSnippetPanel?.();
  });

  const snippetForm = document.getElementById('add-snippet-form');
  if (snippetForm) {
    snippetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('snippet-name')?.value?.trim();
      const command = document.getElementById('snippet-command')?.value?.trim();
      const desc = document.getElementById('snippet-desc')?.value?.trim();
      if (!name || !command) {
        const errEl = document.getElementById('add-snippet-error');
        if (errEl) { errEl.textContent = 'Name and command cannot be empty'; errEl.classList.remove('hidden'); }
        return;
      }
      const store = Q.SnippetStore;
      if (store) {
        await store.add(name, command, desc);
        document.getElementById('add-snippet-modal')?.classList.add('hidden');
        document.getElementById('add-snippet-error')?.classList.add('hidden');
        snippetForm.reset();
        Q.showToast?.(`Snippet "${name}" added`, 'success');
        await Q.renderSnippetList?.();
      }
    });
    document.getElementById('add-snippet-cancel')?.addEventListener('click', () => {
      document.getElementById('add-snippet-modal')?.classList.add('hidden');
      document.getElementById('add-snippet-error')?.classList.add('hidden');
    });
  }

  // ── Wire workspace panel ──
  document.getElementById('workspace-close-btn')?.addEventListener('click', () => { Q.closeWorkspacePanel?.(); });
  document.getElementById('workspace-save-btn')?.addEventListener('click', async () => {
    const tabs = Q.Tabs;
    if (!tabs || tabs.tabs.length === 0) {
      Q.showToast?.('No tabs available to save. Start a CLI first.', 'info');
      return;
    }
    const name = prompt('Workspace name:');
    if (!name || !name.trim()) return;
    const store = Q.WorkspaceStore;
    if (store) {
      await store.save(name.trim(), tabs.tabs);
      Q.showToast?.(`Workspace "${name.trim()}" saved`, 'success');
      await Q.renderWorkspaceList?.();
    }
  });
  document.getElementById('workspace-overlay')?.addEventListener('click', (e) => {
    const wo = document.getElementById('workspace-overlay');
    const bg = document.getElementById('workspace-overlay-bg');
    if (e.target === wo || e.target === bg) Q.closeWorkspacePanel?.();
  });

  // ── Apply theme (direct import to avoid microtask timing issue) ──
  applyTheme(getPreferredTheme());
  // ── Apply visual style (glass etc.) ──
  applyStyle(getStyle());
  // Phase2 per-user：本地先渲染，再从服务端拉取账号主题覆盖（服务端优先、本地兜底）
  loadThemeFromServer();
  if (dom.themeToggle) {
    dom.themeToggle.addEventListener('click', () => { Q.toggleTheme?.(); });
  }

  // ── Restore & wire language ──
  const savedLang = safeStorage.get('qcli-lang');
  if (savedLang === 'en' || savedLang === 'zh' || savedLang === 'ja') {
    _locale.current = savedLang;
  }

  const langBtn = document.getElementById('lang-toggle-btn');
  if (langBtn) {
    const langLabel = (lang) => lang === 'zh' ? '\u4e2d' : (lang === 'ja' ? '\u65e5' : 'EN');
    langBtn.textContent = langLabel(_locale.current);
    langBtn.title = __('lang.switch');
    langBtn.addEventListener('click', () => {
      const order = ['zh', 'en', 'ja'];
      const idx = order.indexOf(_locale.current);
      const newLang = order[(idx + 1) % order.length];
      setLanguage(newLang);
    });
  }

  // ── Welcome carousel ──
  Q.initWelcomeCarousel?.();

  // ── Apply saved language ──
  applyLanguage();

  // ── Boot sequence: progress → connect → load CLIs → check sessions ──
  Q.showProgressBar?.();
  restoreFontSize();
  Q.wsConnect();
  loadCLIs();
  Q.checkSavedSessions?.();
}

// ──────────────────────────────────────────────
// Q namespace exports
// ──────────────────────────────────────────────
Q.onDefaultCLIChanged = function(val) {
  console.log('[DefaultCLI] Changed to:', val || '(none)');
};

Q.launchDefaultCLI = function launchDefaultCLI() {
  if (state.launched || state.launching) return;
  const defaultCliId = safeStorage.get('qcli-default-cli');
  if (!defaultCliId) return;
  const cliObj = state.clis?.find(c => c.id === defaultCliId);
  if (!cliObj) return;
  console.log('[DefaultCLI] Auto-launching', defaultCliId);
  Q.Sidebar?.launchCLI?.(defaultCliId);
};

export { init };
