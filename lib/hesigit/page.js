/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * Hesigit 回放页面（P0-P3，方案 B 三栏紧凑布局）。
 * 左：任务/Issue/Lesson 列表（240px，紧凑）｜中：时间轴回放（自适应）｜右：选中项详情抽屉（320px）。
 * 纯原生 JS，复用 Hesi 六主题系统（data-theme + theme.css）。
 *
 * 关键约束：浏览器脚本整体定义为 browserApp 函数，渲染时用 browserApp.toString() 注入，
 * 避免 "外层模板字符串 + 内层 JS 转义(\n/\t/\${})" 的嵌套陷阱（曾导致 Invalid or unexpected token）。
 */

const TYPE_LABELS = {
  'terminal.command': '终端命令',
  'terminal.exit': '终端退出',
  'agent.turn': 'Agent 回合',
  'agent.result': 'Agent 结果',
  'tool.call': '工具调用',
  'tool.result': '工具结果',
  'file.change': '文件变更',
  error: '错误',
  warning: '警告',
  'user.action': '用户操作',
};

function browserApp(TYPE_LABELS) {
  var theme = localStorage.getItem('qcli-theme') || 'xuan';
  document.documentElement.setAttribute('data-theme', theme);
  var state = readUrlState();
  var playTimer = null;
  var playback = { index: -1, events: [], speed: 1 };

  function api(method, path, body) {
    var opt = { method: method || 'GET', credentials: 'same-origin', headers: {} };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch('/api/hesigit' + path, opt).then(function (r) {
      return r.json().then(function (j) {
        j.__status = r.status;
        return j;
      }, function () { return { __status: r.status, ok: false, error: '响应解析失败' }; });
    }, function () { return { __status: 0, ok: false, error: '网络请求失败' }; });
  }
  // API 失败时显式提示（不再静默空列表），401 = 未登录
  function showApiError(d) {
    var box = document.getElementById('list');
    if (!box) return;
    var msg = '接口错误';
    if (d.__status === 401) msg = '未授权（401）：请先在 Hesi Web 控制台登录，再访问本页';
    else if (d.__status === 403) msg = '禁止访问（403）：当前账号无权限';
    else if (d.__status) msg = '接口错误 ' + d.__status + (d.error ? '：' + d.error : '');
    else if (d.error) msg = d.error;
    box.innerHTML = '<div class="empty err-flag">⚠ ' + esc(msg) + '</div>';
  }
  function guard(d) { return d && d.__status && d.__status >= 400; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function (c) { return { '&':'&amp;','<':'&lt;','>':'&gt;' }[c]; }); }
  function typeName(t) { return TYPE_LABELS[t] || t; }
  function kv(k, v) { return '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>'; }
  // 把 ISO 时间戳（多为 UTC，带 Z）转成浏览器本地时区显示，避免"10 点 vs 18 点"错位
  function fmtTime(ts, withDate) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return ts; // 解析失败则原样返回
    function p(n) { return (n < 10 ? '0' : '') + n; }
    var hm = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    if (!withDate) return hm;
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + hm;
  }

  function readUrlState() {
    var q = new URLSearchParams(location.search);
    return { tab: q.get('tab') || 'tasks', type: q.get('type') || '', q: q.get('q') || '', task: q.get('task') || '' };
  }
  function pushUrl() {
    var q = new URLSearchParams();
    if (state.tab !== 'tasks') q.set('tab', state.tab);
    if (state.type) q.set('type', state.type);
    if (state.q) q.set('q', state.q);
    if (state.task) q.set('task', state.task);
    var s = q.toString();
    history.replaceState(null, '', s ? '?' + s : location.pathname);
  }

  function loadList() {
    if (state.tab === 'tasks') loadTasks();
    else if (state.tab === 'issues') loadIssues();
    else if (state.tab === 'lessons') loadLessons();
    else if (state.tab === 'labels') loadLabels();
    else if (state.tab === 'milestones') loadMilestones();
  }

  function loadTasks() {
    api('GET', '/tasks' + (state.type ? '?type=' + encodeURIComponent(state.type) : '')).then(function (d) {
      if (guard(d)) { showApiError(d); return; }
      renderTasks((d && d.tasks) || []);
    });
  }

  function renderTasks(tasks) {
    var box = document.getElementById('list');
    if (!tasks.length) { box.innerHTML = '<div class="empty">暂无记录</div>'; return; }
    box.innerHTML = tasks.map(function (t) {
      var hasErr = (t.types || []).indexOf('error') >= 0;
      var badges = (t.types || []).slice(0, 4).map(function (x) {
        var cls = x === 'error' ? ' style="background:#e5484d;color:#fff;border-color:#e5484d"' : '';
        return '<span class="badge"' + cls + '>' + esc(typeName(x)) + '</span>';
      }).join('');
      var arch = t.archived ? ' <span class="badge" style="background:#6e7781;color:#fff;border-color:#6e7781">📦</span>' : '';
      return '<div class="task' + (state.task === t.taskId ? ' active' : '') + '" data-id="' + esc(t.taskId) + '">' +
        '<div class="id">' + esc(t.taskId) + (hasErr ? ' <span class="err-flag">⚠</span>' : '') + arch + '</div>' +
        '<div class="meta">' + t.count + ' 事件 · ' + esc(fmtTime(t.lastTs, true)) + '</div>' +
        '<div class="meta">' + badges + '</div></div>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.task'), function (el) {
      el.onclick = function () { selectTask(el.getAttribute('data-id')); };
    });
  }

  function selectTask(id) {
    state.task = id;
    pushUrl();
    stopPlayback();
    api('GET', '/replay?taskId=' + encodeURIComponent(id)).then(function (d) {
      renderReplay(d);
    });
  }

  function renderReplay(d) {
    var head = document.getElementById('replayHead');
    var body = document.getElementById('replayBody');
    var evs = (d && d.events) || [];
    if (state.q) {
      var q = state.q.toLowerCase();
      evs = evs.filter(function (e) {
        return (summarize(e).toLowerCase().indexOf(q) >= 0) || (JSON.stringify(e.payload || {}).toLowerCase().indexOf(q) >= 0);
      });
    }
    playback.events = evs;
    playback.index = -1;
    clearDetail();
    if (!evs.length) {
      var emptyMsg = (d && d.events && d.events.length && state.q) ? '无匹配「' + esc(state.q) + '」的事件' : '该任务无事件';
      head.innerHTML = '<div class="empty">' + emptyMsg + '</div>';
      body.innerHTML = '';
      document.getElementById('controls').classList.add('hidden');
      return;
    }
    var typeCounts = {};
    evs.forEach(function (e) { typeCounts[e.type] = (typeCounts[e.type] || 0) + 1; });
    var dist = Object.keys(typeCounts).map(function (t) {
      var cls = t === 'error' ? ' style="background:#e5484d;color:#fff;border-color:#e5484d"' : '';
      return '<span class="badge"' + cls + '>' + esc(typeName(t)) + ' ' + typeCounts[t] + '</span>';
    }).join(' ');
    head.innerHTML = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b>' + esc(d.taskId) + '</b>' +
      '<span class="meta">' + evs.length + ' 事件</span>' +
      (d.errorCount ? '<span class="err-flag">' + d.errorCount + ' 处异常</span>' : '') + '</div>' +
      '<div style="margin-top:5px">' + dist + '</div>' +
      '<div style="margin-top:7px"><button class="ghost" id="suggestBtn">🔍 相似失败库</button></div>' +
      '<div id="suggestBox" class="hidden" style="margin-top:7px"></div>';
    document.getElementById('suggestBtn').onclick = function () {
      var box = document.getElementById('suggestBox');
      box.classList.toggle('hidden');
      if (!box.classList.contains('hidden') && !box.dataset.loaded) {
        box.dataset.loaded = '1';
        loadSuggest(d.taskId, box);
      }
    };
    document.getElementById('controls').classList.remove('hidden');
    var progress = document.getElementById('progress');
    progress.max = Math.max(0, evs.length - 1);
    progress.value = 0;
    body.innerHTML = '<div class="timeline">' + evs.map(function (e, idx) {
      var cls = 'ev';
      if (e.type === 'error') cls += ' error';
      else if (e.type === 'warning') cls += ' warn';
      else if (e.payload && e.payload.ok === false) cls += ' error';
      else if (e.payload && e.payload.ok === true) cls += ' ok';
      return '<div class="' + cls + '" data-idx="' + idx + '" data-id="' + esc(e.id) + '">' +
        '<div class="head"><span class="t">' + esc(fmtTime(e.ts)) + '</span>' +
        '<span class="ty">' + esc(typeName(e.type)) + '</span>' +
        '<span class="summary">' + esc(summarize(e)) + '</span>' +
        (e.actor ? '<span class="badge">' + esc(e.actor) + '</span>' : '') + '</div></div>';
    }).join('') + '</div>';
    Array.prototype.forEach.call(body.querySelectorAll('.ev'), function (el) {
      el.querySelector('.head').onclick = function () { selectEvent(Number(el.getAttribute('data-idx'))); };
    });
    updatePlayStat();
  }

  function selectEvent(idx) {
    var e = playback.events[idx];
    if (!e) return;
    Array.prototype.forEach.call(document.querySelectorAll('.ev'), function (el) { el.classList.remove('selected'); });
    var el = document.querySelector('.ev[data-idx="' + idx + '"]');
    if (el) { el.classList.add('selected'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    showEventDetail(e);
  }

  function showEventDetail(e) {
    var box = document.getElementById('detailBody');
    var p = e.payload || {};
    var rows = [
      kv('类型', typeName(e.type)),
      kv('时间', fmtTime(e.ts, true)),
      kv('执行者', e.actor || '-'),
      kv('事件ID', e.id || '-'),
    ];
    if (e.parentId) rows.push(kv('父事件', e.parentId));
    if (e.meta && e.meta.durationMs != null) rows.push(kv('耗时', e.meta.durationMs + 'ms'));
    if (e.meta && e.meta.cwd) rows.push(kv('工作目录', e.meta.cwd));
    var html = '<div class="detail-head">事件详情</div>' + rows.join('') +
      '<div class="dhead">Payload</div><div class="payload">' + renderPayload(p) + '</div>' +
      '<div style="margin-top:10px"><button class="ghost" id="detailSuggest">🔍 相似失败库</button></div>' +
      '<div id="detailSuggestBox" class="hidden" style="margin-top:7px"></div>';
    box.innerHTML = html;
    document.getElementById('detailSuggest').onclick = function () {
      var sb = document.getElementById('detailSuggestBox');
      sb.classList.toggle('hidden');
      if (!sb.classList.contains('hidden')) loadSuggest(e.taskId || (playback.events[0] && playback.events[0].taskId), sb);
    };
  }

  function renderPayload(p) {
    if (!p || typeof p !== 'object') return esc(String(p));
    var out = [];
    for (var k in p) {
      if (!p.hasOwnProperty(k)) continue;
      var v = p[k];
      if (v && typeof v === 'object' && v.ref) {
        out.push(esc(k) + ': <button class="ghost" data-load-ref="' + esc(v.ref) + '">加载完整内容</button>');
      } else if (typeof v === 'string') {
        out.push(esc(k) + ': ' + esc(v.length > 600 ? v.slice(0, 600) + '…' : v));
      } else {
        out.push(esc(k) + ': ' + esc(JSON.stringify(v)));
      }
    }
    return out.join('\n');
  }

  function loadRef(ref, btn) {
    api('GET', '/side?ref=' + encodeURIComponent(ref)).then(function (d) {
      var pre = document.createElement('pre');
      pre.style.cssText = 'white-space:pre-wrap;word-break:break-word;margin-top:6px;padding:8px;background:var(--bg-inset,#f5f5f5);border-radius:4px;';
      pre.textContent = d && d.ok ? d.content : '加载失败';
      btn.parentNode.appendChild(pre);
      btn.remove();
    });
  }

  function loadSuggest(taskId, box) {
    if (!taskId) { box.innerHTML = '<div class="meta">无关联任务</div>'; return; }
    api('GET', '/lessons/suggest?taskId=' + encodeURIComponent(taskId)).then(function (r) {
      var sugs = (r && r.suggestions) || [];
      box.innerHTML = sugs.length
        ? '<b>相似失败案例 (' + sugs.length + ')</b>' + sugs.map(function (s) {
            return '<div style="margin-top:4px"><span class="badge">匹配 ' + (s.score * 100).toFixed(0) + '%</span> <a href="#" data-lesson="' + s.number + '">#' + s.number + ' ' + esc(s.title) + '</a></div>';
          }).join('')
        : '<div class="meta">暂无相似失败案例</div>';
      Array.prototype.forEach.call(box.querySelectorAll('[data-lesson]'), function (a) {
        a.onclick = function (ev) { ev.preventDefault(); state.tab = 'lessons'; pushUrl(); initTabs(); loadLessons(); };
      });
    });
  }

  function clearDetail() {
    document.getElementById('detailBody').innerHTML = '<div class="empty">点击中间时间轴的事件查看详情</div>';
    document.querySelector('.detail-head').textContent = '详情';
  }
  function setDetailTitle(t) { document.querySelector('.detail-head').textContent = t; }

  function summarize(e) {
    var p = e.payload || {};
    if (e.type === 'terminal.command') return (p.cmd || '') + '  [' + (p.cwd || '') + ']';
    if (e.type === 'terminal.exit') return 'exit ' + p.exitCode + '  ' + (p.durationMs||0) + 'ms' + (p.isError ? ' · 异常' : '');
    if (e.type === 'agent.turn') return (p.provider||'?') + '/' + (p.model||'?');
    if (e.type === 'agent.result') return (p.ok ? 'OK' : 'FAIL') + ' · len ' + (p.len||0);
    if (e.type === 'tool.call') return (p.tool||'') + ': ' + (typeof p.args === 'string' ? p.args.slice(0,80) : JSON.stringify(p.args||{}).slice(0,80));
    if (e.type === 'tool.result') return (p.ok ? 'OK' : 'FAIL') + (p.error ? ' · ' + p.error : '') + (p.cached ? ' · cached' : '');
    if (e.type === 'error') return (p.source||'') + ': ' + (p.message||'');
    return JSON.stringify(p).slice(0, 100);
  }

  // Playback controls
  function setHighlight(idx) {
    var body = document.getElementById('replayBody');
    Array.prototype.forEach.call(body.querySelectorAll('.ev'), function (el) { el.classList.remove('playing'); });
    playback.index = Math.max(0, Math.min(idx, playback.events.length - 1));
    var el = body.querySelector('.ev[data-idx="' + playback.index + '"]');
    if (el) { el.classList.add('playing'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    document.getElementById('progress').value = playback.index;
    showEventDetail(playback.events[playback.index]);
    updatePlayStat();
  }
  function updatePlayStat() {
    var total = playback.events.length;
    document.getElementById('playStat').textContent = total ? (playback.index + 1) + ' / ' + total : '';
  }
  function stepNext() { setHighlight(playback.index + 1); }
  function stepPrev() { setHighlight(playback.index - 1); }
  function togglePlay() {
    if (playTimer) { stopPlayback(); return; }
    if (playback.index >= playback.events.length - 1) playback.index = -1;
    document.getElementById('playBtn').textContent = '⏸ 暂停';
    playTimer = setInterval(function () {
      var next = playback.index + 1;
      if (next >= playback.events.length) { stopPlayback(); return; }
      setHighlight(next);
    }, 800 / Number(document.getElementById('speed').value));
  }
  function stopPlayback() {
    if (playTimer) clearInterval(playTimer);
    playTimer = null;
    document.getElementById('playBtn').textContent = '▶ 播放';
  }

  // Issues / Labels / Milestones / Lessons
  function loadIssues() {
    api('GET', '/issues').then(function (d) { if (guard(d)) { showApiError(d); return; } renderIssues((d && d.issues) || []); });
  }
  function renderIssues(issues) {
    var box = document.getElementById('list');
    if (!issues.length) { box.innerHTML = '<div class="empty">暂无 Issues · <button id="newIssue">新建</button></div>'; }
    else {
      box.innerHTML = '<div style="padding:8px 10px"><button id="newIssue">+ 新建 Issue</button></div>' +
        issues.map(function (i) {
          var labels = (i.labels || []).map(function (l) { return '<span class="badge label">' + esc(l) + '</span>'; }).join('');
          return '<div class="issue" data-num="' + i.number + '">' +
            '<div class="title"><span class="badge state-' + esc(i.state) + '">' + esc(i.state) + '</span> #' + i.number + ' ' + esc(i.title) + '</div>' +
            '<div class="meta">' + labels + (i.milestone ? '<span class="badge">m#' + i.milestone + '</span>' : '') + '</div>' +
            '<div class="meta">' + esc(fmtTime(i.updatedAt, true)) + (i.eventsTaskId ? ' · <a href="#" data-task="' + esc(i.eventsTaskId) + '">回放</a>' : '') + '</div></div>';
        }).join('');
    }
    document.getElementById('newIssue').onclick = function () { openIssueForm(); };
    Array.prototype.forEach.call(box.querySelectorAll('.issue'), function (el) {
      el.onclick = function (ev) {
        if (ev.target.tagName === 'A') { ev.preventDefault(); state.tab='tasks'; state.task=ev.target.getAttribute('data-task'); pushUrl(); initTabs(); loadList(); selectTask(state.task); return; }
        selectIssue(Number(el.getAttribute('data-num')));
      };
    });
  }

  function selectIssue(num) {
    api('GET', '/issues/' + num).then(function (r) {
      if (!r || !r.issue) { clearDetail(); return; }
      var i = r.issue;
      var head = document.getElementById('replayHead');
      var body = document.getElementById('replayBody');
      document.getElementById('controls').classList.add('hidden');
      head.innerHTML = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b>#' + i.number + ' ' + esc(i.title) + '</b><span class="badge state-' + esc(i.state) + '">' + esc(i.state) + '</span></div>';
      body.innerHTML = '<div class="timeline"><div class="ev"><div class="head"><span class="ty">描述</span><span class="summary">' + esc(i.body || '(空)') + '</span></div></div></div>';
      // 右栏：完整字段
      setDetailTitle('Issue #' + i.number);
      var db = document.getElementById('detailBody');
      var labels = (i.labels || []).map(function (l) { return '<span class="badge label">' + esc(l) + '</span>'; }).join(' ') || '-';
      db.innerHTML = kv('状态', i.state) + kv('标题', i.title) + kv('标签', labels) +
        kv('Milestone', i.milestone ? 'm#' + i.milestone : '-') + kv('关联任务', i.eventsTaskId || '-') +
        kv('创建', fmtTime(i.createdAt, true)) + kv('更新', fmtTime(i.updatedAt, true)) +
        '<div class="dhead">描述</div><div class="payload">' + esc(i.body || '(空)') + '</div>' +
        (i.eventsTaskId ? '<div style="margin-top:10px"><button class="ghost" id="jumpReplay">▶ 查看关联回放</button></div>' : '');
      var jr = document.getElementById('jumpReplay');
      if (jr) jr.onclick = function () { state.tab = 'tasks'; state.task = i.eventsTaskId; pushUrl(); initTabs(); loadList(); selectTask(i.eventsTaskId); };
    });
  }

  function openIssueForm(number) {
    var isNew = !number;
    Promise.all([api('GET', '/labels'), api('GET', '/milestones'), isNew ? Promise.resolve({issue:{}}) : api('GET', '/issues/' + number)]).then(function (res) {
      var labels = res[0].labels || [];
      var milestones = res[1].milestones || [];
      var issue = res[2].issue || {};
      var labelOpts = labels.map(function (l) {
        var sel = (issue.labels || []).indexOf(l.name) >= 0 ? ' selected' : '';
        return '<option value="' + esc(l.name) + '"' + sel + '>' + esc(l.name) + '</option>';
      }).join('');
      var msOpts = '<option value="">无</option>' + milestones.map(function (m) {
        var sel = issue.milestone === m.number ? ' selected' : '';
        return '<option value="' + m.number + '"' + sel + '>' + esc(m.title) + '</option>';
      }).join('');
      var html = '<div class="modal-overlay"><div class="modal">' +
        '<h3>' + (isNew ? '新建 Issue' : '编辑 #' + issue.number) + '</h3>' +
        '<div class="form-row"><label>标题</label><input id="iTitle" value="' + esc(issue.title || '') + '"></div>' +
        '<div class="form-row"><label>描述</label><textarea id="iBody" rows="4">' + esc(issue.body || '') + '</textarea></div>' +
        '<div class="form-row"><label>标签</label><select id="iLabels" multiple>' + labelOpts + '</select></div>' +
        '<div class="form-row"><label>Milestone</label><select id="iMilestone">' + msOpts + '</select></div>' +
        '<div class="form-row"><label>关联任务ID（可选）</label><input id="iTask" value="' + esc(issue.eventsTaskId || '') + '" placeholder="taskId"></div>' +
        '<div class="actions">' +
          (isNew ? '' : '<button class="ghost" id="iToggle">' + (issue.state === 'open' ? '关闭' : '重新打开') + '</button>') +
          '<button class="ghost" id="iCancel">取消</button>' +
          '<button id="iSave">保存</button></div></div></div>';
      document.getElementById('modal').innerHTML = html;
      document.getElementById('iCancel').onclick = closeModal;
      document.getElementById('iSave').onclick = function () {
        var payload = {
          title: document.getElementById('iTitle').value.trim(),
          body: document.getElementById('iBody').value,
          labels: Array.prototype.map.call(document.getElementById('iLabels').selectedOptions, function (o) { return o.value; }),
          milestone: document.getElementById('iMilestone').value ? Number(document.getElementById('iMilestone').value) : null,
          eventsTaskId: document.getElementById('iTask').value.trim() || null,
        };
        var p = isNew ? api('POST', '/issues', payload) : api('PATCH', '/issues/' + number, payload);
        p.then(function (r) { if (r.ok) { closeModal(); loadIssues(); } else alert(r.error); });
      };
      if (!isNew) document.getElementById('iToggle').onclick = function () {
        api('PATCH', '/issues/' + number, { state: issue.state === 'open' ? 'closed' : 'open' }).then(function (r) {
          if (r.ok) { closeModal(); loadIssues(); } else alert(r.error);
        });
      };
    });
  }

  function loadLabels() {
    api('GET', '/labels').then(function (d) { if (guard(d)) { showApiError(d); return; } renderLabels((d && d.labels) || []); });
  }
  function renderLabels(labels) {
    var box = document.getElementById('list');
    box.innerHTML = '<div style="padding:8px 10px"><button id="newLabel">+ 新建 Label</button></div>' +
      labels.map(function (l) {
        return '<div class="label" data-name="' + esc(l.name) + '"><span class="badge label" style="background:' + esc(l.color) + '">' + esc(l.name) + '</span> ' + esc(l.description || '') + '</div>';
      }).join('');
    document.getElementById('newLabel').onclick = function () {
      var name = prompt('Label 名称'); if (!name) return;
      var color = prompt('颜色（如 #ff0000）', '#4f7cff') || '#4f7cff';
      api('POST', '/labels', { name: name, color: color }).then(function (r) { if (r.ok) loadLabels(); else alert(r.error); });
    };
    Array.prototype.forEach.call(box.querySelectorAll('.label'), function (el) {
      el.onclick = function () { selectLabel(el.getAttribute('data-name')); };
    });
  }
  function selectLabel(name) {
    api('GET', '/labels').then(function (r) {
      var l = (r.labels || []).filter(function (x) { return x.name === name; })[0];
      if (!l) return;
      document.getElementById('replayHead').innerHTML = '<div><b>Label</b> <span class="badge label" style="background:' + esc(l.color) + '">' + esc(l.name) + '</span></div>';
      document.getElementById('replayBody').innerHTML = '<div class="empty">Label 为组织标签，无独立回放</div>';
      document.getElementById('controls').classList.add('hidden');
      setDetailTitle('Label ' + l.name);
      document.getElementById('detailBody').innerHTML = kv('名称', l.name) + kv('颜色', l.color) + kv('描述', l.description || '-') +
        '<div class="dhead">用途</div><div class="payload">用于给 Issue / Lesson 打标签，便于分类与过滤。</div>';
    });
  }

  function loadMilestones() {
    api('GET', '/milestones').then(function (d) { if (guard(d)) { showApiError(d); return; } renderMilestones((d && d.milestones) || []); });
  }
  function renderMilestones(ms) {
    var box = document.getElementById('list');
    box.innerHTML = '<div style="padding:8px 10px"><button id="newMs">+ 新建 Milestone</button></div>' +
      ms.map(function (m) {
        return '<div class="milestone" data-num="' + m.number + '"><b>#' + m.number + ' ' + esc(m.title) + '</b> <span class="badge state-' + esc(m.state) + '">' + esc(m.state) + '</span>' +
          '<div class="meta">' + (m.dueOn ? '截止: ' + esc(m.dueOn) : '无截止日期') + '</div></div>';
      }).join('');
    document.getElementById('newMs').onclick = function () {
      var title = prompt('Milestone 标题'); if (!title) return;
      var due = prompt('截止日期（YYYY-MM-DD，可选）', '');
      api('POST', '/milestones', { title: title, dueOn: due || null }).then(function (r) { if (r.ok) loadMilestones(); else alert(r.error); });
    };
    Array.prototype.forEach.call(box.querySelectorAll('.milestone'), function (el) {
      el.onclick = function () { selectMilestone(Number(el.getAttribute('data-num'))); };
    });
  }
  function selectMilestone(num) {
    api('GET', '/milestones/' + num).then(function (r) {
      var m = r && r.milestone;
      if (!m) return;
      document.getElementById('replayHead').innerHTML = '<div><b>Milestone #' + m.number + ' ' + esc(m.title) + '</b> <span class="badge state-' + esc(m.state) + '">' + esc(m.state) + '</span></div>';
      document.getElementById('replayBody').innerHTML = '<div class="empty">Milestone 为阶段分组，无独立回放</div>';
      document.getElementById('controls').classList.add('hidden');
      setDetailTitle('Milestone #' + m.number);
      document.getElementById('detailBody').innerHTML = kv('标题', m.title) + kv('状态', m.state) + kv('截止', m.dueOn || '-') +
        kv('创建', fmtTime(m.createdAt, true)) + kv('更新', fmtTime(m.updatedAt, true)) +
        '<div class="dhead">描述</div><div class="payload">' + esc(m.description || '(空)') + '</div>';
    });
  }

  function loadLessons() {
    api('GET', '/lessons').then(function (d) { if (guard(d)) { showApiError(d); return; } renderLessons((d && d.lessons) || []); });
  }
  function renderLessons(lessons) {
    var box = document.getElementById('list');
    box.innerHTML = '<div style="padding:8px 10px"><button id="newLesson">+ 新建失败案例</button></div>' +
      lessons.map(function (l) {
        var tags = (l.tags || []).map(function (t) { return '<span class="badge">' + esc(t) + '</span>'; }).join('');
        return '<div class="issue" data-num="' + l.number + '">' +
          '<div class="title"><span class="badge state-' + esc(l.state) + '">' + esc(l.state) + '</span> #' + l.number + ' ' + esc(l.title) + '</div>' +
          '<div class="meta">' + tags + (l.source ? ' · ' + esc(l.source) : '') + '</div></div>';
      }).join('');
    document.getElementById('newLesson').onclick = function () { openLessonForm(); };
    Array.prototype.forEach.call(box.querySelectorAll('.issue'), function (el) {
      el.onclick = function () { selectLesson(Number(el.getAttribute('data-num'))); };
    });
  }
  function selectLesson(num) {
    api('GET', '/lessons/' + num).then(function (r) {
      if (!r || !r.lesson) { clearDetail(); return; }
      var l = r.lesson;
      document.getElementById('replayHead').innerHTML = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b>#' + l.number + ' ' + esc(l.title) + '</b><span class="badge state-' + esc(l.state) + '">' + esc(l.state) + '</span></div>';
      document.getElementById('replayBody').innerHTML = '<div class="timeline"><div class="ev"><div class="head"><span class="ty">根因</span><span class="summary">' + esc((l.cause||'').slice(0,120)) + '</span></div></div></div>';
      document.getElementById('controls').classList.add('hidden');
      setDetailTitle('Lesson #' + l.number);
      var db = document.getElementById('detailBody');
      var tags = (l.tags || []).map(function (t) { return '<span class="badge">' + esc(t) + '</span>'; }).join(' ') || '-';
      db.innerHTML = kv('状态', l.state) + kv('来源', l.source || '-') + kv('标签', tags) +
        '<div class="dhead">根因 (cause)</div><div class="payload">' + esc(l.cause || '(空)') + '</div>' +
        '<div class="dhead">解法 (solution)</div><div class="payload">' + esc(l.solution || '(空)') + '</div>' +
        '<div class="dhead">预防 (prevention)</div><div class="payload">' + esc(l.prevention || '(空)') + '</div>' +
        '<div style="margin-top:10px"><button class="ghost" id="relTasks">🔍 相似失败库</button></div><div id="relBox" class="hidden" style="margin-top:7px"></div>';
      document.getElementById('relTasks').onclick = function () {
        var box = document.getElementById('relBox');
        box.classList.toggle('hidden');
        if (!box.classList.contains('hidden')) {
          api('GET', '/lessons/suggest?q=' + encodeURIComponent(l.title + ' ' + (l.cause || ''))).then(function (rr) {
            var sugs = (rr && rr.suggestions) || [];
            box.innerHTML = sugs.length
              ? '<b>相似失败案例 (' + sugs.length + ')</b>' + sugs.map(function (s) {
                  return '<div style="margin-top:4px"><span class="badge">匹配 ' + (s.score * 100).toFixed(0) + '%</span> <a href="#" data-lesson="' + s.number + '">#' + s.number + ' ' + esc(s.title) + '</a></div>';
                }).join('')
              : '<div class="meta">暂无相似失败案例</div>';
            Array.prototype.forEach.call(box.querySelectorAll('[data-lesson]'), function (a) {
              a.onclick = function (ev) { ev.preventDefault(); state.tab = 'lessons'; pushUrl(); initTabs(); loadLessons(); };
            });
          });
        }
      };
    });
  }
  function openLessonForm(number) {
    var isNew = !number;
    var p = isNew ? Promise.resolve({ lesson: {} }) : api('GET', '/lessons/' + number);
    p.then(function (res) {
      var l = res.lesson || {};
      var html = '<div class="modal-overlay"><div class="modal">' +
        '<h3>' + (isNew ? '新建失败案例' : '编辑 #' + l.number) + '</h3>' +
        '<div class="form-row"><label>标题</label><input id="lTitle" value="' + esc(l.title || '') + '"></div>' +
        '<div class="form-row"><label>根因 (cause)</label><textarea id="lCause" rows="3">' + esc(l.cause || '') + '</textarea></div>' +
        '<div class="form-row"><label>解法 (solution)</label><textarea id="lSolution" rows="3">' + esc(l.solution || '') + '</textarea></div>' +
        '<div class="form-row"><label>预防 (prevention)</label><textarea id="lPrevention" rows="2">' + esc(l.prevention || '') + '</textarea></div>' +
        '<div class="form-row"><label>标签（逗号分隔）</label><input id="lTags" value="' + esc((l.tags || []).join(',')) + '"></div>' +
        '<div class="actions">' +
          (isNew ? '' : '<button class="ghost" id="lToggle">' + (l.state === 'open' ? '关闭' : '重新打开') + '</button>') +
          '<button class="ghost" id="lCancel">取消</button>' +
          '<button id="lSave">保存</button></div></div></div>';
      document.getElementById('modal').innerHTML = html;
      document.getElementById('lCancel').onclick = closeModal;
      document.getElementById('lSave').onclick = function () {
        var payload = {
          title: document.getElementById('lTitle').value.trim(),
          cause: document.getElementById('lCause').value,
          solution: document.getElementById('lSolution').value,
          prevention: document.getElementById('lPrevention').value,
          tags: document.getElementById('lTags').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        };
        var req = isNew ? api('POST', '/lessons', payload) : api('PATCH', '/lessons/' + number, payload);
        req.then(function (r) { if (r.ok) { closeModal(); loadLessons(); } else alert(r.error); });
      };
      if (!isNew) document.getElementById('lToggle').onclick = function () {
        api('PATCH', '/lessons/' + number, { state: l.state === 'open' ? 'closed' : 'open' }).then(function (r) {
          if (r.ok) { closeModal(); loadLessons(); } else alert(r.error); }
        );
      };
    });
  }

  function closeModal() { document.getElementById('modal').innerHTML = ''; }

  function initTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('.hg-tab'), function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === state.tab);
    });
  }

  function initFilters() {
    var sel = document.getElementById('typeFilter');
    Object.keys(TYPE_LABELS).forEach(function (k) {
      var o = document.createElement('option'); o.value = k; o.textContent = TYPE_LABELS[k]; sel.appendChild(o);
    });
    if (state.type) sel.value = state.type;
    sel.onchange = function () { state.type = sel.value; pushUrl(); if (state.tab === 'tasks') loadTasks(); };
    var search = document.getElementById('search');
    search.value = state.q;
    search.oninput = function (e) { state.q = e.target.value.trim(); pushUrl(); if (state.task) selectTask(state.task); };
    document.getElementById('refresh').onclick = function () { loadList(); if (state.task) selectTask(state.task); };
  }

  function initPlaybackControls() {
    document.getElementById('playBtn').onclick = togglePlay;
    document.getElementById('nextBtn').onclick = stepNext;
    document.getElementById('prevBtn').onclick = stepPrev;
    document.getElementById('progress').oninput = function (e) { stopPlayback(); setHighlight(Number(e.target.value)); };
  }

  function bindTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('.hg-tab'), function (t) {
      t.onclick = function () {
        state.tab = t.getAttribute('data-tab');
        pushUrl(); initTabs(); loadList();
      };
    });
  }

  api('GET', '/stats').then(function (d) {
    if (d && d.ok) {
      document.getElementById('stat').textContent = '任务 ' + (d.tasks||0) + ' · 事件 ' + (d.events||0) +
        ' · Open Issues ' + (d.openIssues||0) + ' / Closed ' + (d.closedIssues||0) + (d.enabled ? '' : ' · 已禁用');
    }
  });
  bindTabs(); initTabs(); initFilters(); initPlaybackControls(); loadList();
  if (state.task) selectTask(state.task);
}

function renderPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Hesigit · 结构化日志与任务回放</title>
<link rel="stylesheet" href="/css/theme.css" />
<link rel="stylesheet" href="/css/standalone-nav.css" />
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    font-family: var(--font-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
    background: var(--bg-primary, #fff);
    color: var(--text-primary, #222);
    font-size: 13px;
  }
  .hg-wrap { flex: 1; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .hg-header {
    display: flex; align-items: center; gap: 10px; padding: 12px 16px 10px;
    border-bottom: 1px solid var(--border-color, #e3e3e3); flex-shrink: 0;
  }
  .hg-title { font-size: 16px; font-weight: 600; }
  .hg-desc { font-size: 12px; color: var(--text-secondary, #888); margin-top: 2px; }
  .hg-header .filters { margin-left: auto; display: flex; gap: 6px; align-items: center; }
  .filter-label { font-size: 11px; color: var(--text-secondary, #888); margin-right: -2px; }
  .hg-tabs {
    display: flex; gap: 6px; padding: 8px 16px;
    border-bottom: 1px solid var(--border-color, #e3e3e3); flex-shrink: 0;
  }
  .hg-tab {
    padding: 4px 12px; border-radius: 14px; border: 1px solid var(--border-default, #ccc);
    background: transparent; color: var(--text-secondary, #666); font-size: 12px;
    cursor: pointer; transition: all 0.15s; white-space: nowrap;
  }
  .hg-tab:hover { background: var(--bg-hover, #f3f6ff); color: var(--text-primary, #222); }
  .hg-tab.active { background: var(--accent, #4f7cff); color: #fff; border-color: var(--accent, #4f7cff); font-weight: 600; }
  select, input[type=text], textarea {
    background: var(--bg-surface, #fff); color: var(--text-primary, #222);
    border: 1px solid var(--border-color, #ccc); border-radius: 6px; padding: 5px 8px; font-size: 12px;
    font-family: inherit;
  }
  textarea { resize: vertical; }
  button, .btn {
    display: inline-flex; align-items: center; gap: 4px;
    background: var(--accent, #4f7cff); color: var(--text-on-accent, #fff);
    border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 12px;
  }
  button.ghost, .btn.ghost { background: transparent; color: var(--text-secondary, #666); border: 1px solid var(--border-color, #ccc); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  main.hg-main { flex: 1; display: grid; grid-template-columns: 240px 1fr 320px; min-height: 0; }
  .sidebar { border-right: 1px solid var(--border-color, #e3e3e3); display: flex; flex-direction: column; overflow: hidden; }
  .list { flex: 1; overflow-y: auto; }
  .task, .issue, .label, .milestone {
    padding: 6px 10px; border-bottom: 1px solid var(--border-subtle, #eee); cursor: pointer;
  }
  .task:hover, .issue:hover, .label:hover, .milestone:hover, .task.selected, .issue.selected { background: var(--bg-hover, #f3f6ff); }
  .task.active { background: var(--bg-active, #e9f0ff); }
  .task .id, .issue .title { font-weight: 600; font-family: ui-monospace, monospace; font-size: 12px; }
  .issue .title { font-family: inherit; }
  .task .meta, .issue .meta { color: var(--text-secondary, #888); font-size: 11px; margin-top: 2px; line-height: 1.45; }
  .badge { display: inline-block; padding: 1px 7px; border-radius: 10px; font-size: 10px; margin-right: 4px;
    background: var(--bg-inset, #eef); color: var(--text-secondary, #555); border: 1px solid var(--border-subtle,#ddd); }
  .badge.state-closed { background: #8250df; color: #fff; border-color: #8250df; }
  .badge.state-open { background: #1a7f37; color: #fff; border-color: #1a7f37; }
  .badge.label { color: #fff; }
  .replay { display: flex; flex-direction: column; overflow: hidden; border-right: 1px solid var(--border-color, #e3e3e3); }
  .replay-head { padding: 9px 14px; border-bottom: 1px solid var(--border-color, #e3e3e3); background: var(--bg-elevated, #f7f7f8); }
  .replay-body { flex: 1; overflow-y: auto; padding: 10px 14px; }
  .empty { color: var(--text-secondary, #999); padding: 30px; text-align: center; font-size: 12px; }
  .empty-icon { font-size: 28px; line-height: 1; margin-bottom: 8px; color: var(--text-tertiary, #bbb); }
  .timeline { position: relative; padding-left: 20px; }
  .timeline::before { content: ""; position: absolute; left: 5px; top: 4px; bottom: 4px; width: 2px; background: var(--border-color, #ddd); }
  .ev { position: relative; margin-bottom: 5px; border-radius: 6px; padding: 2px 4px; }
  .ev::before {
    content: ""; position: absolute; left: -17px; top: 6px; width: 9px; height: 9px; border-radius: 50%;
    background: var(--accent, #4f7cff); border: 2px solid var(--bg-primary, #fff);
  }
  .ev.error::before { background: #e5484d; }
  .ev.warn::before { background: #f5a623; }
  .ev.ok::before { background: #2e9e5b; }
  .ev.selected { background: var(--bg-active, #e9f0ff); }
  .ev.playing { outline: 2px dashed var(--accent, #4f7cff); outline-offset: 2px; }
  .ev .head { display: flex; gap: 7px; align-items: center; cursor: pointer; padding: 3px 0; }
  .ev .t { font-family: ui-monospace, monospace; font-size: 11px; color: var(--text-secondary,#888); min-width: 56px; }
  .ev .ty { font-weight: 600; }
  .ev .summary { color: var(--text-secondary, #666); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
  .err-flag { color: #e5484d; font-weight: 600; }
  .controls {
    display: flex; align-items: center; gap: 8px; padding: 7px 12px;
    border-top: 1px solid var(--border-color, #e3e3e3); background: var(--bg-elevated, #f7f7f8);
  }
  .controls input[type=range] { flex: 1; }
  .detail { display: flex; flex-direction: column; overflow: hidden; background: var(--bg-elevated, #f7f7f8); }
  .detail-head { padding: 9px 14px; border-bottom: 1px solid var(--border-color, #e3e3e3); font-weight: 600; display:flex; align-items:center; gap:8px; }
  .detail-body { flex: 1; overflow-y: auto; padding: 10px 14px; }
  .dhead { font-weight: 600; margin: 12px 0 5px; font-size: 12px; color: var(--text-secondary,#666); }
  .dhead:first-child { margin-top: 0; }
  .kv { display: flex; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--border-subtle,#eee); font-size: 12px; }
  .kv .k { color: var(--text-secondary,#888); min-width: 54px; flex-shrink: 0; }
  .kv .v { flex: 1; word-break: break-word; }
  .payload { white-space: pre-wrap; word-break: break-word; font-size: 12px; background: var(--bg-surface,#fafafa); border: 1px solid var(--border-subtle,#eee); border-radius: 6px; padding: 8px 10px; }
  .modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 10; display: flex; justify-content: center; align-items: center; }
  .modal { background: var(--bg-primary, #fff); border: 1px solid var(--border-color, #ccc); border-radius: 8px; width: 520px; max-width: 90vw; max-height: 90vh; overflow: auto; padding: 16px; }
  .modal h3 { margin-top: 0; }
  .form-row { margin-bottom: 10px; }
  .form-row label { display: block; font-weight: 600; margin-bottom: 4px; font-size: 12px; }
  .form-row input, .form-row textarea, .form-row select { width: 100%; }
  .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; }
  .hidden { display: none !important; }
  footer { position: fixed; bottom: 8px; right: 12px; color: var(--text-tertiary,#aaa); font-size: 11px; z-index: 6; }
</style>
</head>
<body class="sa-page">
<nav class="sa-nav">
  <a class="sa-nav-back" href="/" onclick="event.preventDefault(); location.href='/';">&larr; 返回主应用</a>
  <span class="sa-nav-title">Hesigit</span>
  <span class="sa-nav-subtitle">结构化日志 · 任务回放</span>
  <span class="sa-nav-spacer"></span>
  <span class="sa-nav-status">本地</span>
</nav>
<div class="hg-wrap">
  <div class="hg-header">
    <div>
      <div class="hg-title">Hesigit</div>
      <div class="hg-desc">结构化日志 · 任务回放 · Issue / Label / Milestone / Lesson 管理</div>
    </div>
    <div class="filters">
      <label for="typeFilter" class="filter-label">类型</label>
      <select id="typeFilter" title="按事件类型过滤"><option value="">全部</option></select>
      <input type="text" id="search" placeholder="搜索 taskId / payload…" title="回车筛选当前列表" />
      <button class="ghost" id="refresh" title="刷新列表">↻ 刷新</button>
    </div>
  </div>
  <div class="hg-tabs" id="tabs">
    <div class="hg-tab active" data-tab="tasks">任务</div>
    <div class="hg-tab" data-tab="issues">Issues</div>
    <div class="hg-tab" data-tab="lessons">Lessons</div>
    <div class="hg-tab" data-tab="labels">Labels</div>
    <div class="hg-tab" data-tab="milestones">Milestones</div>
  </div>
  <main class="hg-main">
    <div class="sidebar">
      <div class="list" id="list"><div class="empty"><div class="empty-icon">◌</div>加载中…</div></div>
    </div>
    <div class="replay" id="replay">
      <div class="replay-head" id="replayHead"><div class="empty">从左侧选择一个任务查看回放</div></div>
      <div class="replay-body" id="replayBody"></div>
      <div class="controls hidden" id="controls">
        <button id="playBtn">▶ 播放</button>
        <button class="ghost" id="prevBtn">⏮ 上一步</button>
        <button class="ghost" id="nextBtn">下一步 ⏭</button>
        <select id="speed"><option value="1">1x</option><option value="2">2x</option><option value="4">4x</option></select>
        <input type="range" id="progress" min="0" max="0" value="0" />
        <span id="playStat"></span>
      </div>
    </div>
    <div class="detail" id="detail">
      <div class="detail-head">详情</div>
      <div class="detail-body" id="detailBody"><div class="empty">点击中间时间轴的事件查看详情</div></div>
    </div>
  </main>
  <footer id="stat"></footer>
</div>
<div id="modal"></div>
<script>
(${browserApp.toString()})(${JSON.stringify(TYPE_LABELS)});
</script>
</body>
</html>`;
}

module.exports = { renderPage, TYPE_LABELS };
