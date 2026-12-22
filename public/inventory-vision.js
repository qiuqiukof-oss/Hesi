/*
  Copyright (c) 2026 qiuqiukof-oss
  Licensed under the MIT License. See LICENSE for details.
*/

// ============================================================
// Inventory Vision — 视觉档案/识别/盘点/上传建档前端交互（v0.8.0 增量）
// 与 public/inventory.html 同全局作用域（复用 S / api / esc / compressImage / $）。
// 能力探测式：AI 识别按钮常显；识别失败按四类（不支持/未命中/超时/其它）友好报错。
// v0.8.0 增量：上传图片建档向导（openUploadFilingDlg 入口：选图→AI识别→人工确认→挂图/新建建档）。
// ============================================================

/* global S, $, api, esc, fmtQty, compressImage, renderProducts, renderStockTable, loadImageBitmap, hasTransparency, canvasToBlob */

'use strict';

// ── 常量（对齐服务端） ──
const VIS_CONF_HIGH = 0.85;
const VIS_CONF_MEDIUM = 0.6;
const VIS_MAX_STOCKTAKE = 50;
const VIS_STOCKTAKE_CONCURRENCY = 3;
const VIS_DOC_TYPES = {
  purchase_receipt: '采购入库', sales_shipment: '销售出库',
  stocktake: '库存盘点', adjustment: '报损报溢', transfer: '仓库调拨',
  purchase_order: '采购订单', sales_order: '销售订单',
};

// v0.8.0 增量：上传图片建档向导常量
const VIS_MAX_FILING = 10;               // 单次张数上限（盘点核对仍为 50，语义区分：认货建档 vs 差异核对）
const FILING_TIP_KEY = 'hesi-inv-filing-tip-seen'; // 商品页首次轻提示（localStorage 一次性、可关闭）
const FILING_REDLINE = '识别结果必须人工确认；AI 只预填不自动写库/不过账；编码由人工填写。使用说明见知识库《Hesi 进销存使用说明》「商品图片与 AI 建档」章节。';

// 视觉识别独立弹层（不占用 #dlg-overlay，避免与商品弹窗/盘点弹窗互相覆盖）
let _visOverlay = null;

function visOverlay() {
  if (_visOverlay) return _visOverlay;
  _visOverlay = document.createElement('div');
  _visOverlay.className = 'vis-overlay hidden';
  _visOverlay.innerHTML = `
    <div class="vis-dialog">
      <div class="vis-dialog-head"><div class="vis-dialog-title" id="vis-title">AI 识别</div>
        <button class="vis-dialog-x" onclick="closeVisionDlg()">✕</button></div>
      <div class="vis-dialog-body" id="vis-body"></div>
      <div class="vis-dialog-foot" id="vis-foot"></div>
    </div>`;
  document.body.appendChild(_visOverlay);
  _visOverlay.addEventListener('click', (e) => { if (e.target === _visOverlay) closeVisionDlg(); });
  return _visOverlay;
}

function closeVisionDlg() { if (_visOverlay) _visOverlay.classList.add('hidden'); }

function visBusy(msg) {
  const ov = visOverlay();
  ov.classList.remove('hidden');
  $('vis-title').textContent = msg || '识别中…';
  $('vis-body').innerHTML = `<div class="vis-busy"><span class="vis-spinner"></span>${esc(msg || '识别中…')}</div>`;
  $('vis-foot').innerHTML = '';
}

function visError(msg) {
  const ov = visOverlay();
  ov.classList.remove('hidden');
  $('vis-title').textContent = 'AI 识别';
  $('vis-body').innerHTML = `<div style="padding:8px 2px;font-size:13px;color:#f87171">${esc(msg)}</div>`;
  $('vis-foot').innerHTML = '<button class="btn" onclick="closeVisionDlg()">关闭</button>';
}

/** 识别图上传（独立 fetch：multipart 不设 Content-Type）。 */
async function uploadVisionImage(blob, filename) {
  const fd = new FormData();
  fd.append('file', blob, filename || 'vision.jpg');
  const r = await fetch('/api/inventory/vision/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
  const d = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
  if (!d.ok) throw new Error(d.error || ('HTTP ' + r.status));
  return d.url;
}

/** 挑一张识别图：隐藏 file input（拍照/选图通用）。 */
function pickVisionFile() {
  return new Promise((resolve, reject) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      inp.remove();
      if (!f) { reject(new Error('未选择图片')); return; }
      resolve(f);
    };
    inp.click();
  });
}

/** 前端入口：识别按钮常显（拍照/选图 → 压缩 ≤768 → 上传 → 识别 → 候选卡片）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
async function aiIdentify() {
  let file;
  try { file = await pickVisionFile(); } catch { return; }
  visBusy('图片压缩中…');
  let blob, url;
  try {
    blob = await compressImage(file, 768);
    url = await uploadVisionImage(blob, 'identify.jpg');
  } catch (e) {
    visError('图片上传失败：' + e.message);
    return;
  }
  visBusy('识别中…（当前模型探测式调用）');
  try {
    const d = await api('/vision/identify', { method: 'POST', body: JSON.stringify({ imageUrl: url }) });
    renderCandidates(d);
  } catch (e) {
    visError(e.message);
  }
}

/** 候选卡片渲染（top-3 + 置信度色标 + 点选查档案/库存）。 */
function renderCandidates(data) {
  const ov = visOverlay();
  ov.classList.remove('hidden');
  const cands = (data && data.candidates) || [];
  _lastCandidates = cands;
  const probed = (data && data.probed) || null;
  const capLabel = probed
    ? `模型能力：${probed.model || '当前模型'}（${probed.status === 'ok' ? '支持视觉 ✔' : '不支持 ✖'}）`
    : '模型能力：未探测（实际调用时判定）';
  $('vis-title').textContent = '识别结果';
  $('vis-body').innerHTML = `
    <div class="vis-query">
      <img src="${esc(data && data.imageUrl ? data.imageUrl : '')}" alt="查询图" />
      <div class="vis-meta">${esc(capLabel)}<br />${esc((data && data.message) || '')}</div>
    </div>
    ${cands.length
      ? `<div class="vis-cands">${cands.map((c, i) => visCard(c, i)).join('')}</div>`
      : `<div class="muted" style="padding:10px 0">未命中档案或候选为空。可先到商品页建档并拍图生成 key_features 特征，再识别。</div>`}`;
  $('vis-foot').innerHTML = '<button class="btn" onclick="closeVisionDlg()">关闭</button>';
}

