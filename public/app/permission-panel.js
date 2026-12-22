/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 单一规范源：HTML 转义统一走 public/escape.js，勿在此私有实现。
import { escapeHtml } from '../escape.js';

// ============================================================
// 权限三档面板（Personalization ▸ 权限档位）
//
// 为什么单独成模块：boot.js 的 wirePersonalization 已经很长，档位面板自带
// 网络预览 / 禁区编辑 / 导入导出三块逻辑，塞进去必然臃肿（维护者硬指标）。
// 这里只负责 DOM ↔ 数据 的双向绑定，档位语义一律由后端
// lib/permission-tier.js 裁决，前端不复制一份规则（避免第二事实源）。
//
// 显性设计：用户改一下档位/禁区，立刻能看到
//   ① 盾牌（🟡保守 / 🟢自定义禁区 / 🔴全开）
//   ② 这一档具体放开了什么（作用域 / 审批 / 内网 / 工具频率 / 上下文额度）
//   ③ 服务端 env 是否锁档、是否追加了删不掉的禁区
// ============================================================
'use strict';

const TIER_META = {
  default: { title: '默认', hint: '限工作区内，危险操作先问' },
  deny: { title: '禁用区域', hint: '默认放行，只拦你划定的禁区' },
  open: { title: '开放所有能力', hint: '不设限（硬核心仍在）' },
};

// 侧栏快捷按钮的档位外观：图标 + 短标签 + 渐变 class（复用工作区按钮基类 .ws-dir-sidebar-btn）
const TIER_QUICK = {
  default: { icon: '🟡', label: '默认', cls: 'tier-default', title: '默认 —— 限工作区内，危险操作先问' },
  deny: { icon: '🟢', label: '禁用区域', cls: 'tier-deny', title: '禁用区域 —— 默认放行，只拦你划定的禁区' },
  open: { icon: '🔴', label: '开放', cls: 'tier-open', title: '开放所有能力 —— 不设限（硬核心仍在）' },
};

// 侧栏快捷按钮样式 + 弹出菜单（自包含注入，不污染 workspace-dir.js）
(function injectQuickStyle() {
  if (document.getElementById('perm-quick-style')) return;
  const s = document.createElement('style');
  s.id = 'perm-quick-style';
  s.textContent = `
    .ws-dir-sidebar-btn.tier-default{background:linear-gradient(110deg,#f59e0b,#fbbf24,#f59e0b,#fbbf24,#f59e0b)}
    .ws-dir-sidebar-btn.tier-deny{background:linear-gradient(110deg,#059669,#10b981,#22c55e,#10b981,#059669)}
    .ws-dir-sidebar-btn.tier-open{background:linear-gradient(110deg,#ef4444,#f43f5e,#ef4444,#f43f5e,#ef4444)}
    .perm-quick-pop{position:fixed;z-index:100001;min-width:200px;padding:6px;background:var(--bg-surface,#fff);
      border:1px solid var(--border-default,#ddd);border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.25);
      display:flex;flex-direction:column;gap:4px;font-size:13px}
    .perm-quick-pop.hidden{display:none}
    .perm-quick-pop button{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:none;border-radius:7px;
      background:transparent;color:var(--text-primary,#222);font-size:13px;font-weight:600;cursor:pointer;text-align:left}
    .perm-quick-pop button:hover{background:var(--bg-elevated,#f3f4f6)}
    .perm-quick-pop button[data-act]{border-top:1px solid var(--border-default,#eee);margin-top:2px;padding-top:10px;
      color:var(--text-tertiary,#666);font-weight:500}
    @media (prefers-reduced-motion: reduce){.ws-dir-sidebar-btn.tier-default,
      .ws-dir-sidebar-btn.tier-deny,.ws-dir-sidebar-btn.tier-open{animation:none}}
  `;
  document.head.appendChild(s);
})();

/** 千分位 → k，便于阅读大额 token 数 */
function kfmt(n) {
  const v = Number(n) || 0;
  return v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v);
}

