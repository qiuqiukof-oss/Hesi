/**
 * 待审批面板（锁② 老板侧）—— 原生 JS，免 build。
 * 列出 pending / 已处理审批；老板可批准/驳回；批准时后端真实执行。
 * 实时刷新：WebSocket 监听 approval-update + 5s 轮询兜底。
 */
(function () {
  'use strict';

  const $pending = document.getElementById('pending-list');
  const $history = document.getElementById('history-list');
  const $pcount = document.getElementById('pending-count');
  const $banner = document.getElementById('apr-banner');

  const TYPE_LABEL = { connector: '🔌 连接器', profile: '🎭 人设' };

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function cardHtml(a) {
    const type = TYPE_LABEL[a.type] || a.type;
    const actor = a.actor ? `${esc(a.actor.username || a.actor.id || '?')}（${esc(a.actor.role || '?')}）` : '未知';
    const isPending = a.status === 'pending';
    const decision = isPending
      ? ''
      : `<span class="apr-decision ${a.decision === 'approve' ? 'approve' : 'reject'}">${a.decision === 'approve' ? '已批准' : '已驳回'}</span>`;
    const resolved = isPending
      ? ''
      : `<div class="apr-meta">处理人：${esc(a.resolvedBy || '-')} · ${fmtTime(a.resolvedAt)}</div>`;
    const actions = isPending
      ? `<div class="apr-actions">
           <button class="btn btn-mini" data-approve="${esc(a.id)}">批准并执行</button>
           <button class="btn btn-mini danger" data-reject="${esc(a.id)}">驳回</button>
         </div>`
      : '';
    return `<div class="apr-item ${isPending ? '' : 'resolved'}">
      <div class="apr-head">
        <span class="apr-badge">${esc(type)}</span>
        <span class="apr-summary">${esc(a.summary)}</span>
        ${decision}
      </div>
      <div class="apr-meta">发起人：${actor} · ${fmtTime(a.createdAt)}</div>
      ${resolved}
      ${actions}
    </div>`;
  }

  async function load() {
    try {
      const resp = await fetch('/api/approvals', { credentials: 'include' });
      if (!resp.ok) {
        if (resp.status === 401) { $banner.textContent = '请先登录（企业模式下仅老板可访问待审批）。'; return; }
        if (resp.status === 403) { $banner.textContent = '权限不足：仅老板或部门领导可访问待审批。'; return; }
        throw new Error('HTTP ' + resp.status);
      }
      const data = await resp.json();
      const list = Array.isArray(data.approvals) ? data.approvals : [];
      const pending = list.filter((a) => a.status === 'pending');
      const history = list.filter((a) => a.status !== 'pending');
      $pcount.textContent = String(pending.length);
      $pending.innerHTML = pending.length
        ? pending.map(cardHtml).join('')
        : '<div class="adm-empty">暂无待审批项。</div>';
      $history.innerHTML = history.length
        ? history.map(cardHtml).join('')
        : '<div class="adm-empty">暂无已处理记录。</div>';
    } catch (e) {
      $banner.textContent = '加载失败：' + e.message;
    }
  }

  async function act(id, approve) {
    try {
      const resp = await fetch(`/api/approvals/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`, {
        method: 'POST', credentials: 'include',
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        alert('操作失败：' + (data.error || resp.status));
        return;
      }
      load();
    } catch (e) {
      alert('操作失败：' + e.message);
    }
  }

  // 事件委托：批准 / 驳回
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.approve) act(t.dataset.approve, true);
    else if (t.dataset.reject) act(t.dataset.reject, false);
  });

  // 实时刷新：WebSocket（approval-update）→ 5s 轮询兜底
  function connectWS() {
    try {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}`);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg && msg.type === 'approval-update') load();
        } catch { /* ignore */ }
      };
      ws.onclose = () => setTimeout(connectWS, 5000);
      ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
    } catch { /* WS 不可用时仅依赖轮询 */ }
  }

  load();
  connectWS();
  setInterval(load, 5000);
})();
