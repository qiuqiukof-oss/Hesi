// 文档编辑器（P0 基础版 + P1/P2 Obsidian 增强 + WYSIWYG Live Preview）：
// 默认「所见即所得」单面板（点段落直接编辑，Markdown 源无损）；可切「源码」
// 模式（左编辑/右预览，Ctrl+Shift+M）；反向链接、#标签、[[wikilink]] 可点击。
import { renderMarkdown } from '/lib/md-render.js';
import { parseBlocks, renderBlock, fullText } from '/lib/doc-blocks.js';

const id = location.pathname.split('/').pop();
const editor = document.getElementById('editor');
const preview = document.getElementById('preview');
const docEditor = document.getElementById('doc-editor');
const modeToggle = document.getElementById('mode-toggle');
const titleEl = document.getElementById('title');
const toast = document.getElementById('toast');
const backlinksEl = document.getElementById('backlinks');
const tagsEl = document.getElementById('tags');
const rtToggle = document.getElementById('realtime-toggle');
const rtStatus = document.getElementById('realtime-status');
const historyBtn = document.getElementById('history');
const historyPanel = document.getElementById('history-panel');

const RT_CHANNEL = 'doc:' + id;
let realtimeOn = false;
let lastSavedContent = '';
let blocks = [];        // WYSIWYG 块数组（parseBlocks 产物，serialize 无损还原）
let editingIndex = -1;  // 当前处于编辑态的块下标（-1 = 无）
let mode = 'wysiwyg';   // 'wysiwyg' | 'source'

const nodeNameMap = {}; // 名称(小写) -> nodeId，用于 wikilink 跳转

function showToast(m) {
  toast.textContent = m;
  toast.classList.add('show');
  setTimeout(function () { toast.classList.remove('show'); }, 2000);
}

function render() {
  // 源码模式：左编辑右预览
  preview.innerHTML = renderMarkdown(editor.value || '');
  processWikiLinks(preview);
}

// WYSIWYG 模式：整篇渲染为块列表（点段落直接编辑，Markdown 源无损）
function renderWysiwyg() {
  docEditor.innerHTML = blocks.map(function (b, i) {
    return '<div class="doc-block" data-i="' + i + '">' + renderBlock(b) + '</div>';
  }).join('');
  processWikiLinks(docEditor);
}

// 把容器里的 [[名称]] 转成可点击链接（找不到则标红）。
// 先临时隐藏 <pre>/<code> 代码块，避免代码里的 [[..]] 被误转成链接。
function processWikiLinks(container) {
  const placeholders = [];
  let html = container.innerHTML;
  html = html.replace(/<(pre|code)[^>]*>[\s\S]*?<\/\1>/gi, function (m) {
    placeholders.push(m);
    return '\u0000WSKIP' + (placeholders.length - 1) + '\u0000';
  });
  html = html.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, function (_, name, alias) {
    const key = name.trim().toLowerCase();
    const label = (alias || name).trim();
    const tid = nodeNameMap[key];
    if (tid) return '<a href="/doc/' + tid + '" class="wikilink">' + label + '</a>';
    return '<span class="wikilink-missing" title="未找到文档：' + name.trim() + '">' + label + '</span>';
  });
  html = html.replace(/\u0000WSKIP(\d+)\u0000/g, function (_, i) { return placeholders[+i]; });
  container.innerHTML = html;
}

// ── 块级编辑（Obsidian Live Preview 交互）──
// 点击非交互元素（a/input/button 除外）的块 → 该块原位变 textarea 编辑源码；
// 失焦/Ctrl+Enter 保存回写，Esc 还原；编辑只改单块 raw，序列化即原文。
function startEditBlock(i) {
  if (editingIndex !== -1) endEditBlock(editingIndex);
  const blk = docEditor.querySelector('.doc-block[data-i="' + i + '"]');
  if (!blk) return;
  const ta = document.createElement('textarea');
  ta.className = 'doc-block-edit';
  ta.value = blocks[i].raw;
  ta.spellcheck = false;
  ta.placeholder = '在此编辑…（失焦保存，Esc 还原）';
  blk.innerHTML = '';
  blk.appendChild(ta);
  editingIndex = i;
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.addEventListener('blur', function () { endEditBlock(i); });
  ta.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); ta.blur(); }
    else if (e.key === 'Escape') { ta.value = blocks[i].raw; ta.blur(); }
  });
}

function endEditBlock(i) {
  if (editingIndex !== i) return;
  const blk = docEditor.querySelector('.doc-block[data-i="' + i + '"]');
  const ta = blk && blk.querySelector('textarea.doc-block-edit');
  if (ta) blocks[i].raw = ta.value;
  editingIndex = -1;
  renderWysiwyg();
}