const SCOPE_TEXT = {
  workspace: '仅工作区内',
  denylist: '默认放行 · 只拦禁区',
  open: '不限目录',
};

/**
 * 创建权限面板控制器。所有 DOM 缺失时安全降级（返回空操作），
 * 便于其它页面复用 personalization 模态的子集。
 * @param {{onStatus?: (msg:string)=>void, onOpenSettings?: ()=>void}} [opts]
 */
export function createPermissionPanel(opts = {}) {
  const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
  const onOpenSettings = typeof opts.onOpenSettings === 'function' ? opts.onOpenSettings : null;
  const $ = (id) => document.getElementById(id);

  // 侧栏快捷按钮独立于设置面板（即使设置面板未挂载也能切档），故在最外层获取
  const quickBtn = $('perm-tier-quick-btn');

  const modeEl = $('pers-perm-mode');
  const shieldEl = $('pers-perm-shield');
  const shieldIconEl = shieldEl && shieldEl.querySelector('.perm-shield-icon');
  const shieldTitleEl = shieldEl && shieldEl.querySelector('.perm-shield-title');
  const shieldMetaEl = $('pers-perm-shield-meta');
  const factsEl = $('pers-perm-facts');
  const forcedEl = $('pers-perm-forced');
  const countEl = $('pers-deny-count');
  const envEl = $('pers-deny-env');
  const pathsEl = $('pers-deny-paths');
  const hostsEl = $('pers-deny-hosts');
  const cmdsEl = $('pers-deny-commands');
  const exportBtn = $('pers-deny-export');
  const importBtn = $('pers-deny-import');

  // ── 侧栏快捷按钮（与设置面板共享 Personalization.localStorage，双向同步）──
  /** @type {string} */
  let currentQuickMode = 'default';

  function renderQuickButton(tierId) {
    if (!quickBtn) return;
    const m = TIER_QUICK[tierId] || TIER_QUICK.default;
    quickBtn.className = `ws-dir-sidebar-btn ${m.cls}`;
    const ico = quickBtn.querySelector('.wsd-ico');
    const lab = quickBtn.querySelector('.wsd-label');
    if (ico) ico.textContent = m.icon;
    if (lab) lab.textContent = m.label;
    quickBtn.title = `权限档位：${m.title}`;
  }

  let pop = null;
  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'perm-quick-pop';
    pop.className = 'perm-quick-pop hidden';
    // eslint-disable-next-line hesi/no-unsafe-html -- 仅含 TIER_QUICK 档位配置常量与静态 id，无用户输入
    pop.innerHTML = ['default', 'deny', 'open']
      .map((id) => `<button data-mode="${id}">${TIER_QUICK[id].icon} ${TIER_QUICK[id].label}</button>`)
      .join('') + '<button data-act="settings">⚙ 详细设置 / 禁区</button>';
    document.body.appendChild(pop);
    pop.querySelectorAll('button[data-mode]').forEach((b) => {
      b.addEventListener('click', () => { chooseTier(b.getAttribute('data-mode')); hidePop(); });
    });
    const sb = pop.querySelector('button[data-act="settings"]');
    if (sb && onOpenSettings) sb.addEventListener('click', () => { hidePop(); onOpenSettings(); });
    // 点击外部关闭（捕获阶段，避免被内部按钮先吞）
    document.addEventListener('click', (e) => {
      if (pop && !pop.contains(e.target)
        && e.target !== quickBtn && !(quickBtn && quickBtn.contains(e.target))) hidePop();
    }, true);
    return pop;
  }
  function showPop() {
    if (!quickBtn) return;
    const p = ensurePop();
    const r = quickBtn.getBoundingClientRect();
    p.style.top = `${r.bottom + 6}px`;
    p.style.left = `${r.left}px`;
    p.classList.remove('hidden');
  }
  function hidePop() { if (pop) pop.classList.add('hidden'); }

  /**
   * 从快捷按钮切档：直接写 Personalization.localStorage（与设置面板同一事实源），
   * 同步设置面板 select，并刷新盾牌预览。open 档仍需二次确认。
   */
  function chooseTier(mode) {
    if (mode !== 'default' && mode !== 'deny' && mode !== 'open') return;
    if (mode === 'open' && currentQuickMode !== 'open') {
      const ok = window.confirm(
        '切到「🔴 开放所有能力」后：\n'
        + '· 不再限制目录，跨盘操作直接执行\n'
        + '· 常规审批与敏感写审批一并跳过\n'
        + '· 回环/内网地址放行\n\n'
        + '仍然生效的硬核心：云元数据拦截 / 鉴权 / 审计日志 / 内容红线。\n\n'
        + '确认开启？'
      );
      if (!ok) { renderQuickButton(currentQuickMode); return; }
    }
    currentQuickMode = mode;
    renderQuickButton(mode);
    if (modeEl) modeEl.value = mode;
    const P = window.QCLI && window.QCLI.Personalization;
    if (P && typeof P.getPermissions === 'function') {
      const cur = P.getPermissions() || {};
      P.setPermissions({
        mode,
        denyList: cur.denyList || { paths: [], hosts: [], commands: [] },
        autoReview: cur.autoReview !== false,
        fullAuto: cur.fullAuto === true,
      });
    }
    if (modeEl) schedulePreview();
    if (onStatus) onStatus(`权限档位已切换为「${TIER_QUICK[mode].label}」`);
  }

  if (quickBtn) {
    quickBtn.addEventListener('click', (e) => { e.stopPropagation(); showPop(); });
  }

  if (!modeEl) {
    return { fill() {}, collect() { return null; }, refresh() {}, renderQuickButton: (t) => renderQuickButton(t || 'default') };
  }

  /** @type {any} */
  let tiersCache = null;
  let previewSeq = 0;
  let debounceTimer = 0;
  let wired = false;
  let lastMode = 'default'; // 升 open 档被取消时回落到这里

  // ── DOM → 数据 ──────────────────────────────
  const linesOf = (el) => (el && el.value ? String(el.value).split('\n') : [])
    .map((s) => s.trim())
    .filter(Boolean);

  function readDenyList() {
    return { paths: linesOf(pathsEl), hosts: linesOf(hostsEl), commands: linesOf(cmdsEl) };
  }

  function denyTotal(dl) {
    return (dl.paths.length + dl.hosts.length + dl.commands.length);
  }

  // ── 渲染 ────────────────────────────────────
  /**
   * 渲染盾牌状态。capped=true 表示客户端自请求的档位被服务端封顶降级
   * （如 enterprise 下 open 被压回 default），此时必须如实告知用户，
   * 否则会出现「UI 显示开放档、后端实则按更保守档执行」的误导。
   * @param {object} shield
   * @param {boolean} [capped]
   * @param {string} [enforcedMaxTier]
   */
  function renderShield(shield, capped, enforcedMaxTier) {
    const tier = shield && shield.tier ? shield.tier : 'default';
    const meta = TIER_META[tier] || TIER_META.default;
    if (shieldEl) shieldEl.setAttribute('data-tone', (shield && shield.tone) || 'warn');
    if (shieldIconEl) shieldIconEl.textContent = (shield && shield.icon) || '🟡';
    if (shieldTitleEl) shieldTitleEl.textContent = `${(shield && shield.text) || '保守'} · ${meta.title}`;
    if (shieldMetaEl) {
      const n = shield && Number(shield.denyCount) ? Number(shield.denyCount) : 0;
      let text = `${meta.hint}｜禁区 ${n} 条｜硬核心常驻：云元数据 / 鉴权 / 审计 / 内容红线`;
      if (capped) {
        const capMeta = enforcedMaxTier && TIER_META[enforcedMaxTier]
          ? `「${TIER_META[enforcedMaxTier].title}」档`
          : '更保守的档';
        text += `｜⚠ 管理员已封顶：实际按${capMeta}执行`;
      }
      shieldMetaEl.textContent = text;
    }
  }

  function renderFacts(p) {
    if (!factsEl) return;
    if (!p) { factsEl.innerHTML = ''; return; }
    const approvalText = p.approval.skipNormal
      ? (p.approval.enforceSensitiveWrite ? '常规跳过 · 敏感写仍问' : '全部跳过')
      : '常规操作必问';
    const rows = [
      ['作用域', SCOPE_TEXT[p.scope.mode] || p.scope.mode],
      ['审批', approvalText],
      ['内网访问', p.network.blockInternal ? '拦截' : '放行（回环/内网）'],
      ['工具频率', `${p.rateLimit.toolMaxTokens} 次 / ${Math.round((p.rateLimit.toolRefillIntervalMs || 30000) / 1000)}s`],
      ['历史上限', `${kfmt(p.context.maxHistoryTokens)} tokens · 尾部 ${p.context.historyTailKeep} 条`],
      ['工具轮次', `保留 ${p.context.keepRecentRounds} 轮 · 单条 ${kfmt(p.context.maxToolResultChars)} 字`],
    ];
    factsEl.innerHTML = rows
      .map(([k, v]) => `<li>${k}：<b>${escapeHtml(String(v))}</b></li>`)
      .join('');
  }

  function renderEnvAppended(envAppended) {
    if (!envEl) return;
    const all = envAppended
      ? [...(envAppended.paths || []), ...(envAppended.hosts || []), ...(envAppended.commands || [])]
      : [];
    if (!all.length) { envEl.classList.add('hidden'); envEl.textContent = ''; return; }
    envEl.classList.remove('hidden');
    envEl.textContent = `服务端 env 追加的禁区（管理员兜底，你删不掉）：${all.join('、')}`;
  }

  function renderForced(forcedTier) {
    if (!forcedEl) return;
    if (!forcedTier) {
      forcedEl.classList.add('hidden');
      forcedEl.textContent = '';
      modeEl.disabled = false;
      return;
    }
    const meta = TIER_META[forcedTier] || { title: forcedTier };
    forcedEl.classList.remove('hidden');
    forcedEl.textContent = `⚠ 服务端已用 HESI_PERM_TIER 锁定为「${meta.title}」档，此处选择不生效。`;
    modeEl.disabled = true;
  }

  /** 本地即时渲染（不等网络，避免切档时闪白） */
  function renderFromCache(tierId) {
    if (!tiersCache) return;
    const t = (tiersCache.tiers || []).find((x) => x.id === tierId);
    if (!t) return;
    const dl = readDenyList();
    renderShield({ ...t, denyCount: t.id === 'deny' ? denyTotal(dl) : t.denyCount }, false);
    renderFacts(t.policies);
  }

  // ── 网络 ────────────────────────────────────
  async function loadTiers() {
    if (tiersCache) return tiersCache;
    try {
      const resp = await fetch('/api/permissions/tiers');
      if (!resp.ok) return null;
      tiersCache = await resp.json();
      renderForced(tiersCache.forcedTier);
      return tiersCache;
    } catch {
      return null;
    }
  }

  async function preview() {
    const seq = ++previewSeq;
    const body = {
      permissions: { mode: modeEl.value, denyList: readDenyList() },
    };
    try {
      const resp = await fetch('/api/permissions/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) return;
      const data = await resp.json();
      // 竞态保护：慢响应不得覆盖新一次预览
      if (seq !== previewSeq) return;
      renderShield(data.shield, data.tierCapped === true, data.enforcedMaxTier);
      renderFacts(data.policies);
      renderEnvAppended(data.envAppended);
      renderForced(data.forcedByEnv ? data.tier : (tiersCache && tiersCache.forcedTier) || null);
      updateCount();
    } catch { /* 离线时保留本地渲染，不打断用户编辑 */ }
  }

  function schedulePreview() {
    updateCount();
    renderFromCache(modeEl.value);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(preview, 350);
  }

  /**
   * 升到 open 档必须二次确认——这是唯一会关闭「敏感写强制审批」的档位，
   * 用户点错的代价是真实写盘。取消则回落上一次的选择。
   */
  function onModeChange() {
    if (modeEl.value === 'open' && lastMode !== 'open') {
      const ok = window.confirm(
        '切到「🔴 开放所有能力」后：\n'
        + '· 不再限制目录，跨盘操作直接执行\n'
        + '· 常规审批与敏感写审批一并跳过\n'
        + '· 回环/内网地址放行\n\n'
        + '仍然生效的硬核心：云元数据拦截 / 鉴权 / 审计日志 / 内容红线。\n\n'
        + '确认开启？'
      );
      if (!ok) {
        modeEl.value = lastMode || 'default';
        renderQuickButton(modeEl.value);
        return;
      }
    }
    lastMode = modeEl.value;
    schedulePreview();
    renderQuickButton(modeEl.value);
  }

  function updateCount() {
    if (countEl) countEl.textContent = String(denyTotal(readDenyList()));
  }

  // ── 禁区导入导出（跨机迁移，只带禁区不带其它个性化）──
  function exportDeny() {
    const dl = readDenyList();
    const blob = new Blob([JSON.stringify({ denyList: dl }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'hesi-denylist.json';
    a.click();
    URL.revokeObjectURL(a.href);
    onStatus(`✔ 已导出禁区 ${denyTotal(dl)} 条`);
  }

  function importDeny() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/json';
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        try {
          const parsed = JSON.parse(String(r.result));
          const dl = parsed && parsed.denyList ? parsed.denyList : parsed;
          fillDenyList(dl);
          schedulePreview();
          onStatus('✔ 禁区已导入，点保存生效');
        } catch {
          onStatus('⚠ 禁区文件解析失败');
        }
      };
      r.readAsText(f);
    };
    inp.click();
  }

  function fillDenyList(dl) {
    const arr = (v) => (Array.isArray(v) ? v : (typeof v === 'string' ? v.split('\n') : []))
      .map((s) => String(s == null ? '' : s).trim())
      .filter(Boolean);
    const src = dl && typeof dl === 'object' ? dl : {};
    if (pathsEl) pathsEl.value = arr(src.paths).join('\n');
    if (hostsEl) hostsEl.value = arr(src.hosts).join('\n');
    if (cmdsEl) cmdsEl.value = arr(src.commands).join('\n');
  }

  function wireOnce() {
    if (wired) return;
    wired = true;
    modeEl.addEventListener('change', onModeChange);
    [pathsEl, hostsEl, cmdsEl].forEach((el) => {
      if (el) el.addEventListener('input', schedulePreview);
    });
    if (exportBtn) exportBtn.addEventListener('click', exportDeny);
    if (importBtn) importBtn.addEventListener('click', importDeny);
  }

  return {
    /**
     * 打开面板时填充（perms 来自 Personalization.getPermissions()）。
     * @param {{mode?:string, denyList?:any}} perms
     */
    async fill(perms) {
      wireOnce();
      const p = perms || {};
      modeEl.value = p.mode || 'default';
      if (!modeEl.value) modeEl.value = 'default';
      lastMode = modeEl.value;
      currentQuickMode = modeEl.value;
      renderQuickButton(modeEl.value);
      fillDenyList(p.denyList);
      updateCount();
      await loadTiers();
      renderFromCache(modeEl.value);
      preview();
    },
    /** 保存时读取（返回 null 表示面板不存在，调用方保持原值） */
    collect() {
      return { mode: modeEl.value || 'default', denyList: readDenyList() };
    },
    refresh: schedulePreview,
    /** 侧栏快捷按钮立即反映当前档位（如从 localStorage 直接变更后） */
    renderQuickButton: (tierId) => renderQuickButton(tierId || 'default'),
  };
}
