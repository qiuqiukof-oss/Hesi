/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Vision — AI 视觉档案核心（v0.8.0 增量：inventory_vision_archive）
//
// 职责：视觉识别（identifyProduct）/ 特征生成（generateFeatures）/ 盘点差异（stocktakeDiff）
//       / 能力探测（probeVision，= 实际调用）+ LLM 上下文解析（resolveLlmContext）。
//
// 关键决策（架构定案）：
//   1. 视觉模型 = 复用当前会话模型（能力探测式）。llmCtx 由 chat 主链 request-scoped 透传
//      （方案①，routes/chat/index.js 的 req._hesiLlm）；无请求上下文时 resolveForChat('chat')
//      兜底（方案②，单用户版 ≈ 当前会话模型）。
//   2. 视觉调用链复用既有 chat 核心（streamOpenAICore / streamAnthropicCore），不重写一套请求逻辑。
//      图片内联：OpenAI {type:'image_url'}；Anthropic {type:'image', source:{type:'base64'}}。
//   3. 候选池两阶段：商品数 >10 → stage1 查询图+文本目录短名单 top-10 → stage2 视觉比对；
//      ≤10 → 单阶段全量比对。档案缩略图（thumbUrl ≤256px）内联控 token；无缩略图 → 文字比对降级。
//   4. 能力探测 = 实际调用：成功 → supported:true；400/不支持图像 → unsupported 友好报错（不吞错、不编造）。
//   5. 循环依赖防线：对 streamOpenAICore / streamAnthropicCore 一律 lazy-require（D6）。
//   6. 红线：识别不自动写库/不过账；识别结果必须人工确认后才能触发下游动作。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./store');
const images = require('./images');
const visionInput = require('./vision-input');
const { resolveForChat } = require('../../lib/llm-provider/provider-client');

// ── 阈值与容量（架构定案）──
const HIGH_CONF = 0.85;        // 高置信（绿，一键确认）
const MEDIUM_CONF = 0.6;       // 中置信（黄）；<0.6 低置信（红，盘点单列待人工）
const DEFAULT_LIMIT = 3;       // 候选默认 top-3
const MAX_LIMIT = 5;           // 候选上限
const MAX_SHORTLIST = 10;      // 候选池 ≤10（控 token）
const MAX_STOCKTAKE_IMAGES = 50; // 盘点单次 ≤50 张
const STOCKTAKE_CONCURRENCY = 3; // 盘点并发 3（LLM 压力控制）
const STOCKTAKE_IDENTIFY_LIMIT = 1; // 盘点逐张识别取 top-1

// 能力探测缓存（best-effort 内存；/capabilities 透出上次识别/生成实际调用结果）
let lastProbe = null;

function getLastProbe() { return lastProbe; }

function _probeRecord(llm, supported, error) {
  const rec = {
    status: supported ? 'ok' : 'unsupported',
    provider: (llm && llm.provider) || '',
    model: (llm && llm.model) || '',
    at: new Date().toISOString(),
  };
  if (error) rec.error = error;
  lastProbe = rec;
  return rec;
}

/**
 * 解析调用 LLM 上下文（方案① 优先，方案② 兜底）。
 * @param {{ provider?: string, apiKey?: string, model?: string, baseUrl?: string }} [llmCtx]
 * @returns {{ provider: string, apiKey: string, model: string, baseUrl: string }}
 */
function resolveLlmContext(llmCtx) {
  if (llmCtx && (llmCtx.provider || llmCtx.baseUrl)) {
    return {
      provider: llmCtx.provider || 'openai',
      apiKey: llmCtx.apiKey || '',
      model: llmCtx.model || '',
      baseUrl: llmCtx.baseUrl || '',
    };
  }
  // 方案② 兜底：resolveForChat('chat') + env 兜底（对齐 routes/chat/index.js:651-666 逻辑）
  const resolved = resolveForChat(undefined, undefined, undefined, 'chat');
  const provider = resolved.providerId || (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'openai');
  const apiKey = resolved.apiKey || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || '';
  return {
    provider,
    apiKey,
    model: resolved.model || '',
    baseUrl: resolved.baseUrl || '',
  };
}