docEditor.addEventListener('click', function (e) {
  // 链接/checkbox/按钮等交互元素交给浏览器（wikilink 跳转、链接新开），不进编辑
  if (e.target.closest('a, input, button')) return;
  if (mode !== 'wysiwyg') return;
  const blk = e.target.closest('.doc-block');
  if (blk) { startEditBlock(parseInt(blk.dataset.i, 10)); return; }
  // 点击空白处：在末尾追加一个空块并进入编辑（新文档/文末继续写）
  if (!blocks.length || blocks[blocks.length - 1].type !== 'blank') blocks.push({ type: 'blank', raw: '' });
  const idx = blocks.length - 1;
  renderWysiwyg();
  startEditBlock(idx);
});

function renderBacklinks(back) {
  if (!back || !back.length) {
    backlinksEl.innerHTML = '<p class="empty">暂无</p>';
    return;
  }
  backlinksEl.innerHTML = '';
  back.forEach(function (b) {
    const a = document.createElement('a');
    a.className = 'meta-link';
    a.href = '/doc/' + b.sourceId;
    a.textContent = '↩ ' + b.sourceName;
    a.title = b.raw;
    backlinksEl.appendChild(a);
  });
}

function renderTags(tags) {
  if (!tags || !tags.length) {
    tagsEl.innerHTML = '<p class="empty">暂无 #标签</p>';
    return;
  }
  tagsEl.innerHTML = '';
  tags.forEach(function (t) {
    const s = document.createElement('span');
    s.className = 'tag-chip';
    s.textContent = '#' + t;
    tagsEl.appendChild(s);
  });
}

async function refreshMeta() {
  try {
    const links = await (await fetch('/api/workspace-nodes/' + id + '/links')).json();
    renderBacklinks(links.links && links.links.back);
    const tg = await (await fetch('/api/workspace-nodes/' + id + '/tags')).json();
    renderTags(tg.tags);
  } catch { /* 元数据非关键，失败不阻塞编辑 */ }
}

// 重新拉取全量节点，刷新 wikilink 名称映射（工作区可能在其他页重命名/新建了文档）
async function refreshNameMap() {
  try {
    const all = await (await fetch('/api/workspace-nodes')).json();
    (all.nodes || []).forEach(function (n) { nodeNameMap[n.name.toLowerCase()] = n.id; });
  } catch { /* 非关键，失败保持旧映射 */ }
}

// 当前编辑器全文（保存/实时协作比较用；WYSIWYG = 块序列化，源码 = textarea）
function getContent() {
  return mode === 'wysiwyg' ? fullText(blocks) : editor.value;
}

let currentBaseVersion = null; // 乐观锁：当前文档版本，保存时回传服务端校验

async function load() {
  try {
    const d = await (await fetch('/api/workspace-nodes/' + id)).json();
    if (d.node) titleEl.textContent = d.node.name;
    currentBaseVersion = d.node ? (d.node.version || 1) : null;
    const cd = await (await fetch('/api/workspace-nodes/' + id + '/content')).json();
    const content = cd.content || '';
    if (mode === 'wysiwyg') {
      blocks = parseBlocks(content);
      renderWysiwyg();
    } else {
      editor.value = content;
      render();
    }
    lastSavedContent = content;
    // 构建 wikilink 名称映射；构建完必须再渲染一次，
    // 否则首次打开时所有 [[链接]] 都显示为「未找到」（红字 missing 态）。
    const all = await (await fetch('/api/workspace-nodes')).json();
    (all.nodes || []).forEach(function (n) { nodeNameMap[n.name.toLowerCase()] = n.id; });
    if (mode === 'wysiwyg') renderWysiwyg(); else render();
    await refreshMeta();
    // 若节点此前已开启实时协作，自动订阅
    if (d.node && d.node.realtime) setRealtime(true, false);
  } catch (e) {
    showToast('加载失败：' + e.message);
  }
}

// ── 模式切换（所见即所得 ↔ 源码；Ctrl+Shift+M / ?mode=source 直达）──
function setModeUI(m) {
  mode = m;
  document.body.classList.toggle('source-mode', m === 'source');
  modeToggle.textContent = m === 'wysiwyg' ? '源码' : '所见即所得';
}

function toggleMode() {
  if (editingIndex !== -1) endEditBlock(editingIndex);
  if (mode === 'wysiwyg') {
    editor.value = fullText(blocks);
    setModeUI('source');
    render();
  } else {
    blocks = parseBlocks(editor.value || lastSavedContent);
    setModeUI('wysiwyg');
    renderWysiwyg();
  }
  try { localStorage.setItem('hesi_doc_mode', mode); } catch { /* 私密模式忽略 */ }
}

// 初始模式：?mode=source 优先，其次 localStorage 记忆，默认所见即所得
(function initMode() {
  const qm = (location.search.match(/[?&]mode=([^&]+)/) || [])[1];
  let m = 'wysiwyg';
  if (qm === 'source') m = 'source';
  else {
    try { if (localStorage.getItem('hesi_doc_mode') === 'source') m = 'source'; } catch { /* ignore */ }
  }
  setModeUI(m);
})();
modeToggle.onclick = toggleMode;
document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
    e.preventDefault();
    toggleMode();
  }
});

// 输入防抖：大文档不每 keystroke 全量重渲染 markdown
let renderTimer = null;
editor.addEventListener('input', function () {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 200);
});

