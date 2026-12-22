/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// 多维表格前端（P1）：grid 视图 + 字段管理 + 语义搜索 + NL 智能体。
// 自包含经典脚本（不进 bundle），仅依赖 REST API。
(function () {
  'use strict';

  const state = { table: null, searchResults: null, rtChannel: null, rtOn: false, sort: null, filter: null, selected: {}, view: 'grid', kanbanField: null, calendarField: null, calendarMonth: null };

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
      children.forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    }
    return n;
  }

  function api(method, url, body) {
    const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) { return r.json(); });
  }

  function fieldVal(table, rec, field) {
    const v = rec.fields ? rec.fields[field.id] : undefined;
    return v == null ? '' : v;
  }

  // ── 排序 / 筛选 / 多选（P1：前端内存做，小表场景）──
  // 列头点击循环：不排序 → 升序 → 降序 → 不排序
  function cycleSort(fieldId) {
    if (!state.sort || state.sort.fieldId !== fieldId) state.sort = { fieldId: fieldId, dir: 'asc' };
    else if (state.sort.dir === 'asc') state.sort.dir = 'desc';
    else state.sort = null;
    renderTable();
  }

  // 应用筛选 + 排序后的可见记录（不修改原数组）
  function visibleRecords(t) {
    let recs = t.records || [];
    if (state.filter && state.filter.fieldId) {
      const fid = state.filter.fieldId;
      const q = String(state.filter.value || '').toLowerCase();
      recs = recs.filter(function (r) {
        const v = r.fields ? r.fields[fid] : undefined;
        const s = Array.isArray(v) ? v.join(',') : (v == null ? '' : String(v));
        return s.toLowerCase().indexOf(q) >= 0;
      });
    }
    if (state.sort && state.sort.fieldId) {
      const fid = state.sort.fieldId;
      const dir = state.sort.dir === 'desc' ? -1 : 1;
      recs = recs.slice().sort(function (a, b) {
        const va = a.fields ? a.fields[fid] : undefined;
        const vb = b.fields ? b.fields[fid] : undefined;
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
        const sa = Array.isArray(va) ? va.join(',') : (va == null ? '' : String(va));
        const sb = Array.isArray(vb) ? vb.join(',') : (vb == null ? '' : String(vb));
        return sa.localeCompare(sb, 'zh-Hans-CN') * dir;
      });
    }
    return recs;
  }

  function selectedCount() {
    return Object.keys(state.selected).length;
  }

  function batchDelete() {
    const ids = Object.keys(state.selected);
    if (!ids.length) return;
    if (!confirm('确认删除选中的 ' + ids.length + ' 行？')) return;
    api('POST', '/api/tables/' + state.table.id + '/records/batch-delete', { recordIds: ids }).then(function (r) {
      if (r.ok) {
        state.selected = {};
        state.table.records = state.table.records.filter(function (x) { return ids.indexOf(x.id) < 0; });
        renderTable();
      } else alert(r.error || '批量删除失败');
    });
  }

  function batchSet() {
    const ids = Object.keys(state.selected);
    if (!ids.length) return;
    const firstField = (state.table.fields || [])[0];
    const name = prompt('批量设置的字段名：', firstField ? firstField.name : '');
    if (!name) return;
    const value = prompt('批量设置「' + name + '」的值：', '');
    if (value == null) return;
    const fields = {};
    fields[name] = value;
    api('POST', '/api/tables/' + state.table.id + '/records/batch-update', { recordIds: ids, fields: fields }).then(function (r) {
      if (r.ok) {
        state.selected = {};
        openTable(state.table.id); // 服务端广播也会触发其他端重拉；本端直接重拉最即时
      } else alert(r.error || '批量设置失败');
    });
  }

  // ── 侧边栏：表列表 ──
  function loadTables() {
    api('GET', '/api/tables').then(function (r) {
      const list = document.getElementById('table-list');
      list.innerHTML = '';
      if (!(r.tables || []).length) {
        list.innerHTML = '<div class="tbl-empty-sidebar">暂无表格，点击右上角「新建表格」创建。</div>';
        return;
      }
      (r.tables || []).forEach(function (t) {
        const item = el('div', {
          class: 'tbl-item' + (state.table && state.table.id === t.id ? ' active' : ''),
          onclick: function () { openTable(t.id); },
        }, [
          el('span', { class: 'tbl-item-name', text: t.name }),
          el('span', { class: 'tbl-item-meta', text: (t.recordCount || 0) + ' 行' }),
        ]);
        // 删除入口：服务端一直有 DELETE /api/tables/:id，但侧栏从未给出口，
        // 导致"表建了就删不掉"。stopPropagation 防止顺带触发 openTable。
        item.appendChild(el('button', {
          class: 'tbl-item-del', title: '删除表格', text: '×',
          onclick: function (ev) { ev.stopPropagation(); deleteTable(t); },
        }));
        list.appendChild(item);
      });
    });
  }

  // ── 删除表（整表，含全部记录）──
  function deleteTable(t) {
    const rows = t.recordCount || 0;
    if (!confirm('确认删除表格「' + t.name + '」？\n\n'
      + (rows ? '表内 ' + rows + ' 行数据会一并删除，' : '')
      + '此操作不可撤销。')) return;
    api('DELETE', '/api/tables/' + t.id).then(function (r) {
      if (!r || r.ok === false) { alert((r && r.error) || '删除失败'); return; }
      // 删的是当前打开的表 → 清空主区，回到空态，否则会停留在已不存在的表上
      if (state.table && state.table.id === t.id) {
        state.table = null;
        state.searchResults = null;
        renderTable();
      }
      loadTables();
    }).catch(function (e) { alert('删除失败：' + e.message); });
  }

  // ── 打开表 ──
  function openTable(id) {
    api('GET', '/api/tables/' + id).then(function (r) {
      if (!r.ok) { alert(r.error || '打开失败'); return; }
      state.table = r.table;
      state.searchResults = null;
      // 实时协作是表格的默认行为（多人协作硬需求）：首次打开自动开启；
      // 仅当用户显式关闭（工作区节点 realtime === false）才不开。
      api('GET', '/api/workspace-nodes/by-ref/' + encodeURIComponent(r.table.id)).then(function (nr) {
        const disabled = nr.node && nr.node.realtime === false;
        if (!disabled && !state.rtOn) setTableRealtime(true, false);
      }).catch(function () {});
      renderTable();
      loadTables();
    });
  }

  // ── 实时协作（P4）──
  function resolveRtChannel() {
    if (state.table && window.Wsync) return 'table:' + state.table.id;
    return null;
  }
  function onTableRemoteUpdate() {
    // 正在编辑单元格（input/select/textarea）则不打断重载，避免本地输入丢失
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return;
    if (!state.table) return;
    // 轻量重拉当前表（服务端广播的变更以 REST 为准），不重复查工作区节点/表列表
    api('GET', '/api/tables/' + state.table.id).then(function (r) {
      if (r.ok && state.table) {
        state.table = r.table;
        state.searchResults = null; // 记录可能已变，旧搜索结果作废
        renderTable();
      }
    });
  }
  // 取得（或按需登记）该表对应的工作区节点 id，用于持久 realtime 开关
  function ensureRealtimeNode() {
    if (!state.table) return Promise.resolve(null);
    return api('GET', '/api/workspace-nodes/by-ref/' + encodeURIComponent(state.table.id))
      .then(function (nr) { return nr.node ? nr.node.id : null; })
      .catch(function () { return null; })
      .then(function (id) {
        if (id) return id;
        // 不存在则登记：把已有 Bitable 纳入工作区，使其可被实时协作
        return api('POST', '/api/workspace-nodes/register', { ref: state.table.id, kind: 'table', name: state.table.name })
          .then(function (r) { return r.node ? r.node.id : null; })
          .catch(function () { return null; });
      });
  }
  function setTableRealtime(on, persist) {
    state.rtOn = on;
    state.rtChannel = resolveRtChannel();
    if (!state.rtChannel) return;
    if (on) {
      if (window.Wsync) window.Wsync.subscribe(state.rtChannel, onTableRemoteUpdate);
    } else if (window.Wsync) {
      window.Wsync.unsubscribe(state.rtChannel);
    }
    renderTable();
    if (persist !== false) {
      ensureRealtimeNode().then(function (nid) {
        if (nid) api('PUT', '/api/workspace-nodes/' + nid, { realtime: on });
      }).catch(function () {});
    }
  }

  function newTable() {
    const name = prompt('表格名称：', '新建表格');
    if (!name) return;
    api('POST', '/api/tables', { name: name }).then(function (r) {
      if (r.ok) { openTable(r.table.id); }
      else alert(r.error || '创建失败');
    });
  }

  // ── 渲染主区 ──
  function renderTable() {
    const t = state.table;
    const main = document.getElementById('tbl-main');
    main.innerHTML = '';
    if (!t) {
      main.appendChild(el('div', { class: 'tbl-empty' }, [
        el('div', { text: '从左侧选择表格，或点击右上角「新建表格」。' }),
        el('div', { class: 'tbl-empty-sub', text: '多维表格支持文本、数字、单选、多选、日期、复选框、附件等字段类型，并可通过语义搜索和 AI 助手查询记录。' }),
      ]));
      return;
    }
    const headChildren = [
      el('div', { class: 'tbl-title', text: t.name }),
      el('button', { class: 'btn', text: '+ 加字段', onclick: addFieldPrompt }),
      el('button', { class: 'btn', text: '+ 加一行', onclick: addRow }),
    ];
    const selN = selectedCount();
    if (selN) {
      headChildren.push(el('button', { class: 'btn danger', text: '删除 ' + selN + ' 行', onclick: batchDelete }));
      headChildren.push(el('button', { class: 'btn', text: '批量设置', onclick: batchSet }));
    }
    headChildren.push(el('span', { class: 'rt-dot ' + (state.rtOn ? 'on' : 'off'), text: state.rtOn ? '● 实时' : '○ 实时关' }));
    headChildren.push(el('button', { class: 'btn-ghost', text: state.rtOn ? '关闭实时' : '实时协作', onclick: function () {
      if (state.rtOn) setTableRealtime(false);
      else if (confirm('启用实时协作？其他打开此表格的人将实时看到你的改动。')) setTableRealtime(true);
    } }));
    main.appendChild(el('div', { class: 'tbl-head' }, headChildren));
    main.appendChild(el('div', { class: 'tbl-hint-bar', text: '提示：点击列头排序（升/降/取消），勾选行后可批量删除/设置；点击「+ 加字段」定义列类型，点击单元格直接编辑。' }));

    // 搜索框
    const searchInput = el('input', { class: 'tbl-search', placeholder: '语义搜索本表…', onkeydown: function (e) { if (e.key === 'Enter') doSearch(this.value); } });
    main.appendChild(el('div', { class: 'tbl-search-row' }, [
      searchInput,
      el('button', { class: 'btn', text: '搜索', onclick: function () { doSearch(searchInput.value); } }),
    ]));

    // 单字段筛选条（模糊匹配当前表字段值）
    const fFields = t.fields || [];
    if (fFields.length) {
      const fsel = el('select');
      fsel.appendChild(el('option', { value: '', text: '筛选字段…' }));
      fFields.forEach(function (f) { fsel.appendChild(el('option', { value: f.id, text: f.name, selected: state.filter && state.filter.fieldId === f.id })); });
      if (state.filter) fsel.value = state.filter.fieldId;
      const fin = el('input', { class: 'tbl-filter-input', placeholder: '筛选值（模糊匹配）…', value: state.filter ? state.filter.value : '' });
      main.appendChild(el('div', { class: 'tbl-filter-row' }, [
        fsel,
        fin,
        el('button', { class: 'btn', text: '筛选', onclick: function () {
          if (!fsel.value) { state.filter = null; }
          else state.filter = { fieldId: fsel.value, value: fin.value };
          renderTable();
        } }),
        el('button', { class: 'btn-ghost', text: '清除', onclick: function () { state.filter = null; renderTable(); } }),
      ]));
    }

    // 视图标签：网格 / 看板 / 日历（共享同一份 t.views 数据层）
    const viewTabs = el('div', { class: 'tbl-views' });
    [['grid', '网格'], ['kanban', '看板'], ['calendar', '日历']].forEach(function (vt) {
      viewTabs.appendChild(el('span', {
        class: 'view-tab' + (state.view === vt[0] ? ' active' : ''),
        text: vt[1],
        onclick: function () { state.view = vt[0]; renderTable(); },
      }));
    });
    main.appendChild(viewTabs);

    if (state.view === 'kanban') main.appendChild(renderKanban(t));
    else if (state.view === 'calendar') main.appendChild(renderCalendar(t));
    else main.appendChild(renderGrid(t));
    main.appendChild(renderAgent(t));
    if (state.searchResults) main.appendChild(renderSearchResults(state.searchResults));
  }

  function renderGrid(t) {
    const fields = t.fields || [];
    const wrap = el('div', { class: 'tbl-grid-wrap' });
    const table = el('table', { class: 'tbl-grid' });
    const thead = el('thead');
    const htr = el('tr');
    // 全选 checkbox（作用于当前筛选/排序后的可见行）
    const selectAll = el('input', { type: 'checkbox' });
    const vis = visibleRecords(t);
    const visAllSelected = vis.length > 0 && vis.every(function (r) { return !!state.selected[r.id]; });
    selectAll.checked = visAllSelected;
    selectAll.addEventListener('change', function () {
      if (this.checked) vis.forEach(function (r) { state.selected[r.id] = true; });
      else vis.forEach(function (r) { delete state.selected[r.id]; });
      renderTable();
    });
    htr.appendChild(el('th', { class: 'row-check' }, [selectAll]));
    htr.appendChild(el('th', { text: '#' }));
    fields.forEach(function (f) {
      const th = el('th', { class: 'sortable', title: '点击排序（升/降/取消）', onclick: function () { cycleSort(f.id); } }, [
        el('span', { text: f.name }),
        el('span', { class: 'fld-type', text: f.type }),
      ]);
      if (state.sort && state.sort.fieldId === f.id) {
        th.appendChild(el('span', { class: 'sort-ind', text: state.sort.dir === 'asc' ? ' ▲' : ' ▼' }));
      }
      htr.appendChild(th);
    });
    htr.appendChild(el('th', { text: '操作' }));
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = el('tbody');
    vis.forEach(function (rec, idx) {
      const tr = el('tr', { class: state.selected[rec.id] ? 'row-selected' : '' });
      const ck = el('input', { type: 'checkbox' });
      ck.checked = !!state.selected[rec.id];
      ck.addEventListener('change', function () {
        if (this.checked) state.selected[rec.id] = true;
        else delete state.selected[rec.id];
        renderTable(); // 更新行高亮与批量按钮计数
      });
      tr.appendChild(el('td', { class: 'row-check' }, [ck]));
      tr.appendChild(el('td', { class: 'row-idx', text: String(idx + 1) }));
      fields.forEach(function (f) {
        tr.appendChild(renderCell(t, rec, f));
      });
      const op = el('td', { class: 'row-op' }, [
        el('button', { class: 'btn-mini danger', text: '删', onclick: function () { deleteRow(t.id, rec.id); } }),
      ]);
      tr.appendChild(op);
      tbody.appendChild(tr);
    });
    if (!vis.length) {
      tbody.appendChild(el('tr', {}, [el('td', { class: 'tbl-empty-row', colspan: String(fields.length + 3), text: state.filter ? '没有符合筛选条件的记录' : '暂无记录，点击「+ 加一行」添加。' })]));
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderCell(t, rec, f) {
    const val = fieldVal(t, rec, f);
    const cell = el('td');
    let input;
    if (f.type === 'checkbox') {
      input = el('input', { type: 'checkbox' });
      input.checked = Boolean(val);
      input.addEventListener('change', function () { saveCell(rec.id, f, input.checked); });
    } else if (f.type === 'singleSelect' && f.options && f.options.length) {
      input = el('select');
      f.options.forEach(function (o) { input.appendChild(el('option', { value: o, text: o })); });
      input.value = val;
      input.addEventListener('change', function () { saveCell(rec.id, f, input.value); });
    } else if (f.type === 'multiSelect') {
      input = el('input', { type: 'text', value: Array.isArray(val) ? val.join(', ') : '' });
      input.addEventListener('change', function () {
        saveCell(rec.id, f, input.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean));
      });
    } else if (f.type === 'number') {
      input = el('input', { type: 'number', value: val === '' ? '' : val });
      input.addEventListener('change', function () { saveCell(rec.id, f, input.value === '' ? '' : Number(input.value)); });
    } else if (f.type === 'date') {
      input = el('input', { type: 'date', value: val });
      input.addEventListener('change', function () { saveCell(rec.id, f, input.value); });
    } else if (f.type === 'attachment') {
      // P2 · 附件字段：选择文件 → POST /api/upload → 回填 {url,name}
      const wrap = el('div', { class: 'attach-cell' });
      const cur = (val && typeof val === 'object' && val.url) ? val : null;
      if (cur) {
        wrap.appendChild(el('a', { class: 'attach-link', href: cur.url, target: '_blank', rel: 'noopener', text: cur.name || cur.url }));
      }
      const btn = el('button', { class: 'btn-mini', text: cur ? '换文件' : '上传' });
      const fileInput = el('input', { type: 'file', style: 'display:none' });
      btn.onclick = function () { fileInput.click(); };
      fileInput.addEventListener('change', function () {
        const file = this.files && this.files[0];
        if (!file) return;
        const fd = new FormData();
        fd.append('files', file);
        fetch('/api/upload', { method: 'POST', body: fd })
          .then(function (r) { return r.json(); })
          .then(function (u) {
            if (u.success && u.files && u.files[0]) {
              const f = u.files[0];
              saveCell(rec.id, f, { url: f.url, name: f.name });
            } else alert(u.error || '上传失败');
          })
          .catch(function (e) { alert('上传失败：' + e.message); });
        this.value = '';
      });
      wrap.appendChild(btn);
      wrap.appendChild(fileInput);
      cell.appendChild(wrap);
      return cell;
    } else {
      input = el('input', { type: 'text', value: (typeof val === 'object' ? (val.url || '') : val) });
      input.addEventListener('change', function () { saveCell(rec.id, f, input.value); });
    }
    cell.appendChild(input);
    return cell;
  }

  function saveCell(recId, f, value) {
    const payload = {};
    payload[f.name] = value;
    const rec = state.table && state.table.records.find(function (x) { return x.id === recId; });
    const baseVersion = rec ? rec.version : undefined;
    api('PUT', '/api/tables/' + state.table.id + '/records/' + recId, { fields: payload, baseVersion: baseVersion }).then(function (r) {
      if (r.ok && state.table) {
        const rec2 = state.table.records.find(function (x) { return x.id === recId; });
        if (rec2) { rec2.fields[f.id] = value; if (r.record && r.record.version != null) rec2.version = r.record.version; }
        // 广播由服务端 REST 写后统一发出（见 routes/tables.js publishTable），前端不再自行 publish
      } else if (r.conflict) {
        alert('该记录已被他人修改，已为你刷新为最新版本，请重新编辑。');
        openTable(state.table.id);
      } else if (!r.ok) alert(r.error || '保存失败');
    });
  }

  function deleteRow(tableId, recId) {
    if (!confirm('确认删除该行？')) return;
    api('DELETE', '/api/tables/' + tableId + '/records/' + recId).then(function (r) {
      if (r.ok) {
        state.table.records = state.table.records.filter(function (x) { return x.id !== recId; });
        renderTable();
      } else alert(r.error || '删除失败');
    });
  }

  function addRow() {
    const t = state.table;
    if (!t) return;
    api('POST', '/api/tables/' + t.id + '/records', { fields: {} }).then(function (r) {
      if (r.ok) { t.records.push(r.record); renderTable(); }
      else alert(r.error || '添加失败');
    });
  }

  function addFieldPrompt() {
    const name = prompt('字段名：', '字段' + ((state.table.fields || []).length + 1));
    if (!name) return;
    const types = ['text', 'longText', 'number', 'singleSelect', 'multiSelect', 'date', 'checkbox', 'attachment'];
    let type = prompt('类型（' + types.join(' / ') + '）：', 'text');
    if (!type || types.indexOf(type) < 0) type = 'text';
    let options = [];
    if (type === 'singleSelect' || type === 'multiSelect') {
      const optStr = prompt('可选值（逗号分隔，可空）：', '');
      if (optStr) options = optStr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    }
    const fields = (state.table.fields || []).map(function (f) { return { id: f.id, name: f.name, type: f.type, options: f.options }; });
    fields.push({ name: name, type: type, options: options });
    api('PUT', '/api/tables/' + state.table.id, { fields: fields }).then(function (r) {
      if (r.ok) { state.table = r.table; renderTable(); }
      else alert(r.error || '字段保存失败');
    });
  }

  function doSearch(q) {
    if (!q) return;
    api('GET', '/api/tables/' + state.table.id + '/search?q=' + encodeURIComponent(q)).then(function (r) {
      state.searchResults = r.ok ? r.results : [];
      renderTable();
    });
  }

  function renderSearchResults(results) {
    const box = el('div', { class: 'tbl-search-results' });
    box.appendChild(el('div', { class: 'sub-title', text: '搜索结果（' + (results ? results.length : 0) + '）' }));
    (results || []).forEach(function (item) {
      const rec = item.record;
      const desc = (state.table.fields || []).map(function (f) {
        const v = rec.fields ? rec.fields[f.id] : undefined;
        return f.name + ': ' + (Array.isArray(v) ? v.join(',') : (v == null ? '' : String(typeof v === 'object' ? v.url : v)));
      }).join('  |  ');
      box.appendChild(el('div', { class: 'search-item' }, [
        el('span', { text: desc }),
        el('span', { class: 'score', text: 'score ' + item.score.toFixed(2) }),
      ]));
    });
    return box;
  }

  // ── 看板视图（按单选字段分组 + 拖拽改值）──
  function renderKanban(t) {
    const wrap = el('div', { class: 'tbl-kanban' });
    const sFields = (t.fields || []).filter(function (f) { return f.type === 'singleSelect' && f.options && f.options.length; });
    if (!sFields.length) {
      wrap.appendChild(el('div', { class: 'tbl-view-hint', text: '看板视图需要一个「单选」字段作为分组依据。请切到「网格」视图，用「+ 加字段」添加一个含选项的单选字段后即可使用看板。' }));
      return wrap;
    }
    const gf = (state.kanbanField && sFields.some(function (f) { return f.id === state.kanbanField; })) ? state.kanbanField : sFields[0].id;
    const gField = sFields.find(function (f) { return f.id === gf; });
    state.kanbanField = gf;
    const sel = el('select', { class: 'view-field-sel' });
    sFields.forEach(function (f) { sel.appendChild(el('option', { value: f.id, text: f.name, selected: f.id === gf })); });
    sel.addEventListener('change', function () { state.kanbanField = sel.value; renderTable(); });
    wrap.appendChild(el('div', { class: 'view-field-row' }, [el('span', { class: 'view-field-label', text: '分组字段：' }), sel]));

    const cols = gField.options.concat(['__none__']);
    const board = el('div', { class: 'kanban-board' });
    const DND = { recId: null };
    cols.forEach(function (opt) {
      const colVal = opt === '__none__' ? null : opt;
      const recs = (t.records || []).filter(function (r) {
        const v = r.fields ? r.fields[gf] : undefined;
        return colVal === null ? (v == null || v === '' || gField.options.indexOf(v) < 0) : v === colVal;
      });
      const col = el('div', { class: 'kanban-col' });
      col.appendChild(el('div', { class: 'kanban-col-head' }, [
        el('span', { class: 'kanban-col-name', text: opt === '__none__' ? '未分类' : opt }),
        el('span', { class: 'kanban-col-count', text: String(recs.length) }),
      ]));
      const body = el('div', { class: 'kanban-col-body' });
      recs.forEach(function (r) { body.appendChild(renderKanbanCard(t, r, gField, DND)); });
      col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('drop'); });
      col.addEventListener('dragleave', function () { col.classList.remove('drop'); });
      col.addEventListener('drop', function (e) {
        e.preventDefault(); col.classList.remove('drop');
        const recId = DND.recId; DND.recId = null;
        if (recId) setRecordField(t, recId, gField, colVal);
      });
      col.appendChild(body);
      board.appendChild(col);
    });
    wrap.appendChild(board);
    return wrap;
  }

  function renderKanbanCard(t, r, gField, DND) {
    const card = el('div', { class: 'kanban-card', draggable: 'true' });
    const titleField = (t.fields || []).find(function (f) { return f.type === 'text' || f.type === 'longText'; }) || (t.fields || [])[0];
    const title = titleField ? fieldVal(t, r, titleField) : '';
    card.appendChild(el('div', { class: 'kanban-card-title', text: title ? String(title) : '(未命名)' }));
    const metaFields = (t.fields || []).filter(function (f) { return f.id !== gField.id; }).slice(0, 3);
    metaFields.forEach(function (f) {
      const v = fieldVal(t, r, f);
      if (v == null || v === '') return;
      const vs = Array.isArray(v) ? v.join(', ') : (typeof v === 'object' ? (v.url || '') : String(v));
      card.appendChild(el('div', { class: 'kanban-card-meta' }, [el('span', { class: 'k-meta-k', text: f.name + '：' }), el('span', { class: 'k-meta-v', text: vs })]));
    });
    card.addEventListener('dragstart', function (e) { DND.recId = r.id; e.dataTransfer.setData('text/plain', r.id); card.classList.add('dragging'); });
    card.addEventListener('dragend', function () { card.classList.remove('dragging'); });
    return card;
  }

  function setRecordField(t, recId, field, value) {
    const payload = {};
    payload[field.name] = value;
    const rec = (t && t.records) ? t.records.find(function (x) { return x.id === recId; }) : null;
    const baseVersion = rec ? rec.version : undefined;
    api('PUT', '/api/tables/' + t.id + '/records/' + recId, { fields: payload, baseVersion: baseVersion }).then(function (r) {
      if (r.ok && state.table) {
        const rec2 = state.table.records.find(function (x) { return x.id === recId; });
        if (rec2) { rec2.fields[field.id] = value; if (r.record && r.record.version != null) rec2.version = r.record.version; }
        renderTable();
      } else if (r.conflict) {
        alert('该记录已被他人修改，已为你刷新为最新版本，请重新编辑。');
        openTable(state.table.id);
      } else if (!r.ok) alert(r.error || '更新失败');
    });
  }

  // ── 日历视图（按日期字段排月历）──
  function renderCalendar(t) {
    const wrap = el('div', { class: 'tbl-calendar' });
    const dFields = (t.fields || []).filter(function (f) { return f.type === 'date'; });
    if (!dFields.length) {
      wrap.appendChild(el('div', { class: 'tbl-view-hint', text: '日历视图需要一个「日期」字段。请切到「网格」视图，用「+ 加字段」添加一个日期字段后即可使用日历。' }));
      return wrap;
    }
    const df = (state.calendarField && dFields.some(function (f) { return f.id === state.calendarField; })) ? state.calendarField : dFields[0].id;
    state.calendarField = df;
    const sel = el('select', { class: 'view-field-sel' });
    dFields.forEach(function (f) { sel.appendChild(el('option', { value: f.id, text: f.name, selected: f.id === df })); });
    sel.addEventListener('change', function () { state.calendarField = sel.value; renderTable(); });

    const now = state.calendarMonth ? new Date(state.calendarMonth) : new Date();
    const y = now.getFullYear(), m = now.getMonth();
    const navRow = el('div', { class: 'view-field-row' }, [
      el('span', { class: 'view-field-label', text: '日期字段：' }), sel,
      el('button', { class: 'btn-ghost', text: '‹', onclick: function () { state.calendarMonth = new Date(y, m - 1, 1); renderTable(); } }),
      el('span', { class: 'cal-month-label', text: y + '年' + (m + 1) + '月' }),
      el('button', { class: 'btn-ghost', text: '›', onclick: function () { state.calendarMonth = new Date(y, m + 1, 1); renderTable(); } }),
      el('button', { class: 'btn-ghost', text: '今天', onclick: function () { state.calendarMonth = new Date(); renderTable(); } }),
    ]);
    wrap.appendChild(navRow);

    const byDay = {};
    (t.records || []).forEach(function (r) {
      const v = r.fields ? r.fields[df] : undefined;
      if (!v) return;
      (byDay[v] = byDay[v] || []).push(r);
    });

    const grid = el('div', { class: 'cal-grid' });
    ['一', '二', '三', '四', '五', '六', '日'].forEach(function (w) {
      grid.appendChild(el('div', { class: 'cal-dow', text: w }));
    });
    const startDow = (new Date(y, m, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < startDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    const todayNow = new Date();
    const todayStr = `${todayNow.getFullYear()}-${String(todayNow.getMonth() + 1).padStart(2, '0')}-${String(todayNow.getDate()).padStart(2, '0')}`;
    cells.forEach(function (d) {
      if (d == null) { grid.appendChild(el('div', { class: 'cal-cell empty' })); return; }
      const mm = String(m + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      const dateStr = y + '-' + mm + '-' + dd;
      const cell = el('div', { class: 'cal-cell' + (dateStr === todayStr ? ' today' : '') });
      cell.appendChild(el('div', { class: 'cal-daynum', text: String(d) }));
      const list = el('div', { class: 'cal-day-list' });
      (byDay[dateStr] || []).forEach(function (r) {
        const titleField = (t.fields || []).find(function (f) { return f.type === 'text' || f.type === 'longText'; }) || (t.fields || [])[0];
        const title = titleField ? fieldVal(t, r, titleField) : '';
        list.appendChild(el('div', { class: 'cal-event', text: title ? String(title) : '(未命名)' }));
      });
      cell.appendChild(list);
      grid.appendChild(cell);
    });
    wrap.appendChild(grid);
    return wrap;
  }

  // ── NL 智能体面板 ──
  function renderAgent(t) {
    const box = el('div', { class: 'tbl-agent' });
    box.appendChild(el('div', { class: 'sub-title', text: 'AI 助手（自然语言加行 / 查询）' }));
    const log = el('div', { class: 'agent-log', id: 'agent-log' });
    const input = el('input', {
      class: 'agent-input',
      placeholder: '例如：加一条 任务=写周报 状态=进行中 截止=2026-08-10',
      onkeydown: function (e) { if (e.key === 'Enter') send.click(); }
    });
    const send = el('button', { class: 'btn', text: '发送', onclick: function () {
      const msg = input.value.trim();
      if (!msg) return;
      input.value = '';
      appendAgent(log, '你', msg);
      api('POST', '/api/tables/' + t.id + '/agent', { message: msg }).then(function (r) {
        if (r.needApproval) {
          // 破坏性结构变更（建表/改删字段）→ 确认后带一次性 token 重放；取消则放弃
          if (!confirm(r.preview + '\n\n确认执行该操作？')) {
            appendAgent(log, 'AI', '已取消该操作');
            return;
          }
          api('POST', '/api/tables/' + t.id + '/agent', { approvalToken: r.approvalToken }).then(function (r2) {
            if (r2.ok && r2.action === 'create_table' && r2.table) {
              appendAgent(log, 'AI', '已新建表格：' + r2.table.name);
              openTable(r2.table.id);
            } else if (r2.ok) {
              appendAgent(log, 'AI', '已执行：' + r2.action + ' ✓');
              openTable(t.id);
            } else {
              appendAgentError(log, 'AI', '⚠ ' + (r2.error || '执行失败'));
            }
          });
          return;
        }
        if (r.ok && r.action === 'add') {
          state.table.records.push(r.record);
          appendAgent(log, 'AI', '已添加一行 ✓');
          renderTable();
        } else if (r.ok && r.action === 'query') {
          const lines = (r.results || []).map(function (it) {
            return (t.fields || []).map(function (f) {
              const v = it.record.fields ? it.record.fields[f.id] : undefined;
              return f.name + '=' + (Array.isArray(v) ? v.join(',') : (v == null ? '' : String(typeof v === 'object' ? v.url : v)));
            }).join(' ');
          });
          appendAgent(log, 'AI', '查询到 ' + (r.results || []).length + ' 条：\n' + (lines.join('\n') || '（无）'));
        } else {
          const showLink = r.needLLM || /调用失败|未配置|provider/i.test(String(r.error || ''));
          appendAgentError(log, 'AI', '⚠ ' + (r.error || '失败') + (r.needLLM ? '（请先在设置页配置 LLM）' : ''), showLink);
        }
      });
    } });
    box.appendChild(log);
    box.appendChild(el('div', { class: 'agent-input-row' }, [input, send]));
    return box;
  }

  function appendAgent(log, who, text) {
    log.appendChild(el('div', { class: 'agent-msg' }, [
      el('span', { class: 'agent-who', text: who + '：' }),
      el('span', { class: 'agent-text', text: text }),
    ]));
    log.scrollTop = log.scrollHeight;
  }

  function appendAgentError(log, who, text, needLLM) {
    const line = el('span', { class: 'agent-text', text: text });
    const children = [el('span', { class: 'agent-who', text: who + '：' }), line];
    if (needLLM) {
      const link = el('a', {
        href: '/llm-providers.html',
        target: '_blank',
        rel: 'noopener',
        text: '前往模型服务 →',
      });
      link.style.color = 'var(--accent, #6366f1)';
      link.style.textDecoration = 'underline';
      children.push(document.createTextNode(' \u00a0'));
      children.push(link);
    }
    log.appendChild(el('div', { class: 'agent-msg' }, children));
    log.scrollTop = log.scrollHeight;
  }

  // ── 启动 ──
  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('btn-new-table').addEventListener('click', newTable);
    loadTables();
    // deep-link：/tables?id=<tableId> 直达指定表格（工作区表格卡片打开时带上）
    const m = location.search.match(/[?&]id=([^&]+)/);
    if (m) openTable(decodeURIComponent(m[1]));
  });
})();