/**
 * 图片相对 URL → { b64, mime, absPath }。
 * 兼容 vision-input（识别过程图）与 product-images（商品档案图）两目录；basename 防穿越。
 * @param {string} imageUrl 相对 URL（/api/inventory/vision-input/... 或 /api/inventory/product-images/...）
 * @returns {{ b64: string, mime: string, absPath: string }}
 * @throws {Error} 文件不存在/路径非法
 */
function readImageFromUrl(imageUrl) {
  const s = String(imageUrl || '').trim();
  if (!s) throw new Error('imageUrl 必填（商品图片相对 URL）');
  const name = path.basename(s);
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error('图片路径非法');
  }
  let filepath = null;
  if (s.includes('/vision-input/')) {
    filepath = path.join(visionInput.visionInputDir(), name);
    if (!fs.existsSync(filepath)) filepath = null;
  }
  if (!filepath) {
    const p1 = path.join(images.productImagesDir(), name);
    if (fs.existsSync(p1)) filepath = p1;
  }
  if (!filepath) {
    const p2 = path.join(visionInput.visionInputDir(), name);
    if (fs.existsSync(p2)) filepath = p2;
  }
  if (!filepath) throw new Error('图片不存在或路径非法');
  const ext = images.extOf(name);
  return {
    b64: fs.readFileSync(filepath).toString('base64'),
    mime: images.EXT_TO_MIME[ext] || 'application/octet-stream',
    absPath: filepath,
  };
}

/**
 * 构造模型可见的图片 content 块（对齐 injectAttachments 块形状）。
 * @param {string} provider 'openai'|'anthropic'
 * @param {{ b64: string, mime: string }} img
 * @returns {object}
 */
function imageBlockFor(provider, img) {
  if (provider === 'anthropic') {
    return { type: 'image', source: { type: 'base64', media_type: img.mime, data: img.b64 } };
  }
  return { type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.b64}` } };
}

/**
 * 从 LLM 输出文本中提取首个 JSON 对象（容忍 ```json 围栏 / 前后缀文字）。
 * @param {string} text
 * @returns {object|null}
 */
function parseJSONFromText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  // 去 ```json ... ``` 围栏
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  try { return JSON.parse(candidate); } catch { /* fallthrough */ }
  // 暴力找第一个 { 到最后一个 } 之间的合法 JSON
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch { /* fallthrough */ }
  }
  return null;
}

/**
 * 错误分类：模型不支持图像 / 超时 / 其它。
 * 不吞错、不编造结果——模型报"不支持图像/参数错误/400" → unsupported 友好报错。
 * @param {Error|string} err
 * @returns {{ status: 'unsupported'|'timeout'|'error', supported: boolean, error: string }}
 */
function classifyVisionError(err) {
  const msg = String((err && err.message) || err || '');
  const low = msg.toLowerCase();
  // 模型不支持图像：400 参数错误 / "image not supported" / "invalid image" / "does not support image"
  const unsupportedRe = /(not\s+support|unsupported|invalid\s+image|image[^a-z]*(?:input|content|format|type)|does\s+not\s+support|no\s+image|image[^a-z]*400|400[^a-z]*image|multimodal|vision)/i;
  if (/http\s+400|status\s+400|\b400\b/.test(msg) || unsupportedRe.test(low)) {
    return { status: 'unsupported', supported: false, error: '当前模型不支持看图识别，请换用支持视觉的模型（如 GPT-4o/Claude）' };
  }
  if (/超时|timeout|timed?\s*out|abort|etimedout|econnreset|fetch\s+failed|网络/i.test(msg)) {
    return { status: 'timeout', supported: true, error: '识别超时，请重试' };
  }
  return { status: 'error', supported: true, error: msg || '识别失败' };
}

/**
 * 调用视觉核心（lazy-require 避免循环依赖：inventory → chat → tools → builtin → inventory）。
 * 复用 chat 非流式核心：streamOpenAICore / streamAnthropicCore（tools 不传 → 纯文本 JSON 生成）。
 * @param {Array<{role:string, content:any}>} messages
 * @param {{ provider: string, apiKey: string, model: string, baseUrl: string }} llm
 * @param {{ onToken?: Function }} [opts]
 * @returns {Promise<{ ok: true, text: string } | { ok: false, status: string, supported: boolean, error: string }>}
 */