function visConfLevel(conf) {
  if (conf >= VIS_CONF_HIGH) return 'high';
  if (conf >= VIS_CONF_MEDIUM) return 'medium';
  return 'low';
}

function visCard(c, idx) {
  const level = c.level || visConfLevel(c.confidence);
  const label = level === 'high' ? '高' : level === 'medium' ? '中' : '低';
  const img = c.thumbUrl || c.imageUrl || '';
  return `<div class="vis-card">
    <img src="${esc(img)}" alt="" onerror="this.style.visibility='hidden'" />
    <div class="vis-name">${esc(c.name)}</div>
    <div class="vis-code">${esc(c.code)}${c.barcode ? ' · ' + esc(c.barcode) : ''}</div>
    <div class="vis-conf ${visConfLevel(c.confidence)}">置信度 ${(c.confidence * 100).toFixed(0)}%<span class="cf-badge ${visConfLevel(c.confidence)}">${label}</span></div>
    ${c.matchReason ? `<div class="muted" style="font-size:11px;margin-top:4px">${esc(c.matchReason)}</div>` : ''}
    <div style="margin-top:8px"><button class="btn small primary" onclick="pickVisionCandidate(${idx})">选它</button></div>
  </div>`;
}

// 保存最近一次识别结果（点选候选用）
let _lastCandidates = [];

/** 点选候选：展示档案（主图 + key_features + 各仓库存/合计）+ 建单草稿入口。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
function pickVisionCandidate(idx) {
  const c = _lastCandidates[idx];
  if (!c) return;
  const stockRows = Object.entries(c.stock || {});
  const whName = (wid) => (S.warehouses[wid] ? S.warehouses[wid].name : wid);
  $('vis-title').textContent = '商品档案';
  $('vis-body').innerHTML = `
    <div class="vis-picked">
      <div class="vis-picked-head">
        <img src="${esc(c.thumbUrl || c.imageUrl || '')}" alt="" onerror="this.style.visibility='hidden'" />
        <div>
          <div style="font-size:15px;font-weight:500">${esc(c.name)}</div>
          <div class="muted">${esc(c.code)}${c.barcode ? ' · ' + esc(c.barcode) : ''} · 置信度 ${(c.confidence * 100).toFixed(0)}%（${c.level === 'high' ? '高' : c.level === 'medium' ? '中' : '低'}）</div>
          ${c.imageCompared ? '' : '<div class="muted">（无缩略图，本次为文字比对降级）</div>'}
        </div>
      </div>
      <div class="vis-features"><b>特征：</b>${(c.keyFeatures && c.keyFeatures.length) ? c.keyFeatures.map(esc).join('；') : '（未设置，可到编辑商品里 AI 生成）'}</div>
      <div class="vis-stock" style="margin-top:6px"><b>库存：</b>${stockRows.length ? stockRows.map(([wid, qty]) => `${whName(wid)} ${qty}`).join(' · ') : '无'} · <b>合计</b> ${c.totalQty}</div>
    </div>
    <div class="muted" style="margin-top:10px;font-size:12px">AI 识别不自动挂图/不过账；下方建单仅创建草稿，过账需人工确认。</div>
    <div class="toolbar" style="margin-top:10px">
      <select id="vis-doc-type">${Object.entries(VIS_DOC_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <label class="muted" style="font-size:12px">数量</label>
      <input id="vis-doc-qty" type="number" min="0.01" step="1" value="1" style="width:90px;background:var(--bg-elevated,#26262a);border:1px solid var(--border-default,#38383a);color:var(--text-primary,#f5f5f7);padding:6px 8px;border-radius:8px" />
      <button class="btn primary" onclick="createVisionDraft()">🤖 建单据草稿</button>
    </div>`;
  $('vis-foot').innerHTML = '<button class="btn" onclick="closeVisionDlg()">关闭</button>';
  _lastPicked = c;
}

let _lastPicked = null;

/** 识别确认后建单草稿（复用服务端 createDocumentDraft：createdBy:'ai'、DRAFT、不过账）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
async function createVisionDraft() {
  const c = _lastPicked;
  if (!c) return;
  const type = $('vis-doc-type').value;
  const qty = Number($('vis-doc-qty').value);
  if (!(qty > 0)) { alert('数量必须大于 0'); return; }
  try {
    const d = await api('/vision/draft', {
      method: 'POST',
      body: JSON.stringify({
        type,
        items: [{ productId: c.productId, qty }],
        source: { source: 'vision_identify', productId: c.productId, confidence: c.confidence },
      }),
    });
    alert((d.message || '草稿已创建') + '（草稿需人工在进销存页面确认过账）');
    closeVisionDlg();
  } catch (e) {
    alert('建单失败：' + e.message);
  }
}

// ══════════ 特征生成（P0-2：AI 传图自动生成，人工确认写库） ══════════

/** 商品弹窗「AI 生成特征」：取当前弹窗主图 → POST /vision/features → 回填 textarea（不自动保存）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
async function genFeaturesForCurrent() {
  const p = S.dlg && S.dlg.product;
  const primary = p && ((p.images || []).find((i) => i.primary) || (p.images || [])[0]);
  if (!primary) { alert('请先上传商品图片（保存商品后拍照/选图上传），再生成特征'); return; }
  visBusy('AI 生成特征中…');
  try {
    const d = await api('/vision/features', { method: 'POST', body: JSON.stringify({ imageUrl: primary.url }) });
    if (!d.ok) { visError(d.error || '特征生成失败'); return; }
    const ta = $('f-features');
    if (ta) ta.value = (d.keyFeatures || []).join('\n');
    const srcEl = $('f-features-source');
    if (srcEl) {
      srcEl.value = JSON.stringify(d.source || {});
      srcEl.style.display = 'block';
    }
    const hint = $('f-features-hint');
    if (hint) hint.textContent = 'AI 生成于 ' + ((d.source && d.source.aiGeneratedAt) || '').slice(0, 19).replace('T', ' ') + '，可修改后保存';
    closeVisionDlg();
  } catch (e) {
    visError(e.message);
  }
}

// ══════════ 盘点批量核对（P1-2） ══════════

/** 库存页「📸 盘点拍照核对」入口：多图（≤50）→ 逐张压缩 ≤768 → 上传(并发3) → 识别 → 差异表。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
async function openStocktakeDlg() {
  const files = await pickVisionFiles(VIS_MAX_STOCKTAKE);
  if (!files || !files.length) return;
  const ov = visOverlay();
  ov.classList.remove('hidden');
  $('vis-title').textContent = '盘点批量核对';
  $('vis-body').innerHTML = `<div class="vis-busy"><span class="vis-spinner"></span>压缩并上传 ${files.length} 张图…</div>`;
  $('vis-foot').innerHTML = '';
  try {
    const urls = [];
    // 逐张压缩（并行 3）
    for (let i = 0; i < files.length; i += VIS_STOCKTAKE_CONCURRENCY) {
      const chunk = files.slice(i, i + VIS_STOCKTAKE_CONCURRENCY);
      const results = await Promise.all(chunk.map(async (f) => {
        const blob = await compressImage(f, 768);
        return uploadVisionImage(blob, 'stocktake.jpg');
      }));
      urls.push(...results);
    }
    $('vis-body').innerHTML = `<div class="vis-busy"><span class="vis-spinner"></span>AI 逐张识别中…（并发 3）</div>`;
    const d = await api('/vision/stocktake', { method: 'POST', body: JSON.stringify({ imageUrls: urls }) });
    renderStocktake(d);
  } catch (e) {
    visError('盘点识别失败：' + e.message);
  }
}

function pickVisionFiles(max, capture) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    if (capture) inp.setAttribute('capture', 'environment'); // 拍照入口：直接唤起后置摄像头
    inp.multiple = true;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = () => {
      const list = Array.from(inp.files || []).slice(0, max);
      inp.remove();
      if (list.length > max) alert('最多选择 ' + max + ' 张，已截取前 ' + max + ' 张');
      resolve(list);
    };
    inp.click();
  });
}

// 当前盘点结果（导出 CSV / 一键建单草稿用）
let _stocktakeData = null;

/** 差异表渲染：图缩略 / 商品 / 识别数(可编辑) / 账面 / 差异(±) / 状态（✔已识别 / ⚠待人工）。 */
function renderStocktake(data) {
  const ov = visOverlay();
  ov.classList.remove('hidden');
  _stocktakeData = data;
  $('vis-title').textContent = '盘点差异清单';
  const rows = (data && data.rows) || [];
  const summary = (data && data.summary) || {};
  $('vis-body').innerHTML = `
    <div class="stk-toolbar">
      <span class="muted">共 ${summary.total} 张 · 已识别 <span style="color:#4ade80">${summary.matched}</span> · 待人工 <span style="color:#facc15">${summary.pending}</span> · 差异合计 <span style="color:#f87171">${fmtQty(summary.totalDiff)}</span></span>
    </div>
    <div class="stk-table-wrap"><table class="stk-table">
      <tr><th>图</th><th>商品</th><th>识别数</th><th>账面</th><th>差异</th><th>状态</th></tr>
      ${rows.map((r, i) => stkRow(r, i)).join('')}
    </table></div>
    <div class="muted" style="margin-top:8px;font-size:11px">识别数默认 1（每张图 = 观察到 1 件），可编辑后导出/建单；差异 = 识别数 − 账面数；低置信（<0.6）单列待人工，不静默跳过。</div>`;
  $('vis-foot').innerHTML = `
    <button class="btn" onclick="exportStocktakeCsv()">导出差异CSV</button>
    <button class="btn primary" onclick="createStocktakeDraft()">一键生成盘点单草稿</button>
    <button class="btn" onclick="closeVisionDlg()">关闭</button>`;
}

