// 结构化幻灯片编辑器（P5）：标题 + 要点块 + 模板（default / title-only / section）。
// 数据存于 deck 节点的 JSON（复用 /api/workspace-nodes/:id/content，存纯 JSON 文本）。
// 导出 PPTX 走 /api/workspace-nodes/:id/export-pptx（服务端零依赖 OOXML 打包）。
const id = location.pathname.split('/').pop();
const titleEl = document.getElementById('deck-title');
const slidesEl = document.getElementById('slides');
const previewPane = document.getElementById('preview-pane');
const toast = document.getElementById('toast');

const TEMPLATES = [
  { v: 'default', label: '标题＋要点' },
  { v: 'title-only', label: '仅标题' },
  { v: 'section', label: '章节页' },
];

let deck = { title: '', slides: [] };

function showToast(m) {
  toast.textContent = m;
  toast.classList.add('show');
  setTimeout(function () { toast.classList.remove('show'); }, 2000);
}

function api(method, url, body) {
  const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  return fetch(url, opts).then(function (r) { return r.json(); });
}

function renderSlides() {
  slidesEl.innerHTML = '';
  deck.slides.forEach(function (s, i) {
    const wrap = document.createElement('div');
    wrap.className = 'slide-edit';
    wrap.innerHTML =
      // eslint-disable-next-line hesi/no-unsafe-html -- i 为索引数值，TEMPLATES 为配置注册表(s.template/t.v/t.label 均开发者定义)，无用户输入
      '<div class="slide-edit-head"><span class="slide-idx">#' + (i + 1) + '</span>' +
      '<select class="tpl">' + TEMPLATES.map(function (t) {
        return '<option value="' + t.v + '"' + (s.template === t.v ? ' selected' : '') + '>' + t.label + '</option>';
      }).join('') + '</select>' +
      '<span class="slide-move"><button class="up">↑</button><button class="down">↓</button></span>' +
      '<button class="del">删除</button></div>' +
      '<input class="s-title" placeholder="幻灯片标题" />' +
      '<textarea class="s-bullets" placeholder="要点，每行一条"></textarea>';

    wrap.querySelector('.s-title').value = s.title || '';
    wrap.querySelector('.s-bullets').value = (s.bullets || []).join('\n');

    wrap.querySelector('.s-title').addEventListener('input', function (e) { s.title = e.target.value; });
    wrap.querySelector('.s-bullets').addEventListener('input', function (e) {
      s.bullets = e.target.value.split('\n').map(function (x) { return x.replace(/\r/g, ''); });
    });
    wrap.querySelector('.tpl').addEventListener('change', function (e) { s.template = e.target.value; });
    wrap.querySelector('.del').addEventListener('click', function () {
      if (confirm('删除这张幻灯片？')) { deck.slides.splice(i, 1); renderSlides(); }
    });
    wrap.querySelector('.up').addEventListener('click', function () {
      if (i > 0) { const t = deck.slides[i - 1]; deck.slides[i - 1] = deck.slides[i]; deck.slides[i] = t; renderSlides(); }
    });
    wrap.querySelector('.down').addEventListener('click', function () {
      if (i < deck.slides.length - 1) { const t = deck.slides[i + 1]; deck.slides[i + 1] = deck.slides[i]; deck.slides[i] = t; renderSlides(); }
    });
    slidesEl.appendChild(wrap);
  });
}

function renderPreview() {
  if (!deck.slides.length) {
    previewPane.innerHTML = '<div class="preview-hint">暂无幻灯片</div>';
    return;
  }
  previewPane.innerHTML = '';
  deck.slides.forEach(function (s) {
    const slide = document.createElement('div');
    slide.className = 'pv-slide tpl-' + (s.template || 'default');
    const t = document.createElement('div');
    t.className = 'pv-title';
    t.textContent = s.title || '（无标题）';
    slide.appendChild(t);
    if (s.template !== 'title-only' && s.template !== 'section') {
      const ul = document.createElement('ul');
      ul.className = 'pv-bullets';
      (s.bullets || []).forEach(function (b) {
        if (!b.trim()) return;
        const li = document.createElement('li');
        li.textContent = b;
        ul.appendChild(li);
      });
      slide.appendChild(ul);
    }
    previewPane.appendChild(slide);
  });
}

async function load() {
  try {
    const d = await (await fetch('/api/workspace-nodes/' + id)).json();
    if (d.node) titleEl.value = d.node.name;
    const cd = await (await fetch('/api/workspace-nodes/' + id + '/content')).json();
    let parsed = { title: d.node ? d.node.name : '', slides: [] };
    try { parsed = JSON.parse(cd.content || '{}'); } catch { /* 容错 */ }
    deck = { title: parsed.title || (d.node ? d.node.name : ''), slides: parsed.slides || [] };
    titleEl.value = deck.title;
    renderSlides();
  } catch (e) {
    showToast('加载失败：' + e.message);
  }
}

document.getElementById('add-slide').onclick = function () {
  deck.slides.push({ title: '', bullets: [], template: 'default' });
  renderSlides();
};

document.getElementById('preview-btn').onclick = renderPreview;

document.getElementById('save').onclick = async function () {
  deck.title = titleEl.value;
  const ok = await api('PUT', '/api/workspace-nodes/' + id + '/content', { content: JSON.stringify(deck) });
  showToast(ok.ok ? '已保存' : '保存失败');
};

document.getElementById('export-btn').onclick = async function () {
  deck.title = titleEl.value;
  // 先落盘再导出，保证 WYSIWYG：未点「保存」的编辑也要进入导出的 PPTX。
  try {
    await api('PUT', '/api/workspace-nodes/' + id + '/content', { content: JSON.stringify(deck) });
  } catch { /* 落盘失败也继续尝试导出（用服务端已有内容） */ }
  window.open('/api/workspace-nodes/' + id + '/export-pptx', '_blank');
};

load();
