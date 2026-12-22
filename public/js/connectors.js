/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 连接器开箱即用前端：列出可用连接器，一键导入免授权连接器。
// 自包含经典脚本（不进 bundle），仅依赖 REST API。
(function () {
  'use strict';

  function el(tag, props, children) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        if (k === 'class') n.className = props[k];
        else if (k === 'text') n.textContent = props[k];
        else if (k.slice(0, 2) === 'on' && typeof props[k] === 'function') n.addEventListener(k.slice(2), props[k]);
        else n.setAttribute(k, props[k]);
      }
    }
    if (children) {
      if (!Array.isArray(children)) children = [children];
      children.forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    }
    return n;
  }

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) { return r.json(); });
  }

  function loadAvailable() {
    api('GET', '/api/mcp-connectors/available').then(function (r) {
      const list = document.getElementById('conn-list');
      list.innerHTML = '';
      const items = r.available || [];
      if (!items.length) {
        list.appendChild(el('div', { class: 'adm-empty', text: '未发现可用连接器目录。' }));
        return;
      }
      items.forEach(function (c) {
        const row = el('div', { class: 'conn-row' }, [
          el('div', { class: 'conn-name', text: c.name || c.id }),
          el('div', { class: 'conn-meta', text: (c.type || '') + ' · ' + (c.source === 'vendored' ? '内置' : '缓存') }),
        ]);
        list.appendChild(row);
      });
    }).catch(function (e) { alert('加载连接器失败：' + e.message); });
  }

  function onboard() {
    const btn = document.getElementById('onboard-btn');
    const status = document.getElementById('onboard-status');
    btn.disabled = true;
    status.textContent = '导入中…';
    api('POST', '/api/mcp-connectors/onboard', { enabled: true }).then(function (r) {
      btn.disabled = false;
      if (r.ok) {
        const n = (r.imported || []).length;
        status.textContent = '已启用 ' + n + ' 个免授权连接器 ✓';
        loadAvailable();
      } else {
        status.textContent = '失败：' + (r.error || '未知错误');
      }
    }).catch(function (e) {
      btn.disabled = false;
      status.textContent = '失败：' + e.message;
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('onboard-btn').onclick = onboard;
    loadAvailable();
  });
})();