function stkRow(r, idx) {
  const status = r.status === 'matched'
    ? '<span class="stk-status-ok">✔ 已识别</span>'
    : '<span class="stk-status-pending">⚠ 待人工</span>';
  const nameCell = r.status === 'matched'
    ? `${esc(r.name)}<br /><span class="muted">${esc(r.code)}</span>`
    : '<span class="muted">？（待人工）</span>';
  const qtyInput = `<input class="stk-qty" type="number" min="0" step="1" value="${r.identifiedQty}" onchange="updateStocktakeQty(${idx}, this.value)" ${r.status === 'matched' ? '' : 'disabled'} />`;
  const book = r.status === 'matched' ? fmtQty(r.bookQty) : '—';
  const diff = r.status === 'matched' ? `<span style="color:${r.diff > 0 ? '#4ade80' : r.diff < 0 ? '#f87171' : 'inherit'}">${r.diff > 0 ? '+' : ''}${fmtQty(r.diff)}</span>` : '—';
  return `<tr>
    <td><img src="${esc(r.imageUrl)}" alt="" /></td>
    <td>${nameCell}</td>
    <td>${qtyInput}</td>
    <td>${book}</td>
    <td>${diff}</td>
    <td>${status}${r.note ? `<div class="muted" style="font-size:10px">${esc(r.note)}</div>` : ''}</td>
  </tr>`;
}

