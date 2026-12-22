// KB-Bridge 白标 Web UI（原生 ESM，无框架、无构建）。
// 拉取品牌配置换肤，调用本地 /api/search 检索，渲染带出处的命中结果。

const $ = (id) => document.getElementById(id);

async function applyBrand() {
  try {
    const brand = await (await fetch('/brand.json')).json();
    if (brand.name) $('brand-name').textContent = brand.name;
    if (brand.sub) $('brand-sub').textContent = brand.sub;
    if (brand.logo) $('brand-logo').textContent = brand.logo;
    if (brand.primaryColor) {
      document.documentElement.style.setProperty('--primary', brand.primaryColor);
      document.documentElement.style.setProperty('--primary-soft', `${brand.primaryColor  }22`);
    }
    if (brand.footer) $('footer-text').textContent = brand.footer;
    if (brand.disclaimer) $('disclaimer').textContent = brand.disclaimer;
    if (brand.supportEmail) {
      const s = $('footer-text');
      s.textContent += ` · 支持：${brand.supportEmail}`;
    }
    document.title = `${brand.name || '知识库桥'} · KB-Bridge`;
  } catch {
    /* 用默认品牌 */
  }
}

async function loadStatus() {
  try {
    const st = await (await fetch('/api/status')).json();
    const packs = (st.packs || []).map((p) => p.id).join(', ') || '无';
    $('status').textContent = `文档 ${st.docs || 0} · 包 ${packs}`;
    renderPackList(st);
  } catch {
    $('status').textContent = '状态不可用';
    $('pack-list').innerHTML = '<li class="loading">状态不可用</li>';
  }
}

function renderPackList(st) {
  const ul = $('pack-list');
  const packs = st.packs || [];
  if (!packs.length) {
    ul.innerHTML = '<li class="loading">暂无已加载知识包</li>';
  } else {
    ul.innerHTML = packs
      .map((p) => {
        const scale = p.scale ? `<span class="p-scale">${escapeHtml(p.scale)}</span>` : '';
        const ind = p.industry ? `<span class="p-ind">${escapeHtml(p.industry)}</span>` : '';
        const ver = p.version ? `<span class="p-ver">v${escapeHtml(p.version)}</span>` : '';
        return `<li><span class="p-name">${escapeHtml(p.name || p.id)}</span>${scale}${ind}${ver}</li>`;
      })
      .join('');
  }
  $('doc-count').textContent = `共 ${st.docs || 0} 篇文档已建索引`;
}

function renderResults(hits) {
  const box = $('results');
  box.innerHTML = '';
  if (!hits || !hits.length) {
    box.innerHTML =
      '<div class="empty">未检索到相关内容。试试换个说法，或确认知识包已加载。</div>';
    return;
  }
  for (const h of hits) {
    const card = document.createElement('div');
    card.className = 'card';
    const meta = `<div class="meta">
      <span class="tag">${h.packName || h.packId || '知识库'}</span>
      ${h.scale ? `<span class="tag">${h.scale}</span>` : ''}
      <span>score ${h.score}</span>
    </div>`;
    const src = h.source || {};
    const srcPath = src.path ? `${src.path}${src.chunkIdx != null ? ` #${  src.chunkIdx}` : ''}` : (h.ref || '');
    const sources = `<div class="sources">
      <div class="src-title">出处</div>
      <span class="chip" title="${srcPath}">${srcPath}</span>
    </div>`;
    card.innerHTML = `<h3>${escapeHtml(h.title)}</h3>${meta}<div class="text">${escapeHtml(h.text)}</div>${sources}`;
    box.appendChild(card);
  }
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showGuide() {
  $('results').innerHTML = '';
  $('guide').style.display = 'block';
}

async function onSearch(e) {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q) {
    showGuide();
    return;
  }
  $('guide').style.display = 'none';
  $('results').innerHTML = '<div class="empty">检索中…</div>';
  try {
    const res = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, topK: 5 }),
    });
    const data = await res.json();
    renderResults(data.hits);
  } catch (err) {
    $('results').innerHTML = `<div class="err">检索失败：${escapeHtml(err.message)}</div>`;
  }
}

function wireExamples() {
  document.querySelectorAll('#example-queries .ex-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('q').value = btn.textContent;
      onSearch({ preventDefault() {} });
    });
  });
}

window.addEventListener('DOMContentLoaded', () => {
  applyBrand();
  loadStatus();
  $('search-form').addEventListener('submit', onSearch);
  wireExamples();
});
