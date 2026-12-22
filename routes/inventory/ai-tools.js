/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Builtin Tool: inventory_*（进销存 AI 工具，6 个）
//
// 安全边界（v1.2 R4/R6）：AI 只能读 + 创建草稿，永远不能过账/作废/删除。
// 草稿打 createdBy:'ai' + aiContext 来源标记，过账必须人工确认。
//
// v0.8.0 视觉档案增量：
//   - 删除 visionCapable() env 占位开关（能力探测 = 实际调用，废除静态开关语义）；
//   - 无条件注册 inventory_identify_product / inventory_generate_features；
//   - 两工具 execute 第 5 参 llmCtx（方案① request-scoped 透传），调 vision.js 核心；
//   - 建单草稿逻辑抽为 createDocumentDraft（复用：聊天工具 + 视觉识别建单入口共享同一核心）。
// ============================================================

'use strict';

const store = require('./store');
const domain = require('./domain');
const reports = require('./reports');
const importer = require('./import');

const AI_MAX_ITEMS = 50; // AI 单次建单明细上限（超限引导走批量导入）

function _findProduct(products, key) {
  const s = String(key || '').trim().toLowerCase();
  if (!s) return null;
  return Object.values(products).find((p) =>
    (p.code || '').toLowerCase() === s
    || (p.barcode || '') === s
    || (p.name || '').toLowerCase() === s
    || (p.name || '').toLowerCase().includes(s));
}

function _findPartner(partners, key) {
  const s = String(key || '').trim().toLowerCase();
  if (!s) return null;
  return Object.values(partners).find((p) => (p.name || '').toLowerCase().includes(s));
}

// ── 1. 自然语言查库存/单据/报表 ──
async function inventoryQuery(args) {
  const q = String(args.question || args.query || '').trim();
  if (!q) return 'Error: question 必填';
  const products = store.readProducts();
  if (!Object.keys(products).length) return '查询完成：系统中暂无商品数据。请先在进销存「商品」页录入商品后再查询库存。';
  const product = _findProduct(products, args.productName || q);
  const parts = [];
  if (product) {
    const rows = Object.entries(product.stock || {}).map(([wh, s]) => `仓 ${wh}: ${s.qty}（成本 ${(s.avgCostCents / 100).toFixed(2)} 元）`);
    parts.push(`【${product.name}（${product.code}）】库存：${rows.length ? rows.join('；') : '无'}`);
  } else {
    const rows = Object.values(products).filter((p) => p.isActive !== false).slice(0, 20)
      .map((p) => {
        let qty = 0;
        for (const wh of Object.values(p.stock || {})) qty += wh.qty;
        return `${p.name}(${p.code}): ${qty}`;
      });
    parts.push(`未匹配到具体商品「${q}」，列出前 20 个商品库存：\n${rows.join('\n')}`);
  }
  const low = reports.lowStockAlerts();
  if (low.length) parts.push(`低库存预警（${low.length} 项）：\n${low.slice(0, 10).map((l) => `${l.name}: ${l.qty}/${l.minStock}`).join('\n')}`);
  return parts.join('\n\n');
}

// ── 2. 低库存预警 ──
// 2026-08-14：区分「无商品数据 / 无货（现存 0）/ 低于预警线」——后两者都需
// 补货但语义不同；无数据必须如实报告，禁止诱导 AI 断言「库存充足」。
async function inventoryLowStock() {
  const products = store.readProducts();
  if (!Object.keys(products).length) return '低库存预警查询完成：系统中暂无商品数据，无法预警。请先在进销存「商品」页录入商品后再查询。';
  const low = reports.lowStockAlerts();
  if (!low.length) return '低库存预警查询完成：当前商品均无缺货或低于预警线。';
  const lines = low.map((l) => `${l.name}（${l.code}）: 现存 ${l.qty}${l.minStock > 0 ? `，低于预警线 ${l.minStock}` : '（无货，未设预警线）'}`);
  return `低库存预警（${low.length} 项，均需补货）：\n${lines.join('\n')}`;
}

/**
 * 建单草稿核心（只建草稿，不过账；大数据量保障：条数上限）。
 * 聊天工具与视觉识别建单入口（POST /vision/draft）共享同一实现，单点维护。
 * @param {object} args — 同 inventory_create_document 入参 + 可选 aiContext
 * @returns {Promise<{ ok: true, doc: object } | { ok: false, error: string }>}
 */