/** 编辑识别数 → 重算本行差异（口径：识别数 − 账面数）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（eslint 无法静态识别）
function updateStocktakeQty(idx, val) {
  const r = (_stocktakeData && _stocktakeData.rows && _stocktakeData.rows[idx]);
  if (!r || r.status !== 'matched') return;
  const qty = Number(val) || 0;
  r.identifiedQty = qty;
  r.diff = r.bookQty == null ? null : Math.round((qty - r.bookQty) * 100) / 100;
  // 重算合计
  const matched = (_stocktakeData.rows || []).filter((x) => x.status === 'matched');
  _stocktakeData.summary.totalDiff = matched.reduce((s, x) => s + (x.diff || 0), 0);
  const summary = _stocktakeData.summary;
  const el = $('vis-body').querySelector('.stk-toolbar .muted');
  if (el) el.textContent = `共 ${summary.total} 张 · 已识别 ${summary.matched} · 待人工 ${summary.pending} · 差异合计 ${fmtQty(summary.totalDiff)}`;
  const diffEl = $('vis-body').querySelectorAll('.stk-table tr')[idx + 1].querySelectorAll('td')[4];
  if (diffEl) diffEl.innerHTML = `<span style="color:${r.diff > 0 ? '#4ade80' : r.diff < 0 ? '#f87171' : 'inherit'}">${r.diff > 0 ? '+' : ''}${fmtQty(r.diff)}</span>`;
}

/** 导出差异 CSV（前端 Blob 生成，含 BOM：Excel 中文不乱码）。 */
// eslint-disable-next-line no-unused-vars -- 通过 onclick 字符串引用（eslint 无法静态识别）
function exportStocktakeCsv() {
  const rows = (_stocktakeData && _stocktakeData.rows) || [];
  const head = ['序号', '图片URL', '商品', '编码', '识别数', '账面数', '差异', '状态', '备注'];
  const lines = rows.map((r) => [
    r.seq, r.imageUrl,
    r.status === 'matched' ? r.name : '', r.status === 'matched' ? r.code : '',
    r.identifiedQty, r.bookQty == null ? '' : r.bookQty,
    r.diff == null ? '' : r.diff,
    r.status === 'matched' ? '已识别' : '待人工',
    r.note || '',
  ]);
  const csv = [head, ...lines].map((row) => row.map((c) => {
    const s = String(c == null ? '' : c);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'hesi-stocktake-diff-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
}

/** 一键生成盘点单草稿：按商品聚合已识别行（识别数合计 − 账面 = 调整量），diff≠0 建 stocktake 草稿（不过账）。 */
// eslint-disable-next-line no-unused-vars -- 通过 onclick 字符串引用（eslint 无法静态识别）
async function createStocktakeDraft() {
  const rows = (_stocktakeData && _stocktakeData.rows) || [];
  const matched = rows.filter((r) => r.status === 'matched' && r.productId);
  if (!matched.length) { alert('没有已识别且可建单的行（待人工行需先在编辑商品里确认档案）'); return; }
  // 按商品聚合：识别数合计
  const agg = {};
  for (const r of matched) {
    const p = S.products.find((x) => x.id === r.productId);
    if (!agg[r.productId]) {
      agg[r.productId] = { productId: r.productId, name: r.name || (p && p.name) || r.productId, qty: 0, bookQty: r.bookQty };
    }
    agg[r.productId].qty += r.identifiedQty || 0;
  }
  const items = Object.values(agg)
    .map((a) => ({ productId: a.productId, qty: Math.round((a.qty - (a.bookQty || 0)) * 100) / 100 }))
    .filter((it) => it.qty !== 0); // 盘点单调整量 ≠ 0 才建行（盘盈正/盘亏负）
  if (!items.length) { alert('没有差异（识别数与账面一致），无需建盘点单'); return; }
  if (!confirm('生成盘点单草稿 ' + items.length + ' 行？只建草稿不过账，需人工在进销存页面确认。')) return;
  try {
    const d = await api('/vision/draft', {
      method: 'POST',
      body: JSON.stringify({
        type: 'stocktake',
        items,
        source: { source: 'vision_stocktake', batchId: (_stocktakeData && _stocktakeData.batchId) || '' },
      }),
    });
    alert((d.message || '盘点单草稿已创建') + '（草稿需人工在进销存页面确认过账）');
    closeVisionDlg();
  } catch (e) {
    alert('生成盘点单失败：' + e.message);
  }
}

// ══════════ 上传图片建档向导（P0-1 入口 / P0-2 识别流水线 / P0-3 人工确认写库 / P0-4 缩略图） ══════════
// 状态机：step 1 选图 → 2 AI识别 → 3 逐张人工确认 → 4 完成汇总（2→3 自动推进；3 内按游标逐张）。
// 红线：识别结果必须人工确认；AI 只预填不自动写库/不过账；编码人工必填（服务端唯一校验）；特征 AI 生成人工确认后带 keyFeaturesSource 写库。

// 向导会话对象（模块级）：{ step, files, items[], cur, summary, source }
// items[i] = { file, blob(≤768 主图), thumbBlob(≤256 缩略图), visionUrl, status('pending'|'ok'|'no_match'|'failed'),
//              error, result(identify 返回), decision(null|{kind:'attach'|'create',productId}|{kind:'skip'}), doneProduct }
let _filing = null;

function _filingReset(source) {
  _filing = {
    step: 1,
    files: [],
    items: [],
    cur: 0,
    summary: { attached: 0, created: 0, skipped: 0, failed: 0 },
    source: source === 'stock' ? 'stock' : 'products',
  };
}

/** 步骤条渲染（① 选图 → ② AI 识别 → ③ 逐张确认 → ④ 完成，高亮当前）。 */
function renderFilingStep() {
  const cur = (_filing && _filing.step) || 1;
  const steps = [
    { n: 1, t: '选图' }, { n: 2, t: 'AI 识别' }, { n: 3, t: '逐张确认' }, { n: 4, t: '完成' },
  ];
  return `<div class="vis-steps">${steps.map((s) => {
    const cls = s.n === cur ? 'active' : (s.n < cur ? 'done' : '');
    return `<span class="vis-step ${cls}">${s.n} ${s.t}</span>`;
  }).join('<span class="vis-step-sep">›</span>')}</div>`;
}

/** P0-1 入口：商品页/库存页工具栏按钮共同调用，打开独立向导弹窗（visOverlay，z-index 200）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（inventory.html 工具栏按钮）
function openUploadFilingDlg(source) {
  _filingReset(source);
  const ov = visOverlay();
  ov.classList.remove('hidden');
  $('vis-title').textContent = '📤 上传图片建档';
  $('vis-body').innerHTML = renderFilingStep() + `
    <div class="vis-filing-pick">
      <div class="vis-filing-pick-title">① 选图 / 拍照</div>
      <p class="muted" style="margin-bottom:10px">可多选，单次最多 <b>${VIS_MAX_FILING}</b> 张；图片自动压缩（最长边 ≤768px）后交给 AI 识别。</p>
      <div class="toolbar" style="margin-bottom:4px">
        <button class="btn primary" onclick="handleFilingFiles(true)">📷 拍照</button>
        <button class="btn primary" onclick="handleFilingFiles(false)">＋ 选图/多选</button>
      </div>
      <div class="vis-filing-redline">${esc(FILING_REDLINE)}</div>
    </div>`;
  $('vis-foot').innerHTML = '<button class="btn" onclick="closeVisionDlg()">取消</button>';
}

/** 单张识别（内部）：POST /vision/identify → 四类失败分类写入 item.status/error/result；不抛错。 */
async function identifyItem(item) {
  try {
    const r = await fetch('/api/inventory/vision/identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ imageUrl: item.visionUrl }),
    });
    let d = {};
    try { d = await r.json(); } catch { d = { ok: false, error: 'HTTP ' + r.status }; }
    if (r.status === 422) { item.status = 'failed'; item.error = '当前模型不支持看图识别，可新建商品建档（AI 预填特征）或重试。'; item.result = d; return; }
    if (r.status === 504) { item.status = 'failed'; item.error = '识别超时，请重试。'; item.result = d; return; }
    if (r.status !== 200 || !d.ok) { item.status = 'failed'; item.error = '识别失败：' + (d.error || ('HTTP ' + r.status)); item.result = d; return; }
    item.result = d;
    if (d.status === 'no_match') {
      // no_match 不视为失败：引导新建建档（AI 预填特征、人工补编码）
      item.status = 'no_match';
      item.error = d.message || '未命中现有商品档案，可新建建档（AI 预填名称/特征，人工补编码）。';
    } else {
      item.status = 'ok';
    }
  } catch (e) {
    item.status = 'failed';
    item.error = '识别失败：' + e.message;
  }
}

/** 单张全流水线（压缩→上传→识别），供重试复用；写入 item 各字段并返回 item。 */
async function uploadAndIdentify(item) {
  if (!item.blob) {
    try { item.blob = await compressImage(item.file, 768); }
    catch (e) { item.status = 'failed'; item.error = '图片压缩失败：' + e.message; return item; }
  }
  if (!item.visionUrl) {
    try { item.visionUrl = await uploadVisionImage(item.blob, 'filing.jpg'); }
    catch (e) { item.status = 'failed'; item.error = '图片上传失败：' + e.message; return item; }
  }
  await identifyItem(item);
  return item;
}

/** 步骤①→②：选图（≤10）→ 初始化 items → 逐张压缩 → 并发 3 上传 → 串行识别 → 进 ③。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（向导内 拍照/选图 按钮）
async function handleFilingFiles(capture) {
  if (!_filing) _filingReset('products');
  const files = await pickVisionFiles(VIS_MAX_FILING, capture);
  if (!files || !files.length) return;
  _filing.files = files;
  _filing.items = files.map((file) => ({
    file, blob: null, thumbBlob: null, visionUrl: '',
    status: 'pending', error: '', result: null, decision: null, doneProduct: null,
  }));
  _filing.cur = 0;
  _filing.summary = { attached: 0, created: 0, skipped: 0, failed: 0 };
  _filing.step = 2;
  $('vis-title').textContent = '📤 上传图片建档';
  $('vis-body').innerHTML = renderFilingStep() + `<div class="vis-busy"><span class="vis-spinner"></span>压缩并上传 ${files.length} 张图…</div>`;
  $('vis-foot').innerHTML = '';
  try {
    // ① 压缩（本地，逐张顺序，canvas 主线程友好；≤10 张很快）
    for (let i = 0; i < _filing.items.length; i++) {
      const item = _filing.items[i];
      try { item.blob = await compressImage(item.file, 768); }
      catch (e) { item.status = 'failed'; item.error = '图片压缩失败：' + e.message; }
    }
    // ② 上传（网络，并发 3 分块，复用盘点并发口径；单张失败不阻断批次）
    for (let i = 0; i < _filing.items.length; i += VIS_STOCKTAKE_CONCURRENCY) {
      const chunk = _filing.items.slice(i, i + VIS_STOCKTAKE_CONCURRENCY);
      await Promise.all(chunk.map(async (item) => {
        if (item.status !== 'pending' || !item.blob) return;
        try { item.visionUrl = await uploadVisionImage(item.blob, 'filing.jpg'); }
        catch (e) { item.status = 'failed'; item.error = '图片上传失败：' + e.message; }
      }));
    }
    // ③ 识别（LLM 调用，串行控压；逐张更新进度；失败单张标记后继续）
    let done = 0;
    const total = _filing.items.length;
    for (const item of _filing.items) {
      if (item.status !== 'pending' || !item.visionUrl) continue;
      done++;
      $('vis-body').innerHTML = renderFilingStep() + `<div class="vis-busy"><span class="vis-spinner"></span>AI 识别中 ${done}/${total}…</div>`;
      await identifyItem(item);
    }
    // ④ 全部处理完 → 进确认步（含失败项：可新建/跳过/重试）；列表非空必进 ③
    if (_filing.items.length) { _filing.step = 3; _filing.cur = 0; renderFilingConfirm(); }
    else { _filing.step = 4; renderFilingDone(); }
  } catch (e) {
    visError('处理失败：' + e.message);
  }
}

/** 步骤③主渲染：当前 item 查询图 + 候选卡（确认挂图）+ 新建/跳过/重试 + 导航。 */
function renderFilingConfirm(errorMsg) {
  if (!_filing || !_filing.items.length) return;
  const item = _filing.items[_filing.cur];
  if (!item) { renderFilingDone(); return; }
  const total = _filing.items.length;
  const i = _filing.cur + 1;
  const queryImg = item.visionUrl
    ? `<img src="${esc(item.visionUrl)}" alt="查询图" onerror="this.style.visibility='hidden'" />`
    : '<div class="vis-filing-noimg">无图（上传失败）</div>';
  let body = renderFilingStep();
  body += `<div class="vis-filing-count">第 ${i}/${total} 张${item.file && item.file.name ? ' · ' + esc(item.file.name) : ''}</div>`;
  if (errorMsg) body += `<div class="vis-filing-error">${esc(errorMsg)}</div>`;
  body += `<div class="vis-filing-confirm">`;
  body += `<div class="vis-filing-query">${queryImg}</div>`;
  body += `<div class="vis-filing-actions">`;
  if (item.status === 'ok' && item.result && item.result.candidates && item.result.candidates.length) {
    body += `<div class="muted" style="margin-bottom:8px">AI 识别到以下候选（置信度从高到低），选择其一「确认挂图」；也可新建建档：</div>`;
    body += `<div class="vis-filing-cands">${item.result.candidates.map((c, ci) => {
      const lv = c.level || visConfLevel(c.confidence);
      const label = lv === 'high' ? '高' : lv === 'medium' ? '中' : '低';
      const img = c.thumbUrl || c.imageUrl || '';
      return `<div class="vis-card">
        <img src="${esc(img)}" alt="" onerror="this.style.visibility='hidden'" />
        <div class="vis-name">${esc(c.name)}</div>
        <div class="vis-code">${esc(c.code)}${c.barcode ? ' · ' + esc(c.barcode) : ''}</div>
        <div class="vis-conf cf-${lv}">置信度 ${(c.confidence * 100).toFixed(0)}%<span class="cf-badge cf-${lv}">${label}</span></div>
        ${c.imageCompared ? '' : '<div class="muted" style="font-size:10px">（文字比对，无缩略图）</div>'}
        <div style="margin-top:8px"><button class="btn small primary" onclick="confirmAttachImage(${_filing.cur}, ${ci})">确认挂图</button></div>
      </div>`;
    }).join('')}</div>`;
    body += `<div class="vis-filing-actions-row">
      <button class="btn small primary" onclick="confirmCreateProduct(${_filing.cur})">＋ 新建商品建档</button>
      <button class="btn small" onclick="skipFilingItem(${_filing.cur})">这张不建档·跳过</button>
      <button class="btn small" onclick="retryFilingItem(${_filing.cur})">重试识别</button>
    </div>`;
  } else if (item.status === 'no_match') {
    body += `<div class="vis-filing-nomatch">${esc(item.error || '未命中现有商品档案')}</div>`;
    body += `<div class="muted" style="margin-bottom:8px">可新建商品建档：AI 预填特征描述，人工填写编码（必填唯一）与名称确认后写库。</div>`;
    body += `<div class="vis-filing-actions-row">
      <button class="btn small primary" onclick="confirmCreateProduct(${_filing.cur})">＋ 新建商品建档</button>
      <button class="btn small" onclick="skipFilingItem(${_filing.cur})">这张不建档·跳过</button>
      <button class="btn small" onclick="retryFilingItem(${_filing.cur})">重试识别</button>
    </div>`;
  } else {
    body += `<div class="vis-filing-failed">${esc(item.error || '处理失败')}</div>`;
    body += `<div class="vis-filing-actions-row">
      <button class="btn small primary" onclick="confirmCreateProduct(${_filing.cur})">＋ 新建商品建档</button>
      <button class="btn small" onclick="retryFilingItem(${_filing.cur})">重试</button>
      <button class="btn small" onclick="skipFilingItem(${_filing.cur})">跳过</button>
    </div>`;
  }
  body += `</div></div>`;
  body += `<div class="vis-filing-redline">${esc(FILING_REDLINE)}</div>`;
  $('vis-title').textContent = '📤 上传图片建档';
  $('vis-body').innerHTML = body;
  $('vis-foot').innerHTML = `
    <button class="btn" onclick="filingNav(${_filing.cur - 1})" ${_filing.cur === 0 ? 'disabled' : ''}>‹ 上一张</button>
    <button class="btn" onclick="filingNav(${_filing.cur + 1})" ${_filing.cur >= total - 1 ? 'disabled' : ''}>下一张 ›</button>
    <button class="btn" onclick="closeVisionDlg()">关闭向导</button>`;
}

/** 确认步导航（上一张/下一张，不改变任何 decision）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（确认步底部导航）
function filingNav(i) {
  if (!_filing || !_filing.items.length) return;
  if (i < 0 || i >= _filing.items.length) return;
  _filing.cur = i;
  renderFilingConfirm();
}

/** 命中候选 → 挂图：makeThumb 生成 ≤256px → multipart file+thumb → POST /products/:id/images。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（候选卡按钮）
async function confirmAttachImage(idx, candIdx) {
  const item = _filing.items[idx];
  const cand = item && item.result && item.result.candidates && item.result.candidates[candIdx];
  if (!item || !cand) return;
  if (!item.blob) { renderFilingConfirm('该图压缩失败，无法挂图（可跳过或重试）。'); return; }
  visBusy('挂图中…');
  try {
    if (!item.thumbBlob) {
      try { item.thumbBlob = await makeThumb(item.blob); } catch { item.thumbBlob = null; } // thumb 失败降级只传 file
    }
    const fd = new FormData();
    fd.append('file', item.blob, 'filing.jpg');
    if (item.thumbBlob) fd.append('thumb', item.thumbBlob, 'filing-thumb.jpg');
    fd.append('label', '');
    const r = await fetch('/api/inventory/products/' + cand.productId + '/images', { method: 'POST', body: fd, credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
    if (!d.ok) throw new Error(d.error || ('HTTP ' + r.status));
    item.decision = { kind: 'attach', productId: cand.productId, candidate: cand };
    item.doneProduct = d.product || null;
    _filing.summary.attached++;
    renderProducts(); renderStockTable();
    advanceFiling();
  } catch (e) {
    renderFilingConfirm('挂图失败：' + e.message + '（可重试或跳过）');
  }
}

/** 展开内联建档表单（步骤③）：AI 预填特征（若已生成）、人工补编码/名称后提交。 */
function confirmCreateProduct(idx, errorMsg, prefill) {
  const item = _filing.items[idx];
  if (!item) return;
  _filing.cur = idx;
  const p = prefill || {};
  const catOpts = (S.categories || []).map((c) => `<option value="${esc(c.id)}" ${p.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const typeOpts = ['normal', 'assembly', 'component'].map((t) => `<option value="${t}" ${(p.type || 'normal') === t ? 'selected' : ''}>${t === 'normal' ? '普通' : t === 'assembly' ? '组合件' : '配件'}</option>`).join('');
  const features = Array.isArray(p.features) ? p.features.join('\n') : (p.features || '');
  const featuresSrc = p.featuresSource ? JSON.stringify(p.featuresSource) : '';
  const featuresHint = p.featuresSource ? 'AI 生成特征已回填，可修改后确认保存（保存时带 AI 来源标记）' : '';
  let body = renderFilingStep();
  body += `<div class="vis-filing-count">第 ${idx + 1}/${_filing.items.length} 张 · 新建商品建档（AI 预填特征，人工确认后写库）</div>`;
  if (errorMsg) body += `<div class="vis-filing-error">${esc(errorMsg)}</div>`;
  body += `<div class="vis-filing-form">
    <div class="form-row"><label>编码*</label><input id="fk-code" value="${esc(p.code || '')}" placeholder="必填，唯一（AI 不自动生成）" oninput="filingCodeHint()" /></div>
    <div class="vis-filing-code-hint" id="fk-code-hint"></div>
    <div class="form-row"><label>名称*</label><input id="fk-name" value="${esc(p.name || '')}" placeholder="必填（AI 无法可靠推断名称时人工填写）" /></div>
    <div class="form-row"><label>条码</label><input id="fk-barcode" value="${esc(p.barcode || '')}" /></div>
    <div class="form-row"><label>分类</label><select id="fk-category"><option value="">（无）</option>${catOpts}</select>
      <label>单位</label><input id="fk-unit" style="flex:0 0 80px" value="${esc(p.unit || '个')}" /></div>
    <div class="form-row"><label>类型</label><select id="fk-type">${typeOpts}</select></div>
    <div class="form-row"><label>特征描述</label><textarea id="fk-features" rows="5" placeholder="每行一条，如：&#10;圆形主体，直径约25mm&#10;银色金属材质，表面光滑无凸起">${esc(features)}</textarea></div>
    <div id="fk-features-hint" class="muted" style="font-size:11px;margin:-6px 0 8px 82px">${esc(featuresHint)}</div>
    <input type="hidden" id="fk-features-source" value="${esc(featuresSrc)}" />
    <div class="toolbar" style="margin-bottom:4px">
      <button class="btn small primary" type="button" onclick="genFeaturesForFiling(${idx})">🤖 AI 生成特征</button>
      <span class="muted" style="font-size:11px">AI 只预填不自动保存，点「建档并挂图」确认后才写库</span>
    </div>
  </div>`;
  body += `<div class="vis-filing-redline">${esc(FILING_REDLINE)}</div>`;
  $('vis-title').textContent = '📤 上传图片建档';
  $('vis-body').innerHTML = body;
  $('vis-foot').innerHTML = `
    <button class="btn" onclick="renderFilingConfirm()">‹ 返回</button>
    <button class="btn primary" onclick="submitFilingCreate(${idx})">建档并挂图</button>`;
  filingCodeHint();
}

/** 建档表单编码即时预检（客户端 S.products 精确匹配；服务端 400 为最终权威）。 */
function filingCodeHint() {
  const el = $('fk-code'); const hint = $('fk-code-hint');
  if (!el || !hint) return;
  const code = el.value.trim();
  if (!code) { hint.textContent = ''; hint.className = 'vis-filing-code-hint'; return; }
  const dup = (S.products || []).find((p) => p.code === code);
  if (dup) { hint.textContent = '⚠ 该编码已存在（' + (dup.name || dup.code) + '），不能重复建档'; hint.className = 'vis-filing-code-hint dup'; }
  else { hint.textContent = '✓ 编码可用（保存时服务端仍会最终校验）'; hint.className = 'vis-filing-code-hint ok'; }
}

/** 表单内「🤖 AI 生成特征」：POST /vision/features → 回填 textarea + 隐藏 source（不自动保存）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（表单内按钮）
async function genFeaturesForFiling(idx) {
  const item = _filing.items[idx];
  const hint = $('fk-features-hint');
  if (!item || !item.visionUrl) { if (hint) hint.textContent = '该图尚未成功上传，无法 AI 生成特征（可手填）'; return; }
  if (hint) hint.textContent = 'AI 生成中…（不自动保存）';
  try {
    const d = await api('/vision/features', { method: 'POST', body: JSON.stringify({ imageUrl: item.visionUrl }) });
    if (!d.ok) { if (hint) hint.textContent = 'AI 生成失败：' + (d.error || '未知错误'); return; }
    const ta = $('fk-features');
    if (ta) ta.value = (d.keyFeatures || []).join('\n');
    const srcEl = $('fk-features-source');
    if (srcEl) srcEl.value = JSON.stringify(d.source || {});
    if (hint) hint.textContent = 'AI 生成于 ' + ((d.source && d.source.aiGeneratedAt) || '').slice(0, 19).replace('T', ' ') + '，可修改后确认保存';
  } catch (e) {
    if (hint) hint.textContent = 'AI 生成失败：' + e.message;
  }
}

/** 建档并挂图：客户端编码预检 → POST /products（key_features）→ 有 AI 来源则补 PUT keyFeaturesSource → 挂图(file+thumb)。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（建档表单提交按钮）
async function submitFilingCreate(idx) {
  const item = _filing.items[idx];
  if (!item) return;
  const code = $('fk-code') ? $('fk-code').value.trim() : '';
  const name = $('fk-name') ? $('fk-name').value.trim() : '';
  if (!code) { confirmCreateProduct(idx, '编码必填（AI 不自动生成编码）'); return; }
  if (!name) { confirmCreateProduct(idx, '名称必填'); return; }
  const dup = (S.products || []).find((p) => p.code === code);
  if (dup) { confirmCreateProduct(idx, '编码已存在：' + code + '（' + dup.name + '），请换一个'); return; }
  const fea = $('fk-features') ? $('fk-features').value.split(/\n+/).map((x) => x.trim()).filter(Boolean) : [];
  let keyFeaturesSource = null;
  const srcEl = $('fk-features-source');
  if (srcEl && srcEl.value) { try { keyFeaturesSource = JSON.parse(srcEl.value); } catch { keyFeaturesSource = null; } }
  const barcode = $('fk-barcode') ? $('fk-barcode').value.trim() : '';
  const categoryId = $('fk-category') ? $('fk-category').value : '';
  const unit = ($('fk-unit') ? $('fk-unit').value.trim() : '') || '个';
  const type = $('fk-type') ? $('fk-type').value : 'normal';
  const body = { code, name, barcode, categoryId, unit, type, key_features: fea };
  const prefill = { code, name, barcode, categoryId, unit, type, features: fea, featuresSource: keyFeaturesSource };
  visBusy('建档中…');
  try {
    const d = await api('/products', { method: 'POST', body: JSON.stringify(body) });
    const product = d.product;
    // 服务端 POST /products 不落 keyFeaturesSource（仅 PUT 支持），AI 生成过则补 PUT 写来源标记
    if (keyFeaturesSource && product && product.id) {
      try { await api('/products/' + product.id, { method: 'PUT', body: JSON.stringify({ keyFeaturesSource }) }); }
      catch { /* 来源标记写失败不阻断建档/挂图 */ }
    }
    let attachMsg = '';
    if (item.blob) {
      try {
        if (!item.thumbBlob) {
          try { item.thumbBlob = await makeThumb(item.blob); } catch { item.thumbBlob = null; }
        }
        const fd = new FormData();
        fd.append('file', item.blob, 'filing.jpg');
        if (item.thumbBlob) fd.append('thumb', item.thumbBlob, 'filing-thumb.jpg');
        fd.append('label', '');
        const r = await fetch('/api/inventory/products/' + product.id + '/images', { method: 'POST', body: fd, credentials: 'same-origin' });
        const rd = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
        if (!rd.ok) throw new Error(rd.error || ('HTTP ' + r.status));
        item.doneProduct = rd.product || product;
      } catch (e) {
        attachMsg = '（档案已建，但挂图失败：' + e.message + '，可到编辑商品里补图）';
        item.doneProduct = product;
      }
    } else {
      attachMsg = '（该图压缩失败，未挂图；可到编辑商品里补图）';
      item.doneProduct = product;
    }
    item.decision = { kind: 'create', productId: product.id };
    item.decisionNote = attachMsg;
    _filing.summary.created++;
    renderProducts(); renderStockTable();
    advanceFiling();
  } catch (e) {
    // 服务端 400（如编码重复「商品编码已存在」）→ 行内报错不关窗，回填已填值
    confirmCreateProduct(idx, e.message, prefill);
  }
}

/** 跳过当前图（不建档不挂图）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（确认步按钮）
function skipFilingItem(idx) {
  const item = _filing.items[idx];
  if (!item || item.decision) return;
  item.decision = { kind: 'skip' };
  _filing.summary.skipped++;
  advanceFiling();
}

/** 失败/未命中 item 重试：重新走 压缩→上传→识别 → 重渲染当前确认视图。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（确认步按钮）
async function retryFilingItem(idx) {
  const item = _filing.items[idx];
  if (!item) return;
  item.status = 'pending'; item.error = ''; item.result = null;
  visBusy('重新识别中…（第 ' + (idx + 1) + '/' + _filing.items.length + ' 张）');
  await uploadAndIdentify(item);
  if (_filing && _filing.cur === idx) renderFilingConfirm();
}

/** 处理完当前 item 后推进：下一张 → 确认视图；最后一张 → 完成汇总。 */
function advanceFiling() {
  if (!_filing) return;
  if (_filing.cur + 1 < _filing.items.length) {
    _filing.cur++;
    renderFilingConfirm();
  } else {
    _filing.step = 4;
    renderFilingDone();
  }
}

/** 步骤④完成汇总：挂图/新建/跳过/失败 + 关闭；调用列表刷新。 */
function renderFilingDone() {
  if (!_filing) return;
  const s = _filing.summary || {};
  const total = _filing.items.length;
  const failed = (_filing.items || []).filter((it) => it.status === 'failed' && !it.decision).length;
  const lines = [];
  if (s.attached) lines.push('挂图 <b>' + s.attached + '</b> 张');
  if (s.created) lines.push('新建商品 <b>' + s.created + '</b> 个');
  if (s.skipped) lines.push('跳过 <b>' + s.skipped + '</b> 张');
  if (failed) lines.push('失败 <b>' + failed + '</b> 张');
  $('vis-title').textContent = '📤 上传图片建档 · 完成';
  $('vis-body').innerHTML = renderFilingStep() + `
    <div class="vis-filing-done">
      <div class="vis-filing-done-title">✅ 处理完成（共 ${total} 张）</div>
      <div class="vis-filing-done-summary">${lines.length ? lines.join(' · ') : '无处理结果'}</div>
      <div class="muted" style="margin-top:8px">识别结果均经人工确认；AI 未自动写库/过账。新建档案与挂图已刷新列表，可到「编辑商品」继续补充价格/预警/别称等字段。</div>
    </div>`;
  $('vis-foot').innerHTML = '<button class="btn primary" onclick="closeVisionDlg()">关闭</button>';
}

/** P0-4：生成 ≤256px 缩略图（透明图 webp、否则 jpeg，质量 0.8），供挂图随 multipart thumb 提交。 */
async function makeThumb(blob) {
  const side = 256;
  let bmp;
  try { bmp = await loadImageBitmap(blob); } catch (e) { throw new Error('无法读取图片：' + e.message); }
  const w = bmp.width || 0, h = bmp.height || 0;
  if (!w || !h) throw new Error('图片尺寸无效');
  const scale = Math.min(1, side / Math.max(w, h)); // 最长边 ≤256 等比缩放
  const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, cw, ch);
  const mime = hasTransparency(bmp) ? 'image/webp' : 'image/jpeg'; // 透明图走 webp 保留透明
  return canvasToBlob(canvas, mime, 0.8);
}

/** 商品页首次轻提示（P1-3）：localStorage 一次性、可关闭、不遮挡操作。由 inventory.html switchView('products') 调用。 */
// eslint-disable-next-line no-unused-vars -- 由 inventory.html switchView 调用（eslint 无法静态识别）
function maybeShowFilingTip() {
  let seen = false;
  try { seen = !!localStorage.getItem(FILING_TIP_KEY); } catch { /* 隐私模式忽略 */ }
  if (seen) return;
  const tip = $('filing-tip');
  if (tip) tip.classList.remove('hidden');
}

/** 关闭商品页轻提示并记录（只出现一次）。 */
// eslint-disable-next-line no-unused-vars -- onclick 字符串引用（轻提示关闭按钮）
function dismissFilingTip() {
  try { localStorage.setItem(FILING_TIP_KEY, '1'); } catch { /* 隐私模式忽略 */ }
  const tip = $('filing-tip');
  if (tip) tip.classList.add('hidden');
}