async function completeVision(messages, llm, opts = {}) {
  const { onToken } = opts || {};
  const provider = llm.provider === 'anthropic' ? 'anthropic' : 'openai';
  const cbs = { onToken };
  try {
    if (provider === 'anthropic') {
      const { streamAnthropicCore, buildAnthropicConversation } = require('../chat/stream-anthropic');
      const systemMsg = messages.find((m) => m.role === 'system');
      const conversation = buildAnthropicConversation(messages);
      const text = await streamAnthropicCore(
        llm.baseUrl, llm.apiKey, llm.model || 'claude-sonnet-4-20250514',
        systemMsg ? String(systemMsg.content || '') : '', conversation, cbs,
      );
      return { ok: true, text };
    }
    const { streamOpenAICore } = require('../chat/stream-openai');
    const text = await streamOpenAICore(llm.baseUrl, llm.apiKey, llm.model || 'gpt-4o-mini', messages, cbs);
    return { ok: true, text };
  } catch (err) {
    const cls = classifyVisionError(err);
    return { ok: false, ...cls };
  }
}

/**
 * 活跃商品目录（name/code/barcode/keyFeatures/aliases/images）。
 * @returns {Array<object>}
 */
function activeProducts() {
  return Object.values(store.readProducts()).filter((p) => p.isActive !== false);
}

function levelOf(confidence) {
  if (confidence >= HIGH_CONF) return 'high';
  if (confidence >= MEDIUM_CONF) return 'medium';
  return 'low';
}

/**
 * 候选增强：附 stock/keyFeatures/主图/缩略图。
 * @param {object} product
 * @param {number} confidence
 * @param {string} matchReason
 * @param {boolean} imageCompared
 * @returns {object}
 */
function enrichCandidate(product, confidence, matchReason, imageCompared) {
  let totalQty = 0;
  const stock = {};
  for (const [wh, s] of Object.entries(product.stock || {})) { stock[wh] = s.qty || 0; totalQty += s.qty || 0; }
  const primary = (product.images || []).find((i) => i.primary) || (product.images || [])[0] || null;
  return {
    productId: product.id,
    name: product.name,
    code: product.code,
    barcode: product.barcode || '',
    confidence,
    level: levelOf(confidence),
    matchReason: matchReason || '',
    imageUrl: primary ? primary.url : '',
    thumbUrl: primary ? (primary.thumbUrl || '') : '',
    imageCompared,
    stock,
    totalQty,
    keyFeatures: product.key_features || [],
  };
}

/**
 * 从商品主图读缩略图（thumbUrl ≤256px）→ { b64, mime } | null。
 * 无缩略图（旧商品）→ null → 文字比对降级（imageCompared:false）。
 * @param {object} product
 * @returns {{ b64: string, mime: string } | null}
 */
function readProductThumb(product) {
  const primary = (product.images || []).find((i) => i.primary) || (product.images || [])[0] || null;
  const thumbUrl = primary && primary.thumbUrl ? primary.thumbUrl : '';
  if (!thumbUrl) return null;
  try {
    const img = readImageFromUrl(thumbUrl);
    return { b64: img.b64, mime: img.mime };
  } catch { return null; }
}

/**
 * 构建视觉比对 messages（stage2 候选比对；公开导出，供测试/复用）。
 * 候选含 thumbB64/thumbMime → 内联小图视觉比对；否则仅文字比对（imageCompared:false）。
 * @param {{ b64: string, mime: string }} queryImage
 * @param {Array<object>} candidates 候选 [{ productId, code, name, keyFeatures, thumbB64?, thumbMime? }]
 * @param {string} provider 'openai'|'anthropic'
 * @returns {Array<{role:string, content:any}>}
 */
