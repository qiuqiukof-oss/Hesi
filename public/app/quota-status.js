/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// LLM Quota / Status — 状态栏常驻显示 + 悬停气泡
//
// Polls /api/quota-state every 5s and renders:
//   - 常态：🟢 <provider友好名> · <model>
//   - 限流：⏳ <name> 限流 0:42（倒计时）
//   - 悬停气泡：模型 / 上下文长度 / 限流状态 / 剩余配额
// ============================================================
'use strict';

import { state } from '../state.js';

const POLL_INTERVAL_MS = 5000;

let _interval = null;
let _lastPayload = null;
let _popover = null;

function formatCountdown(sec) {
  if (sec <= 0) return '即将恢复';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function getProviderName(states, providerId) {
  const arr = Array.isArray(states) ? states : [];
  const s = arr.find((x) => x && x.providerId === providerId);
  return s ? (s.name || s.providerId) : (providerId || '');
}

function ensurePopover() {
  if (_popover) return _popover;
  _popover = document.createElement('div');
  _popover.className = 'llm-quota-popover hidden';
  _popover.setAttribute('role', 'tooltip');
  document.body.appendChild(_popover);
  return _popover;
}

function renderPopover(pop, payload) {
  pop.innerHTML = '';
  const add = (label, value) => {
    const row = document.createElement('div');
    row.className = 'llm-quota-row';
    const l = document.createElement('span');
    l.className = 'k';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'v';
    v.textContent = value;
    row.appendChild(l);
    row.appendChild(v);
    pop.appendChild(row);
  };

  const active = payload.active || {};
  const ctx = payload.context || {};
  const states = Array.isArray(payload.states) ? payload.states : [];
  const name = getProviderName(states, active.providerId);

  add('模型', `${name || '—'} / ${active.model || '—'}`);
  add('上下文', `${ctx.msgCount || 0} 条消息 · 约 ${(ctx.tokenCount || 0).toLocaleString()} tokens`);
  const throttled = states.filter((s) => s && s.throttled);
  add('限流状态', throttled.length
    ? throttled.map((s) => `${s.name} 限流 ${formatCountdown(s.resetInSec || 0)}`).join('；')
    : '健康');
  add('剩余配额', '—（服务商未返回，本地 LLM 不适用）');
}

function showPopover(statusEl, payload) {
  const pop = ensurePopover();
  renderPopover(pop, payload);
  pop.classList.remove('hidden');
  const rect = statusEl.getBoundingClientRect();
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  let left = rect.right - pw;
  if (left < 8) left = 8;
  let top = rect.top - ph - 8;
  if (top < 8) top = rect.bottom + 8;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hidePopover() {
  if (_popover) _popover.classList.add('hidden');
}

function render(statusEl, payload) {
  if (!payload || !payload.enabled) {
    statusEl.className = 'llm-quota-status disabled';
    statusEl.textContent = '⚪ 限流探测关闭';
    statusEl.title = '限流探测已关闭（HESI_QUOTA_DETECT=off）';
    return;
  }

  const states = Array.isArray(payload.states) ? payload.states : [];
  const throttled = states.filter((s) => s && s.throttled);
  const active = payload.active || {};
  const activeProviderId = active.providerId || state.activeProviderId || '';
  const activeState = states.find((s) => s.providerId === activeProviderId);
  const activeName = getProviderName(states, activeProviderId);
  const activeModel = active.model || (activeState && activeState.model) || '';

  if (throttled.length === 0) {
    const label = (activeName && activeModel)
      ? `${activeName} · ${activeModel}`
      : (activeName || activeProviderId || activeModel || '未选择模型');
    statusEl.className = 'llm-quota-status healthy';
    statusEl.textContent = `🟢 ${label}`;
    statusEl.title = `当前模型可用：${label}（悬停查看详情）`;
    return;
  }

  // 优先显示当前 provider；否则显示第一个限流
  const show = (activeState && activeState.throttled) ? activeState : throttled[0];
  const name = show.name || show.providerId;
  const countdown = formatCountdown(show.resetInSec || 0);
  statusEl.className = 'llm-quota-status throttled';
  statusEl.textContent = `⏳ ${name} 限流 ${countdown}`;
  statusEl.title = `${name}：${show.reason || '限流中'}，预计 ${countdown} 后恢复`;
}

async function fetchOnce() {
  const statusEl = document.getElementById('llm-quota-status');
  if (!statusEl) return;
  try {
    const res = await fetch('/api/quota-state', { cache: 'no-store' });
    if (!res.ok) {
      statusEl.className = 'llm-quota-status error';
      statusEl.textContent = '限流状态获取失败';
      return;
    }
    const payload = await res.json();
    _lastPayload = payload;
    render(statusEl, payload);
    // 若气泡正开着，刷新其内容
    if (_popover && !_popover.classList.contains('hidden')) showPopover(statusEl, payload);
  } catch {
    // 静默失败，避免顶部栏报错打扰
    const statusEl2 = document.getElementById('llm-quota-status');
    if (statusEl2) {
      statusEl2.className = 'llm-quota-status error';
      statusEl2.textContent = '限流状态离线';
    }
  }
}

export function initQuotaStatus() {
  const statusEl = document.getElementById('llm-quota-status');
  if (!statusEl) return;
  if (_interval) clearInterval(_interval);
  statusEl.addEventListener('mouseenter', () => { if (_lastPayload) showPopover(statusEl, _lastPayload); });
  statusEl.addEventListener('mouseleave', hidePopover);
  fetchOnce();
  _interval = setInterval(fetchOnce, POLL_INTERVAL_MS);
}

export function destroyQuotaStatus() {
  if (_interval) {
    clearInterval(_interval);
    _interval = null;
  }
  hidePopover();
}
