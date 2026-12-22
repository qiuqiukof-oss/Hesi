/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 成员与权限管理前端：角色分配、离职回收/启用、审计日志查看。
// 自包含经典脚本（不进 bundle），仅依赖 REST API。
(function () {
  'use strict';

  const ROLES = ['admin', 'leader', 'user', 'viewer', 'guest'];
  const ROLE_LABEL = { admin: '管理员', leader: '部门领导', user: '成员', viewer: '访客(只读)', guest: '访客(限时)' };
  // 当前登录者角色；leader（部门领导）只能建 user/viewer/guest、且看不到成员启停/改密/删除等 users:write 操作。
  let myRole = null;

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

  // 服务端 403 会带 hint（说明缺哪项权限、该用什么身份），优先展示它。
  function errMsg(r, fallback) {
    return (r && (r.hint || r.error)) || fallback;
  }

  function loadUsers() {
    api('GET', '/api/auth/users').then(function (r) {
      const list = document.getElementById('user-list');
      list.innerHTML = '';
      const users = r.users || [];
      if (!users.length) {
        list.appendChild(el('div', { class: 'adm-empty', text: '暂无成员。' }));
        return;
      }
      users.forEach(function (u) {
        const row = el('div', { class: 'user-row' });
        row.appendChild(el('div', { class: 'user-name' }, [
          el('span', { text: u.username || u.id }),
          u.active === false ? el('span', { class: 'user-badge off', text: '已离职' }) : null,
        ]));
        // 角色：仅 admin 可改；leader（部门领导）无 users:write，只读展示当前角色标签。
        if (myRole === 'admin') {
          const sel = el('select', { class: 'adm-select' });
          ROLES.forEach(function (role) {
            const o = el('option', { value: role, text: ROLE_LABEL[role] });
            if (u.role === role) o.selected = true;
            sel.appendChild(o);
          });
          sel.addEventListener('change', function () { setRole(u.id, sel.value); });
          row.appendChild(el('div', { class: 'user-role' }, [sel]));
        } else {
          row.appendChild(el('div', { class: 'user-role' }, [
            el('span', { class: 'user-role-readonly', text: ROLE_LABEL[u.role] || u.role }),
          ]));
        }

        // 单页入口显示开关（2026-08-14，仅 admin）：控制该成员前端单页应用入口
        // （进销存/专家/定时任务/多维表格/知识库桥等独立页）是否显示。
        if (myRole === 'admin') {
          const cb = el('input', { type: 'checkbox', style: 'accent-color:var(--accent,#6366f1);cursor:pointer;' });
          cb.checked = !u.hidePageEntries;
          cb.addEventListener('change', function () { setVisibility(u.id, cb.checked); });
          row.appendChild(el('div', { class: 'user-vis', title: '控制该成员登录后前端单页应用入口（进销存/专家广场/定时任务/表格等）是否显示' }, [
            el('label', { style: 'display:flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;' }, [
              cb,
              el('span', { text: '单页入口', style: 'font-size:12px;color:var(--text-secondary,#64748b);' }),
            ]),
          ]));
        }

        // 离职回收 / 重设密码 / 删除 均属 users:write（仅 admin）。leader 无此权，隐藏。
        if (myRole === 'admin') {
          const actions = el('div', { class: 'user-actions' });
          if (u.active === false) {
            actions.appendChild(el('button', { class: 'btn-mini', text: '重新启用', onclick: function () { setEnabled(u.id, true); } }));
          } else {
            actions.appendChild(el('button', { class: 'btn-mini danger', text: '离职回收', onclick: function () {
              if (confirm('确认回收「' + (u.username || u.id) + '」的访问（取消其登录与权限）？')) setEnabled(u.id, false);
            } }));
          }
          // 重设密码：写入 pwdChangedAt，对方手里的旧会话立即作废
          actions.appendChild(el('button', { class: 'btn-mini', text: '重设密码', onclick: function () {
            resetPassword(u.id, u.username || u.id);
          } }));
          // 硬回收：彻底删除账号（区别于「离职回收」的软停用）
          actions.appendChild(el('button', { class: 'btn-mini danger', text: '删除', onclick: function () {
            if (confirm('确认彻底删除账号「' + (u.username || u.id) + '」？\n\n此操作不可撤销。若只是员工离职、需要保留痕迹，请改用「离职回收」。')) {
              removeUser(u.id, u.username || u.id);
            }
          } }));
          row.appendChild(actions);
        }
        list.appendChild(row);
      });
    }).catch(function (e) { alert('加载成员失败：' + e.message); });
  }

  // 本机桥桥令牌管理（签发 / 刷新 / 吊销 / 配对串）已移除；BYOK 仅服务端模型。

  function setRole(id, role) {
    api('POST', '/api/auth/users/' + id + '/role', { role: role }).then(function (r) {
      if (r.user) { flash('已将角色设为 ' + ROLE_LABEL[role]); loadUsers(); }
      else alert(errMsg(r, '设置失败'));
    });
  }

  // 单页入口显示开关：checked=true → hidePageEntries=false（显示）；反之隐藏。
  function setVisibility(id, show) {
    api('POST', '/api/auth/users/' + id + '/visibility', { hidePageEntries: !show }).then(function (r) {
      if (r.user) { flash(show ? '已显示单页入口' : '已隐藏单页入口（该成员登录后不再看到）'); }
      else alert(errMsg(r, '设置失败'));
    });
  }

  // ══════════ 前端入口管理（全局生效，per-entry 开关） ══════════
  const ENTRY_LABEL = {
    'tables': '多维表格', 'mesh': 'Mesh 通讯', 'workspace': '内容工作区',
    'skills-page': '技能库', 'native-skills': '原生技能', 'experts-page': '专家广场',
    'automations-page': '自动化任务', 'inventory-page': '进销存', 'bots-plaza': '通讯接入',
    'llm-plaza': '模型服务', 'tools-page': '全部工具', 'kb-bridge': '知识库桥',
  };
  // 关闭后 AI 同步失感知的入口（有专属 AI 工具集）
  const ENTRY_AI_TOOLS = { 'inventory-page': 'inventory_*', 'kb-bridge': 'kb_*' };

  function loadEntries() {
    const sec = document.getElementById('entries-section');
    if (!sec) return;
    if (myRole !== 'admin') { sec.style.display = 'none'; return; }
    api('GET', '/api/features/page-entries').then(function (r) {
      const list = document.getElementById('entries-list');
      if (!list) return;
      list.innerHTML = '';
      (r.entries || []).forEach(function (e) {
        const cb = el('input', { type: 'checkbox', style: 'accent-color:var(--accent,#6366f1);cursor:pointer;' });
        cb.checked = e.enabled;
        cb.addEventListener('change', function () { setEntry(e.id, cb.checked); });
        const aiHint = ENTRY_AI_TOOLS[e.id]
          ? el('span', { class: 'entries-ai-hint', text: 'AI 工具 ' + ENTRY_AI_TOOLS[e.id] + (e.enabled ? ' 注入中' : ' 已关闭') })
          : null;
        list.appendChild(el('div', { class: 'entry-row' }, [
          el('label', { style: 'display:flex;align-items:center;gap:8px;cursor:pointer;' }, [
            cb,
            el('span', { text: ENTRY_LABEL[e.id] || e.id }),
            aiHint,
          ]),
        ]));
      });
    }).catch(function () { /* 未登录/无权限 */ });
  }

  function setEntry(id, enabled) {
    api('PUT', '/api/features/page-entries/' + id, { enabled: enabled }).then(function (r) {
      if (r.ok) {
        flash((enabled ? '已启用「' + (ENTRY_LABEL[id] || id) + '」前端入口' : '已关闭「' + (ENTRY_LABEL[id] || id) + '」前端入口') + '（全局生效）');
        loadEntries();
      } else alert(errMsg(r, '设置失败'));
    });
  }

  function setEnabled(id, enabled) {
    api('POST', '/api/auth/users/' + id + '/' + (enabled ? 'enable' : 'disable')).then(function (r) {
      if (r.user) { flash(enabled ? '已重新启用' : '已离职回收'); loadUsers(); }
      else alert(errMsg(r, '操作失败'));
    });
  }

  function resetPassword(id, name) {
    const pwd = prompt('为「' + name + '」设置新密码（至少 8 位）：');
    if (pwd === null) return;
    if (pwd.length < 8) { alert('密码长度至少 8 位'); return; }
    api('POST', '/api/auth/users/' + id + '/password', { password: pwd }).then(function (r) {
      if (r.user) flash('已重设密码，对方需重新登录');
      else alert(errMsg(r, '重设失败'));
    }).catch(function (e) { alert('重设失败：' + e.message); });
  }

  function removeUser(id, name) {
    api('DELETE', '/api/auth/users/' + id).then(function (r) {
      if (r.ok) { flash('已删除账号：' + name); loadUsers(); }
      else alert(errMsg(r, '删除失败'));
    }).catch(function (e) { alert('删除失败：' + e.message); });
  }

  let flashTimer = null;
  function flash(msg) {
    let t = document.getElementById('flash');
    if (!t) { t = el('div', { id: 'flash', class: 'flash' }); document.body.appendChild(t); }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { t.style.opacity = '0'; }, 1800);
  }

  function loadAudit() {
    const type = document.getElementById('audit-type').value;
    const url = '/api/admin/audit?limit=200' + (type ? '&type=' + encodeURIComponent(type) : '');
    api('GET', url).then(function (r) {
      const list = document.getElementById('audit-list');
      list.innerHTML = '';
      const events = r.events || [];
      if (!events.length) { list.appendChild(el('div', { class: 'adm-empty', text: '暂无审计记录。' })); return; }
      events.forEach(function (ev) {
        const detail = ev.meta || ev.params || ev.cmd || ev.tool || '';
        const detailStr = (typeof detail === 'object') ? JSON.stringify(detail) : String(detail || '');
        list.appendChild(el('div', { class: 'audit-row' }, [
          el('span', { class: 'audit-type', text: ev.type || '' }),
          el('span', { class: 'audit-action', text: ev.action || '' }),
          el('span', { class: 'audit-user', text: ev.user || '' }),
          el('span', { class: 'audit-detail', text: detailStr.slice(0, 120) }),
          el('span', { class: 'audit-time', text: (ev.t || '').replace('T', ' ').slice(0, 19) }),
        ]));
      });
    }).catch(function (e) { alert('加载审计失败：' + e.message); });
  }

  function createUser() {
    const username = document.getElementById('new-username').value.trim();
    const password = document.getElementById('new-password').value;
    const role = document.getElementById('new-role').value;
    if (!username || !password) { alert('请填写用户名和密码'); return; }
    if (password.length < 8) { alert('密码长度至少 8 位'); return; }
    api('POST', '/api/auth/users', { username, password, role }).then(function (r) {
      if (r.user) {
        flash('已创建成员：' + username);
        document.getElementById('add-user-form').reset();
        loadUsers();
      } else {
        alert(errMsg(r, '创建失败'));
      }
    }).catch(function (e) { alert('创建失败：' + e.message); });
  }

  // 显示"我是谁"。踩过的坑：本机机主曾用低权限账号登录过，浏览器残留 cookie 会让
  // 他在自己电脑上加成员时收到 403，而页面上完全看不出当前是哪个身份。
  function loadWhoami() {
    api('GET', '/api/auth/me').then(function (r) {
      const box = document.getElementById('whoami');
      if (!box || !r || !r.user) return;
      myRole = r.user.role || 'guest';
      // leader 看不到审计日志（audit:read 仅 admin），隐藏该区块避免 403 报错
      if (myRole !== 'admin') {
        const aud = document.getElementById('audit-section');
        if (aud) aud.hidden = true;
        // 创建表单里的「管理员 / 部门领导」选项对 leader 不可见（提权为 admin/leader 仅老板可操作）
        const nr = document.getElementById('new-role');
        ['admin', 'leader'].forEach(function (v) {
          const opt = nr && nr.querySelector('option[value="' + v + '"]');
          if (opt) opt.remove();
        });
      }
      box.innerHTML = '';
      box.appendChild(el('span', {
        text: '当前身份：' + (r.user.username || r.user.id)
          + '（' + (ROLE_LABEL[r.user.role] || r.user.role) + '）',
      }));
      if (r.user.id !== 'local') {
        box.appendChild(el('button', {
          class: 'btn-mini', style: 'margin-left:10px;', text: '退出登录',
          onclick: function () {
            api('POST', '/api/auth/logout').then(function () { location.href = '/login.html'; });
          },
        }));
      }
      box.hidden = false;
    }).catch(function () {});
  }

  document.addEventListener('DOMContentLoaded', function () {
    loadWhoami();
    document.getElementById('audit-refresh').onclick = loadAudit;
    document.getElementById('audit-type').addEventListener('change', loadAudit);
    document.getElementById('add-user-form').addEventListener('submit', function (e) {
      e.preventDefault();
      createUser();
    });
    loadUsers();
    loadAudit();
    loadEntries();
  });
})();