function setRealtime(on, persist = true) {
  realtimeOn = on;
  if (on) {
    if (window.Wsync) window.Wsync.subscribe(RT_CHANNEL, onRemoteUpdate);
    rtStatus.textContent = '● 实时开启';
    rtStatus.className = 'rt-status on';
    rtToggle.textContent = '关闭实时';
  } else {
    if (window.Wsync) window.Wsync.unsubscribe(RT_CHANNEL);
    rtStatus.textContent = '● 实时关闭';
    rtStatus.className = 'rt-status off';
    rtToggle.textContent = '实时协作';
  }
  if (persist) {
    fetch('/api/workspace-nodes/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ realtime: on }),
    }).catch(function () {});
  }
}

// 收到其他端的更新：last-write-wins。若有本地未保存改动则提示手动刷新，避免覆盖。
function onRemoteUpdate() {
  fetch('/api/workspace-nodes/' + id + '/content')
    .then(function (r) { return r.json(); })
    .then(function (cd) {
      const serverContent = cd.content || '';
      // 正在编辑某个块：不打断（本地输入优先，稍后手动刷新）
      if (mode === 'wysiwyg' && editingIndex !== -1) {
        showToast('⚠ 文档已被其他人更新（你正在编辑中，保存时可看到最新版）');
        return;
      }
      if (getContent() === lastSavedContent) {
        if (mode === 'wysiwyg') {
          blocks = parseBlocks(serverContent);
          renderWysiwyg();
        } else {
          editor.value = serverContent;
          render();
        }
        lastSavedContent = serverContent;
        showToast('已同步其他人的改动 ✓');
      } else {
        showToast('⚠ 文档已被其他人更新，但你有未保存改动，请先保存或刷新');
      }
    })
    .catch(function () {});
}

rtToggle.onclick = function () {
  if (realtimeOn) { setRealtime(false); return; }
  if (confirm('启用实时协作？其他打开此文档的人将实时看到你的改动（本机多标签/多设备间生效）。')) {
    setRealtime(true);
  }
};

document.getElementById('save').onclick = async function () {
  const content = getContent();
  const r = await fetch('/api/workspace-nodes/' + id + '/content', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: content, baseVersion: currentBaseVersion }),
  });
  if (r.status === 409) {
    if (confirm('文档已被他人修改。是否放弃本地修改、加载最新版本？')) {
      await load();
    }
    return;
  }
  lastSavedContent = content;
  if (r.ok) { try { const d = await r.json(); if (d && d.version) currentBaseVersion = d.version; } catch {} }
  showToast('已保存');
  await refreshMeta();
  await refreshNameMap();
  if (mode === 'wysiwyg') renderWysiwyg(); else render();
  // 广播由服务端 REST 写后统一发出（routes/workspace-nodes.js），前端不再自行 publish
};

// ── P2 · 版本历史 / 回滚（服务端写前自动快照，保留最近 20 版）──
function toggleHistory() {
  if (historyPanel.style.display !== 'none') {
    historyPanel.style.display = 'none';
    historyBtn.textContent = '历史';
    return;
  }
  fetch('/api/workspace-nodes/' + id + '/versions')
    .then(function (r) { return r.json(); })
    .then(function (d) {
      historyPanel.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'hist-head';
      head.textContent = '历史版本（' + (d.versions || []).length + '）— 点击版本可回滚';
      historyPanel.appendChild(head);
      if (!(d.versions || []).length) {
        const empty = document.createElement('div');
        empty.className = 'hist-empty';
        empty.textContent = '暂无历史版本（保存过内容后自动生成快照）';
        historyPanel.appendChild(empty);
      }
      (d.versions || []).slice().reverse().forEach(function (v) {
        const item = document.createElement('div');
        item.className = 'hist-item';
        const t = document.createElement('span');
        t.className = 'hist-time';
        t.textContent = new Date(v.ts).toLocaleString();
        const p = document.createElement('span');
        p.className = 'hist-preview';
        p.textContent = v.preview || '（空内容）';
        item.appendChild(t);
        item.appendChild(p);
        item.onclick = function () {
          if (!confirm('回滚到 ' + new Date(v.ts).toLocaleString() + ' 的版本？\n当前内容会被覆盖（可再次回滚恢复）。')) return;
          fetch('/api/workspace-nodes/' + id + '/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ts: v.ts }),
          }).then(function (r) { return r.json(); })
            .then(function (r2) {
              if (r2.ok) {
                showToast('已回滚 ✓');
                toggleHistory();
                onRemoteUpdate(); // 拉取回滚后的内容
              } else {
                showToast('回滚失败：' + (r2.error || '未知错误'));
              }
            });
        };
        historyPanel.appendChild(item);
      });
      historyPanel.style.display = 'block';
      historyBtn.textContent = '收起';
    })
    .catch(function (e) { showToast('加载历史失败：' + e.message); });
}

if (historyBtn) historyBtn.onclick = toggleHistory;

load();
