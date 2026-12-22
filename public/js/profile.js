/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 人设持久化设置前端：设定默认人设档，全域注入每轮对话。
// 自包含经典脚本（不进 bundle），仅依赖 /api/memory/preferences/profile。
(function () {
  'use strict';

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) { return r.json(); });
  }

  function load() {
    api('GET', '/api/memory/preferences/profile').then(function (r) {
      const p = r.profile || {};
      setVal('persona', p.persona || 'balanced');
      setVal('role', p.role || '');
      setVal('customInstructions', p.customInstructions || '');
      updateCounter();
    }).catch(function () { /* 默认档可能为空，忽略 */ });
  }

  function setVal(id, v) {
    const e = document.getElementById(id);
    if (e) e.value = v;
  }

  function updateCounter() {
    const ta = document.getElementById('customInstructions');
    document.getElementById('ci-count').textContent = (ta.value || '').length;
  }

  function save() {
    const btn = document.getElementById('save-btn');
    const status = document.getElementById('save-status');
    const payload = {
      persona: document.getElementById('persona').value,
      role: document.getElementById('role').value.trim(),
      customInstructions: document.getElementById('customInstructions').value,
      language: document.getElementById('language').value,
    };
    btn.disabled = true;
    status.textContent = '保存中…';
    api('POST', '/api/memory/preferences/profile', payload).then(function (r) {
      btn.disabled = false;
      if (r.profile) { status.textContent = '已保存 ✓'; }
      else { status.textContent = '失败：' + (r.error || '未知错误'); }
    }).catch(function (e) {
      btn.disabled = false;
      status.textContent = '失败：' + e.message;
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('customInstructions').addEventListener('input', updateCounter);
    document.getElementById('save-btn').onclick = save;
    load();
  });
})();