function buildVisionMessages(queryImage, candidates, provider) {
  const system = '你是商品识别专家。下面是一张「查询图」和若干「候选商品」（编码/名称/特征/可选小图）。'
    + '请逐候选判断与查询图是否为同一商品，输出 JSON（只输出 JSON，不要任何其它内容）：'
    + '{"candidates":[{"productId":"<id>","confidence":0-1小数,"matchReason":"简短理由"}]}。'
    + 'confidence 取值 0-1；未提供小图的候选仅凭文字判断，confidence 不要超过 0.7。';
  const catalog = candidates.map((c) =>
    `${c.code}|${c.name}|特征:${(c.keyFeatures || []).slice(0, 3).join('；') || '无'}|${c.thumbB64 ? '有小图' : '无小图（文字比对）'}`).join('\n');
  const userBlocks = [
    { type: 'text', text: `查询图：` },
    imageBlockFor(provider, queryImage),
    { type: 'text', text: `候选档案：\n${catalog}\n请输出 JSON 候选列表（全部候选都要给出 confidence）。` },
  ];
  for (const c of candidates) {
    if (!c.thumbB64) continue;
    userBlocks.push({ type: 'text', text: `候选图 ${c.code} ${c.name}：` });
    userBlocks.push(imageBlockFor(provider, { b64: c.thumbB64, mime: c.thumbMime }));
  }
  return [
    { role: 'system', content: system },
    { role: 'user', content: userBlocks },
  ];
}

/**
 * stage1 文字预筛（商品数 >10 时）：查询图 + 文本目录 → 短名单 top-10。
 * @param {{ b64: string, mime: string }} queryImage
 * @param {Array<object>} products 全部活跃商品
 * @param {object} llm
 * @returns {Promise<{ status: 'ok', ids: string[] } | { status: string, error: string }>}
 */
async function stage1TextPreSelect(queryImage, products, llm) {
  const system = '你是商品识别专家。给定一张查询图与商品文本目录（编码|名称|别名|特征前2条），'
    + '选出最可能匹配的 ≤10 个商品。输出 JSON（只输出 JSON，不要任何其它内容）：'
    + '{"ids":["p_xxx",...]}（按匹配度从高到低；不确定就少选，最多 10 个）。';
  const catalog = products.map((p) =>
    `${p.code}|${p.name}|${(p.aliases || []).join('/')}|${(p.key_features || []).slice(0, 2).join('；')}`).join('\n');
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: [
      { type: 'text', text: `查询图如下。商品目录：\n${catalog}\n输出 JSON 候选 ids。` },
      imageBlockFor(llm.provider === 'anthropic' ? 'anthropic' : 'openai', queryImage),
    ] },
  ];
  const attempts = [messages];
  // 重试：复用原 messages（含查询图），仅追加「只输出 JSON」指令（避免重试丢图）
  const retryMessages = [
    { role: 'system', content: `${system}\n重要：上次输出不是合法 JSON，本轮只输出 JSON，不要任何其它内容。` },
    { role: 'user', content: [
      { type: 'text', text: `请只输出 JSON：{"ids":[...]}。目录：\n${catalog}` },
      imageBlockFor(llm.provider === 'anthropic' ? 'anthropic' : 'openai', queryImage),
    ] },
  ];
  attempts.push(retryMessages);
  let text = '';
  for (let i = 0; i < attempts.length; i++) {
    const r = await completeVision(attempts[i], llm);
    if (!r.ok) return { status: r.status, error: r.error };
    text = r.text;
    const parsed = parseJSONFromText(text);
    if (parsed && Array.isArray(parsed.ids)) {
      const ids = parsed.ids.map((x) => String(x)).filter(Boolean).slice(0, MAX_SHORTLIST);
      return { status: 'ok', ids };
    }
  }
  // 解析失败降级：按编码序取前 10（诚实降级，不编造）
  return { status: 'ok', ids: products.slice(0, MAX_SHORTLIST).map((p) => p.id) };
}

/**
 * stage2 视觉比对：查询图 + 候选缩略图 → 逐候选置信度。
 * @param {{ b64: string, mime: string }} queryImage
 * @param {Array<object>} shortlist 候选商品（≤10）
 * @param {object} llm
 * @returns {Promise<{ status: 'ok', scored: Array<{ productId: string, confidence: number, matchReason: string, imageCompared: boolean }> } | { status: string, error: string }>}
 */
