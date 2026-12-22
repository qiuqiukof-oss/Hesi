/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 协作空间前端（人-AI 同线程讨论 + 存档一处）。
// 与 Mesh 中继（E2E）是两套系统：本页消息服务端落盘、AI 通道明文，
// 故明确标注「非端到端」——涉密请用 Mesh 的端到端私聊。
// 自包含经典脚本（不进 bundle），仅依赖 /api/workspaces REST。
(function () {
  'use strict';

  const state = { workspaces: [], cur: null, messages: [], busy: false };

  function el(tag, props, children) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        if (k === 'class') n.className = props[k];
        else if (k === 'text') n.textContent = props[k];
        else if (k === 'html') n.innerHTML = props[k];
        else if (k.slice(0, 2) === 'on' && typeof props[k] === 'function') n.addEventListener(k.slice(2), props[k]);
        else n.setAttribute(k, props[k]);
      }
    }
    if (children) {
      if (!Array.isArray(children)) children = [children];
      children.forEach(function (c) { if (c) if (typeof c === 'string') n.appendChild(document.createTextNode(c)); else n.appendChild(c); });
    }
    return n;
  }

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) { return r.json(); });
  }

  function loadWorkspaces() {
    api('GET', '/api/workspaces').then(function (r) {
      state.workspaces = r.workspaces || [];
      renderList();
      if (!state.cur && state.workspaces.length) openWorkspace(state.workspaces[0].id);
      else if (!state.workspaces.length) setComposerEnabled(false);
    });
  }

  function renderList() {
    const list = document.getElementById('ws-list');
    list.innerHTML = '';
    if (!state.workspaces.length) {
      list.appendChild(el('div', { class: 'ws-empty-list', text: '暂无空间，点右上角「+ 新建」。' }));
      return;
    }
    state.workspaces.forEach(function (w) {
      list.appendChild(el('div', {
        class: 'ws-item' + (state.cur === w.id ? ' active' : ''),
        onclick: function () { openWorkspace(w.id); },
      }, [
        el('span', { class: 'ws-item-name', text: w.name || '未命名空间' }),
        el('span', { class: 'ws-item-meta', text: (w.members ? w.members.length : 0) + ' 人' }),
      ]));
    });
  }

  function renderHeader() {
    const w = state.workspaces.find(function (x) { return x.id === state.cur; });
    document.getElementById('ws-header').textContent = w ? ('🤝 ' + w.name) : '请选择或新建一个协作空间';
  }

  function openWorkspace(id) {
    state.cur = id;
    renderHeader();
    renderList();
    setComposerEnabled(true);
    api('GET', '/api/workspaces/' + id + '/messages').then(function (r) {
      state.messages = r.messages || [];
      renderStream();
    });
  }

  function setComposerEnabled(on) {
    ['ws-input', 'ws-send', 'ws-ai'].forEach(function (id) {
      const b = document.getElementById(id);
      if (b) b.disabled = !on;
    });
  }

  function newWorkspace() {
    const name = prompt('空间名称：', '新协作空间');
    if (!name) return;
    api('POST', '/api/workspaces', { name: name }).then(function (r) {
      if (r.workspace) {
        state.workspaces.push(r.workspace);
        renderList();
        openWorkspace(r.workspace.id);
      } else alert(r.error || '创建失败');
    });
  }

  function postHuman(text) {
    if (!state.cur || !text) return;
    api('POST', '/api/workspaces/' + state.cur + '/messages', { content: text }).then(function (r) {
      if (r.message) { state.messages.push(r.message); renderStream(); }
      else alert(r.error || '发送失败');
    });
  }

  function summonAI() {
    if (!state.cur || state.busy) return;
    state.busy = true;
    const btn = document.getElementById('ws-ai');
    btn.disabled = true;
    btn.textContent = '🤖 思考中…';
    api('POST', '/api/workspaces/' + state.cur + '/agent', {}).then(function (r) {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = '🤖 召唤 AI';
      if (r.message) { state.messages.push(r.message); renderStream(); }
      else if (r.error) alert(r.error);
    }).catch(function (e) {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = '🤖 召唤 AI';
      alert('AI 调用失败：' + e.message);
    });
  }

  function renderStream() {
    const stream = document.getElementById('ws-stream');
    stream.innerHTML = '';
    if (!state.messages.length) {
      stream.appendChild(el('div', { class: 'ws-empty', text: '还没有消息。发一条，或点「🤖 召唤 AI」开始讨论。' }));
      return;
    }
    state.messages.forEach(function (m) {
      const isAI = m.role === 'assistant';
      const box = el('div', { class: 'ws-msg' + (isAI ? ' ai' : '') });
      box.appendChild(el('div', { class: 'ws-meta' }, [
        el('span', { class: 'ws-who', text: isAI ? '🤖 AI' : ('👤 ' + (m.name || '成员')) }),
        el('span', { class: 'ws-tag' + (isAI ? ' ai' : ' human'), text: isAI ? '明文 · AI 通道' : '成员' }),
      ]));
      box.appendChild(el('div', { class: 'ws-body', text: m.content || '' }));
      stream.appendChild(box);
    });
    stream.scrollTop = stream.scrollHeight;
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('ws-new').onclick = newWorkspace;
    document.getElementById('ws-send').onclick = function () {
      const i = document.getElementById('ws-input');
      const v = i.value.trim();
      if (v) { i.value = ''; postHuman(v); }
    };
    document.getElementById('ws-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        const v = this.value.trim();
        if (v) { this.value = ''; postHuman(v); }
      }
    });
    document.getElementById('ws-ai').onclick = summonAI;
    loadWorkspaces();
  });
})();