async function createDocumentDraft(args) {
  const type = String(args.type || '').trim();
  if (!domain.ruleOf(type)) return { ok: false, error: `未知单据类型 ${type}，可选：${Object.keys(domain.DOC_RULES).join(', ')}` };
  const rawItems = args.items || [];
  if (rawItems.length > AI_MAX_ITEMS) {
    return { ok: false, error: `明细 ${rawItems.length} 条超过 AI 单次上限 ${AI_MAX_ITEMS} 条。批量录入请到「进销存 → 商品/库存 → 批量导入」用 CSV 导入，或让 AI 用 inventory_prepare_import 整理成导入数据。` };
  }
  const products = store.readProducts();
  const partners = store.readPartners();
  const partner = _findPartner(partners, args.partnerName);
  const items = [];
  const rule = domain.ruleOf(type);
  if (rule.stock === 'none') {
    // 收付款：不绑定商品，金额取 amountCents / amount(元) / items[0].unitPriceCents(元)
    const raw = rawItems[0] || {};
    const amt = args.amountCents != null ? Math.round(Number(args.amountCents))
      : args.amount != null ? Math.round(Number(args.amount) * 100)
      : raw.unitPriceCents != null ? Math.round(Number(raw.unitPriceCents) * 100)
      : 0;
    if (!(amt > 0)) return { ok: false, error: '收付款金额必须大于 0（传 amountCents/amount 或明细 unitPriceCents）' };
    items.push({ productId: '', qty: 1, unitPriceCents: amt });
  } else {
    for (const it of rawItems) {
      const p = it.productId && products[it.productId]
        ? products[it.productId]
        : _findProduct(products, it.productName || it.productId);
      if (!p) return { ok: false, error: `找不到商品「${it.productName || it.productId}」` };
      const qty = Number(it.qty);
      if (!(qty > 0)) return { ok: false, error: `商品「${p.name}」数量必须大于 0` };
      items.push({ productId: p.id, qty, unitPriceCents: it.unitPriceCents != null ? Math.round(Number(it.unitPriceCents)) : (type.startsWith('purchase') ? p.purchasePriceCents : p.salePriceCents) });
    }
  }
  if (!items.length) return { ok: false, error: 'items 至少 1 条明细' };
  const warehouseId = args.warehouseId || store.readSettings().defaultWarehouseId || (Object.keys(store.readWarehouses())[0] || '');
  if (!warehouseId) return { ok: false, error: '请先配置仓库（或指定 warehouseId）' };
  const date = args.date || new Date().toISOString().slice(0, 10);
  const no = await store.withLock('inv:seq', () => domain.nextDocNo(type, date));
  const doc = {
    id: `doc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    no, type, status: domain.DRAFT,
    partnerId: partner ? partner.id : (args.partnerId || ''),
    warehouseId, toWarehouseId: args.toWarehouseId || '',
    date, remark: args.remark || '',
    items: items.map((it) => ({ ...it, amountCents: domain.lineAmountCents(it.qty, it.unitPriceCents), costCents: 0 })),
    totals: { amountCents: items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents), 0), taxCents: 0 },
    settleAmountCents: items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents), 0),
    createdBy: 'ai',
    aiContext: args.aiContext || args.prompt || '',
    createdAt: new Date().toISOString(), postedAt: null, voidedAt: null, voidReason: '',
  };
  store.writeDocument(doc);
  return { ok: true, doc };
}

// ── 3. AI 辅助创建单据草稿（只建草稿，不过账；大数据量保障：条数上限）──
async function inventoryCreateDocument(args) {
  const r = await createDocumentDraft(args);
  if (!r.ok) return `Error: ${r.error}`;
  const doc = r.doc;
  return `已创建${domain.ruleOf(doc.type).name}草稿 ${doc.no}（金额 ${(doc.totals.amountCents / 100).toFixed(2)} 元）。注意：草稿需人工在进销存页面确认后过账，AI 不会自动过账。`;
}

// ── 4. 指定区间进销存汇总 ──
async function inventoryReport(args) {
  const from = args.from || '';
  const to = args.to || '';
  const rows = reports.summary({ from, to });
  const actives = rows.filter((r) => r.inQty || r.outQty);
  const head = `进销存汇总（${from || '全部'} ~ ${to || '全部'}，${actives.length} 个商品有变动）：\n`;
  const body = actives.slice(0, 30).map((r) =>
    `${r.name}(${r.code}): 期初 ${r.beginQty}，入 ${r.inQty}，出 ${r.outQty}，期末 ${r.endQty}；进出金额 ${(r.inAmountCents / 100).toFixed(2)}/${(r.outAmountCents / 100).toFixed(2)} 元`).join('\n');
  return head + (body || '（区间内无库存变动）');
}

// ── 5. AI 整理数据 → 批量导入通道（大数据量/初始化场景）──
async function inventoryPrepareImport(args) {
  const kind = String(args.kind || '').trim();
  if (!importer.KIND_COLUMNS[kind]) return `Error: 未知导入类型 ${kind}，可选：${Object.keys(importer.KIND_COLUMNS).join('/')}`;
  const rows = Array.isArray(args.rows) ? args.rows.filter((r) => Array.isArray(r) && r.some((c) => String(c).trim() !== '')) : [];
  if (!rows.length) return `Error: rows 为空（请先按模板整理数据：${  importer.KIND_COLUMNS[kind].join(' / ')  }）`;
  if (rows.length > 2000) return 'Error: 超过单次 2000 行上限，请分批导入';
  const csvText = [importer.KIND_COLUMNS[kind].join(','), ...rows.map((r) => r.map((c) => { const s = String(c == null ? '' : c); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(','))].join('\n');
  const r = importer.preview(kind, csvText);
  const okCount = r.summary.ok, errCount = r.summary.error;
  const errLines = r.rows.filter((x) => !x.ok).slice(0, 5).map((x) => `第${x.line}行: ${x.error}`);
  return `已校验 ${kind} 导入数据：成功 ${okCount} 行，失败 ${errCount} 行${r.summary.skipped ? `，跳过 ${r.summary.skipped}（已存在）` : ''}\n${ 
    errLines.length ? `失败示例：\n${errLines.join('\n')}\n` : '' 
    }可直接导入的标准 CSV（复制到「进销存 → ${kind === 'product' ? '商品' : kind === 'partner' ? '往来' : '库存'} → 批量导入」粘贴确认）：\n\`\`\`\n${csvText}\n\`\`\``;
}

// ── 6/7. 视觉识别 / 特征生成（v0.8.0 增量：能力探测式，无条件注册）──
async function inventoryIdentifyProduct(args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx) {
  // 视觉核心 lazy-require（vision.js 内部对 stream 核心 lazy-require，顶层无环）
  const vision = require('./vision');
  const url = String(args.imageUrl || '').trim();
  if (!url) return 'Error: imageUrl 必填（商品图片相对 URL）';
  const res = await vision.identifyProduct({ imageUrl: url, limit: args.limit, llmCtx });
  if (!res.ok) {
    // 失败分类返回友好错误（不吞错、不编造）
    if (res.status === 'unsupported') return res.error || '当前模型不支持看图识别，请换用支持视觉的模型（如 GPT-4o/Claude）。';
    if (res.status === 'timeout') return '识别超时，请重试。';
    return `识别失败：${res.error || '未知错误'}`;
  }
  if (res.status === 'no_match') {
    return '未命中现有商品档案。建议：先到商品页建档并拍图生成 key_features 特征，再识别。';
  }
  const lines = (res.candidates || []).map((c, i) =>
    `${i + 1}. ${c.name}（${c.code}）置信度 ${c.confidence.toFixed(2)}（${c.level === 'high' ? '高' : c.level === 'medium' ? '中' : '低'}）——${c.matchReason || '无理由'}`);
  const summary = `识别完成，候选 ${(res.candidates || []).length} 个：\n${lines.join('\n')}`;
  return `${summary}\n\n[结构化JSON]\n${JSON.stringify(res)}`;
}

async function inventoryGenerateFeatures(args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx) {
  const vision = require('./vision');
  const url = String(args.imageUrl || '').trim();
  if (!url) return 'Error: imageUrl 必填（商品图片相对 URL）';
  const res = await vision.generateFeatures({ imageUrl: url, llmCtx });
  if (!res.ok) {
    if (res.status === 'unsupported') return res.error || '当前模型不支持看图识别，请换用支持视觉的模型（如 GPT-4o/Claude）。';
    if (res.status === 'timeout') return '特征生成超时，请重试。';
    return `特征生成失败：${res.error || '未知错误'}`;
  }
  const lines = (res.keyFeatures || []).map((f, i) => `${i + 1}. ${f}`).join('\n');
  return `已生成视觉特征描述（AI 生成于 ${(res.source && res.source.aiGeneratedAt) || ''}，可修改后保存到商品档案）：\n${lines}`;
}

function register(registry) {
  registry.register({
    name: 'inventory_query',
    description: '查询进销存库存：按商品名/编码查实时库存与成本；未命中时列出商品库存概览并附低库存预警。中文：查库存',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '自然语言问题，如「无线鼠标还剩多少」「低于 50 的列出来」' },
        productName: { type: 'string', description: '商品名/编码/条码（可选，自动从 question 推断）' },
      },
      required: ['question'],
    },
    execute: inventoryQuery,
  });

  registry.register({
    name: 'inventory_low_stock',
    description: '查询低库存预警清单（库存 ≤ 预警线）。中文：低库存预警',
    parameters: { type: 'object', properties: {} },
    execute: inventoryLowStock,
  });

  registry.register({
    name: 'inventory_create_document',
    description: '创建进销存单据【草稿】（采购入库/采购订单/销售出库/销售订单/退货/调拨/盘点/报损/收款/付款/组装等）。只创建草稿，绝不过账；过账需人工在进销存页面确认。中文：开单/建单据/入库单/出库单',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', description: `单据类型：${Object.keys(domain.DOC_RULES).join(' / ')}` },
        partnerName: { type: 'string', description: '往来单位名称（供应商/客户），可选' },
        warehouseId: { type: 'string', description: '仓库 id，可选（默认取设置默认仓）' },
        date: { type: 'string', description: '业务日期 YYYY-MM-DD，可选（默认今天）' },
        remark: { type: 'string', description: '备注，可选' },
        items: {
          type: 'array',
          description: '明细行（组装单只需成品行，BOM 自动展开）',
          items: {
            type: 'object',
            properties: {
              productName: { type: 'string', description: '商品名/编码' },
              qty: { type: 'number', description: '数量（基本单位）' },
              unitPriceCents: { type: 'number', description: '单价（单位：分，即 1 元=100 分；直接传分，不要传元），可选（默认取商品进价/售价）' },
            },
            required: ['productName', 'qty'],
          },
        },
      },
      required: ['type', 'items'],
    },
    execute: inventoryCreateDocument,
  });

  registry.register({
    name: 'inventory_report',
    description: '生成指定区间进销存汇总报表（期初/入库/出库/期末 + 金额）。中文：进销存报表/汇总',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '起始日期 YYYY-MM-DD，可选' },
        to: { type: 'string', description: '结束日期 YYYY-MM-DD，可选' },
      },
    },
    execute: inventoryReport,
  });

  registry.register({
    name: 'inventory_prepare_import',
    description: '把用户提供的批量数据（表格/清单/描述）整理为标准导入行，并校验生成可导入 CSV（商品/往来单位/期初库存）。大数据量初始化场景使用；导入仍需用户到进销存页面确认。中文：批量导入/导入数据/整理商品清单',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: `导入类型：${Object.keys(importer.KIND_COLUMNS).join(' / ')}` },
        rows: {
          type: 'array',
          description: `标准行数组（每行一个数组，字段顺序按模板列：${  importer.KIND_COLUMNS.product.join(' / ')  }；请把用户原始数据整理成此结构）`,
          items: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['kind', 'rows'],
    },
    execute: inventoryPrepareImport,
  });

  // v0.8.0 视觉档案增量：无条件注册（能力探测式，不依赖 env 开关）。
  registry.register({
    name: 'inventory_identify_product',
    description: '识别商品图片并返回 top-3 候选商品（名称/编码/条码 + 置信度 + 匹配理由）。仅当当前 LLM 支持图像输入时可用；识别结果必须经人工确认后才能建单/挂图，AI 不得自动过账。中文：识别商品/这是什么商品/拍照识别',
    parameters: {
      type: 'object',
      properties: {
        imageUrl: { type: 'string', description: '商品图片相对 URL（/api/inventory/vision-input/... 或 /api/inventory/product-images/...）' },
        limit: { type: 'number', description: '候选数量（默认 3，最大 5）' },
      },
      required: ['imageUrl'],
    },
    execute: inventoryIdentifyProduct,
  });

  registry.register({
    name: 'inventory_generate_features',
    description: '根据商品图片生成视觉特征描述 key_features（≤6 条，具体可区分：形状/材质/颜色/尺寸/关键识别点，避免"有凸起"这类模糊描述）。返回特征列表文本，由用户在商品档案中人工确认保存，AI 不自动写库。中文：生成特征/特征描述/这是什么样子',
    parameters: {
      type: 'object',
      properties: {
        imageUrl: { type: 'string', description: '商品图片相对 URL' },
      },
      required: ['imageUrl'],
    },
    execute: inventoryGenerateFeatures,
  });
}

module.exports = { register, createDocumentDraft };