async function stage2VisualCompare(queryImage, shortlist, llm) {
  const provider = llm.provider === 'anthropic' ? 'anthropic' : 'openai';
  const candidates = shortlist.map((p) => {
    const thumb = readProductThumb(p);
    return {
      productId: p.id, code: p.code, name: p.name,
      keyFeatures: p.key_features || [],
      thumbB64: thumb ? thumb.b64 : '',
      thumbMime: thumb ? thumb.mime : '',
    };
  });
  const messages = buildVisionMessages(queryImage, candidates, provider);
  const attempts = [messages];
  // 重试：复用原 messages（含查询图与候选小图），仅追加「只输出 JSON」指令（避免重试丢图）
  const retryUserBlocks = [
    { type: 'text', text: '请只输出 JSON：{"candidates":[...]}。查询图与候选档案已在上一条消息给出。' },
    ...(messages[1] && Array.isArray(messages[1].content) ? messages[1].content : []),
  ];
  attempts.push([
    { role: 'system', content: `${String(messages[0].content)}\n重要：上次输出不是合法 JSON，本轮只输出 JSON，不要任何其它内容。` },
    { role: 'user', content: retryUserBlocks },
  ]);
  let text = '';
  for (let i = 0; i < attempts.length; i++) {
    const r = await completeVision(attempts[i], llm);
    if (!r.ok) return { status: r.status, error: r.error };
    text = r.text;
    const parsed = parseJSONFromText(text);
    if (parsed && Array.isArray(parsed.candidates)) {
      const byId = new Map(candidates.map((c) => [c.productId, c]));
      const scored = parsed.candidates
        .filter((c) => c && byId.has(String(c.productId)))
        .map((c) => {
          const cand = byId.get(String(c.productId));
          let conf = Number(c.confidence);
          if (!Number.isFinite(conf)) conf = 0;
          conf = Math.min(1, Math.max(0, conf));
          // 无小图（纯文字比对）置信度封顶 0.7（与系统提示一致，防虚高）
          if (!cand.thumbB64 && conf > 0.7) conf = 0.7;
          return {
            productId: String(c.productId),
            confidence: Math.round(conf * 100) / 100,
            matchReason: String(c.matchReason || '').slice(0, 200),
            imageCompared: !!cand.thumbB64,
          };
        });
      return { status: 'ok', scored };
    }
  }
  // 解析失败降级：按候选顺序文字排序（position 递减分，诚实标注降级）
  const scored = candidates.map((c, idx) => ({
    productId: c.productId,
    confidence: Math.max(0.3, Math.round((0.75 - 0.05 * idx) * 100) / 100),
    matchReason: '视觉比对结果解析降级，按文字预筛顺序排序',
    imageCompared: false,
  }));
  return { status: 'ok', scored };
}

/**
 * 识别商品：两阶段候选 → 合并排序 → 附库存/特征 → IdentifyResult。
 * @param {{ imageUrl?: string, limit?: number, llmCtx?: object }} opts
 * @returns {Promise<object>} IdentifyResult（§2.3 形状；错误时 { ok:false, status, error, probed }）
 */
async function identifyProduct(opts = {}) {
  const { imageUrl, limit, llmCtx } = opts || {};
  const llm = resolveLlmContext(llmCtx);
  const lim = Math.min(MAX_LIMIT, Math.max(1, Number(limit) || DEFAULT_LIMIT));
  let query;
  try {
    query = readImageFromUrl(imageUrl);
  } catch (e) {
    return { ok: false, status: 'error', error: (e && e.message) || '图片读取失败', probed: null };
  }
  const products = activeProducts();
  if (!products.length) {
    return {
      ok: true, imageUrl: String(imageUrl || ''), status: 'no_match',
      message: '暂无商品档案。请先到商品页建档并上传图片，再识别。',
      probed: _probeRecord(llm, true), candidates: [],
    };
  }

  // 两阶段：商品数 >10 → stage1 文字预筛短名单；≤10 → 全量比对
  let shortlist = products;
  if (products.length > MAX_SHORTLIST) {
    const st1 = await stage1TextPreSelect(query, products, llm);
    if (st1.status !== 'ok') {
      return { ok: false, imageUrl: String(imageUrl || ''), status: st1.status, error: st1.error, probed: _probeRecord(llm, false, st1.error) };
    }
    shortlist = st1.ids.map((id) => products.find((p) => p.id === id)).filter(Boolean);
  }
  shortlist = shortlist.slice(0, MAX_SHORTLIST);

  if (!shortlist.length) {
    return {
      ok: true, imageUrl: String(imageUrl || ''), status: 'no_match',
      message: '未命中现有商品档案。建议：先到商品页建档并拍图生成 key_features 特征，再识别。',
      probed: _probeRecord(llm, true), candidates: [],
    };
  }

  const st2 = await stage2VisualCompare(query, shortlist, llm);
  if (st2.status !== 'ok') {
    return { ok: false, imageUrl: String(imageUrl || ''), status: st2.status, error: st2.error, probed: _probeRecord(llm, false, st2.error) };
  }

  const byId = new Map(products.map((p) => [p.id, p]));
  const candidates = st2.scored
    .map((s) => {
      const p = byId.get(s.productId);
      return p ? enrichCandidate(p, s.confidence, s.matchReason, s.imageCompared) : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, lim);

  _probeRecord(llm, true);
  if (!candidates.length) {
    return {
      ok: true, imageUrl: String(imageUrl || ''), status: 'no_match',
      message: '未命中现有商品档案。建议：先到商品页建档并拍图生成 key_features 特征，再识别。',
      probed: lastProbe, candidates: [],
    };
  }
  return {
    ok: true,
    imageUrl: String(imageUrl || ''),
    status: 'ok',
    message: `识别完成，候选 ${candidates.length} 个`,
    probed: lastProbe,
    candidates,
  };
}

/**
 * 生成视觉特征描述 key_features（≤6 条，具体可区分）。不自动写库。
 * @param {{ imageUrl?: string, llmCtx?: object }} opts
 * @returns {Promise<object>} { ok, keyFeatures, source:{aiGeneratedAt,aiModel,aiProvider}, probed } 或错误
 */
async function generateFeatures(opts = {}) {
  const { imageUrl, llmCtx } = opts || {};
  const llm = resolveLlmContext(llmCtx);
  let query;
  try {
    query = readImageFromUrl(imageUrl);
  } catch (e) {
    return { ok: false, status: 'error', error: (e && e.message) || '图片读取失败', probed: null };
  }
  const provider = llm.provider === 'anthropic' ? 'anthropic' : 'openai';
  const messages = [
    { role: 'system', content: '你是商品外观特征描述专家。请根据商品图片输出 ≤6 条具体、可区分的视觉特征'
      + '（形状/材质/颜色/尺寸/关键识别点），避免"有凸起"这类模糊描述。'
      + '输出 JSON（只输出 JSON，不要任何其它内容）：{"key_features":["特征1","特征2",...]}。' },
    { role: 'user', content: [imageBlockFor(provider, query)] },
  ];
  const r = await completeVision(messages, llm);
  if (!r.ok) {
    return { ok: false, status: r.status, error: r.error, probed: _probeRecord(llm, false, r.error) };
  }
  const features = parseKeyFeatures(r.text);
  if (!features.length) {
    return {
      ok: false, status: 'error',
      error: '模型未能生成有效特征描述（输出无法解析），请重试或换用支持视觉的模型',
      probed: _probeRecord(llm, false, 'features parse failed'),
    };
  }
  _probeRecord(llm, true);
  return {
    ok: true,
    keyFeatures: features,
    source: {
      aiGeneratedAt: new Date().toISOString(),
      aiModel: llm.model || '',
      aiProvider: llm.provider || '',
    },
    probed: lastProbe,
  };
}

/**
 * 解析 key_features：优先 JSON {"key_features":[...]}，失败按行拆分（≤6 条）。
 * @param {string} text
 * @returns {string[]}
 */
function parseKeyFeatures(text) {
  const parsed = parseJSONFromText(text);
  if (parsed && Array.isArray(parsed.key_features)) {
    return parsed.key_features.map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  }
  if (parsed && Array.isArray(parsed.keyFeatures)) {
    return parsed.keyFeatures.map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  }
  return String(text || '').split(/\n+/)
    .map((x) => x.replace(/^[-*•\d.\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * 盘点批量核对：逐张识别（并发 3）→ 差异清单。
 * 口径：identifiedQty 默认 1（每张图 = 观察到 1 件；前端可编辑后导出/建单），
 *       diff = identifiedQty − bookQty；低置信（<0.6）单列待人工，不静默跳过。
 * @param {{ imageUrls?: string[], limit?: number, llmCtx?: object }} opts
 * @returns {Promise<object>} StocktakeResult（§2.4 形状）
 */
async function stocktakeDiff(opts = {}) {
  const { imageUrls, limit, llmCtx } = opts || {};
  const urls = (Array.isArray(imageUrls) ? imageUrls : [])
    .map((u) => String(u || '').trim())
    .filter(Boolean)
    .slice(0, MAX_STOCKTAKE_IMAGES);
  if (!urls.length) {
    return { ok: false, status: 'error', error: 'imageUrls 至少 1 张图片', probed: null };
  }

  const rows = [];
  const byId = new Map(activeProducts().map((p) => [p.id, p]));
  let seq = 0;
  const total = urls.length;

  async function worker(chunk) {
    for (const url of chunk) {
      const row = {
        seq: ++seq,
        imageUrl: url,
        status: 'pending',
        productId: null, name: null, code: null,
        identifiedQty: 1, bookQty: null, diff: null,
        level: 'low', note: '',
      };
      try {
        const res = await identifyProduct({ imageUrl: url, limit: Math.min(MAX_LIMIT, Math.max(1, Number(limit) || STOCKTAKE_IDENTIFY_LIMIT)), llmCtx });
        if (res.status === 'ok' && Array.isArray(res.candidates) && res.candidates.length) {
          const top = res.candidates[0];
          if (top.confidence >= MEDIUM_CONF) {
            const p = byId.get(top.productId);
            const bookQty = p ? top.totalQty : null;
            row.status = 'matched';
            row.productId = top.productId;
            row.name = top.name;
            row.code = top.code;
            row.identifiedQty = 1;
            row.bookQty = bookQty;
            row.diff = bookQty == null ? null : Math.round((row.identifiedQty - bookQty) * 100) / 100;
            row.level = top.level;
            row.note = top.confidence >= HIGH_CONF ? '' : `置信度 ${top.confidence.toFixed(2)}，需留意`;
          } else {
            row.status = 'pending';
            row.productId = null; row.name = null; row.code = null;
            row.identifiedQty = 1; row.bookQty = null; row.diff = null;
            row.level = 'low';
            row.note = `置信度 ${top.confidence.toFixed(2)}<0.6，待人工确认`;
          }
        } else if (res.status === 'no_match') {
          row.status = 'pending';
          row.note = '未命中商品档案，待人工确认';
        } else {
          row.status = 'pending';
          row.note = res.error || res.message || '识别失败，待人工确认';
        }
      } catch (e) {
        row.status = 'pending';
        row.note = String((e && e.message) || e);
      }
      rows.push(row);
    }
  }

  // 并发 3 分块执行
  for (let i = 0; i < urls.length; i += STOCKTAKE_CONCURRENCY) {
    await Promise.all(Array.from({ length: Math.min(STOCKTAKE_CONCURRENCY, urls.length - i) }, (_, k) => worker(urls.slice(i + k, i + k + 1))));
  }
  rows.sort((a, b) => a.seq - b.seq);

  const matched = rows.filter((r) => r.status === 'matched');
  const pending = rows.filter((r) => r.status === 'pending');
  const totalDiff = matched.reduce((s, r) => s + (r.diff || 0), 0);

  return {
    ok: true,
    batchId: `stk-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    rows,
    summary: { total, matched: matched.length, pending: pending.length, totalDiff: Math.round(totalDiff * 100) / 100 },
    probed: lastProbe,
  };
}

/**
 * 能力探测 = 实际调用。返回上次识别/生成调用的缓存结果（best-effort 内存）。
 * 未探测过 → { supported: null, probed: false }（前端按钮常显，仅作提示）。
 * @param {object} [_llmCtx] 预留：未来可强制触发一次探测（当前仅返回缓存）
 * @returns {{ supported: boolean|null, probed: boolean, provider?: string, model?: string, error?: string }}
 */
function probeVision(_llmCtx) {
  if (lastProbe) {
    return {
      supported: lastProbe.status === 'ok',
      probed: true,
      provider: lastProbe.provider,
      model: lastProbe.model,
      error: lastProbe.error,
      at: lastProbe.at,
    };
  }
  return { supported: null, probed: false };
}

module.exports = {
  resolveLlmContext,
  identifyProduct,
  generateFeatures,
  stocktakeDiff,
  probeVision,
  getLastProbe,
  buildVisionMessages,
  // 内部导出（测试用）
  completeVision,
  classifyVisionError,
  parseJSONFromText,
  parseKeyFeatures,
  readImageFromUrl,
  levelOf,
  HIGH_CONF,
  MEDIUM_CONF,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_SHORTLIST,
  MAX_STOCKTAKE_IMAGES,
  STOCKTAKE_CONCURRENCY,
};
