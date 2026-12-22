/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// AI 视觉档案测试（v0.8.0 增量：inventory_vision_archive）
//
// 覆盖：
//   T01 透传管道：registry.execute / executeToolCall / nonStreamingChat 三路径断言
//        llmCtx 到达工具层；resolveLlmContext 优先 llmCtx、兜底 resolveForChat
//   P0-1 商品档案：POST/PUT /products 持久化 key_features/aliases（归一化）、旧商品缺省
//   P0-2 特征生成：mock openai-compat 端点 → ≤6 条特征 + source 来源标记、不写库
//   P0-3 识别：top-3 置信度降序、候选数据形状、unsupported 友好报错(422)、no_match 提示建档
//   P0-4 API 契约：/vision/upload、/vision/identify 结构化 JSON、capabilities vision:'probe'
//   P1-2 盘点：diff = 识别数量 − 账面数量、<0.6 单列待人工不静默跳过、/vision/draft createdBy:'ai'
//
// mock LLM = openai-compat SSE 端点（成功 / 不支持图像 / 超时 三态），
// 风格对齐 test/inventory-images.test.js（node:test + 临时 HESI_DATA_DIR）。
// ============================================================

'use strict';

// ⚠️ 必须在 require 任何 chat/inventory 模块之前设置（stream-openai 模块加载时读 env）
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-inv-vision-'));
process.env.HESI_DATA_DIR = tmp;
// 超时态可测：单次模型调用 600ms 超时、零重试（成功/不支持态响应极快不受影响）
process.env.HESI_LLM_API_TIMEOUT_MS = '600';
process.env.HESI_LLM_MAX_RETRIES = '0';

const images = require('../routes/inventory/images.js');
const store = require('../routes/inventory/store.js');
const vision = require('../routes/inventory/vision.js');
const { createRouter } = require('../routes/inventory/index.js');
const { ToolRegistry } = require('../routes/ai-tools/registry.js');
const { executeToolCall, toolRegistry } = require('../routes/chat/tools.js');
const { nonStreamingChat } = require('../routes/chat/index.js');

// 最小合法图片缓冲
const JPEG_BUF = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 0)]);
const PNG_BUF = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(56, 0),
]);

// ══════════ mock openai-compat LLM（SSE） ══════════
// scenario: success | unsupported | timeout | toolcall
// payload: 成功态返回的 JSON 文本（由各测试注入，含真实 productId）
// queue: 若设置（数组），每次请求 shift 一条作为 payload（盘点逐张不同响应）
let llmScenario = 'success';
let llmPayload = '{"candidates":[]}';
let llmQueue = null;
let llmRequests = 0;
// eslint-disable-next-line no-unused-vars -- 保留请求体读取（mock 解析用）
let _llmLastBody = null;

function sseChunk(text) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}
function sseDone() {
  return 'data: [DONE]\n\n';
}

const llmServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    llmRequests++;
    _llmLastBody = body;
    if (llmScenario === 'unsupported') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'this model does not support image input' } }));
      return;
    }
    if (llmScenario === 'timeout') {
      // 不响应 → 客户端 AbortSignal 600ms 超时
      return;
    }
    if (llmScenario === 'toolcall' && llmRequests === 1) {
      // 首轮返回 tool_call（探测 inventory 工具层 llmCtx 到达）——SSE 流式路径
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_probe_1', function: { name: 'probe_llmctx', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
      res.end(sseDone());
      return;
    }
    if (llmScenario === 'ns-toolcall') {
      // 非流式路径（nonStreamingChat）：返回普通 JSON
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (llmRequests === 1) {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_ns_1', type: 'function', function: { name: 'probe_llmctx', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { total_tokens: 1 } }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }], usage: { total_tokens: 1 } }));
      }
      return;
    }
    const payload = llmQueue && llmQueue.length ? llmQueue.shift() : llmPayload;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(sseChunk(payload));
    res.end(sseDone());
  });
});

let llmUrl = '';

// 探针工具：捕获 execute 收到的 llmCtx（T01 透传断言）
let capturedLlmCtx = null;
const probeDef = {
  type: 'function',
  function: { name: 'probe_llmctx', description: 'probe', parameters: { type: 'object', properties: {} } },
};

function registerProbeTool(registry) {
  registry.register({
    name: 'probe_llmctx',
    description: 'probe',
    parameters: { type: 'object', properties: {} },
    execute: async (args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx) => {
      capturedLlmCtx = llmCtx || null;
      return 'probe-ok';
    },
  });
}

// ══════════ 进销存 app ══════════
let srv;
let base;
let warehouseId;
const productIds = [];

async function api(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  return { status: res.status, json };
}

async function uploadProductImage(productId, withThumb) {
  const fd = new FormData();
  fd.append('file', new Blob([JPEG_BUF]), 'front.jpg');
  if (withThumb) fd.append('thumb', new Blob([PNG_BUF]), 'thumb.png');
  fd.append('label', 'front');
  const res = await fetch(`${base}/products/${productId}/images`, { method: 'POST', body: fd });
  return res.json();
}

async function uploadVisionImage() {
  const fd = new FormData();
  fd.append('file', new Blob([JPEG_BUF]), 'identify.jpg');
  const res = await fetch(`${base}/vision/upload`, { method: 'POST', body: fd });
  const j = await res.json();
  assert.strictEqual(res.status, 200, `vision/upload 失败: ${JSON.stringify(j)}`);
  return j.url;
}

before(async () => {
  await new Promise((r) => llmServer.listen(0, r));
  llmUrl = `http://127.0.0.1:${llmServer.address().port}`;

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => { req.user = { username: 'boss', role: 'admin' }; next(); });
  app.use('/api/inventory', createRouter());
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}/api/inventory`;

  // 仓库 + 3 商品（含 key_features/aliases/图片）
  const wh = await api('POST', '/warehouses', { name: '主仓' });
  warehouseId = wh.json.warehouse.id;
  for (const [code, name, kf, al] of [
    ['A-001', '圆钮A', ['圆形主体，直径约25mm', '银色金属材质'], ['圆钮', '按钮A']],
    ['A-002', '圆钮B', ['方形主体', '黑色塑料材质'], ['方钮']],
    ['A-003', '圆钮C', ['三角形主体', '红色'], ['三角钮']],
  ]) {
    const r = await api('POST', '/products', { code, name, key_features: kf, aliases: al, purchasePriceCents: 100, salePriceCents: 200, unit: '个' });
    productIds.push(r.json.product.id);
    await uploadProductImage(r.json.product.id, true);
  }
  // 期初库存：A-001 仓内 10 件（盘点账面对照）
  const st = await api('POST', '/documents', {
    type: 'opening', warehouseId, date: new Date().toISOString().slice(0, 10),
    items: [{ productId: productIds[0], qty: 10, unitPriceCents: 100 }],
  });
  assert.strictEqual(st.status, 200, `期初建单失败: ${JSON.stringify(st.json)}`);
  await api('POST', `/documents/${st.json.document.id}/post`);

  // 探针工具注册（chat 工具注册表 + 独立 registry）
  registerProbeTool(toolRegistry);
});

after(async () => {
  srv.close();
  llmServer.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ══════════ T01 透传管道 ══════════

test('T01 registry.execute：llmCtx 第 6 参到达工具 execute', async () => {
  const reg = new ToolRegistry();
  registerProbeTool(reg);
  capturedLlmCtx = null;
  const llmCtx = { provider: 'openai', apiKey: 'k', model: 'm', baseUrl: 'http://x' };
  await reg.execute('probe_llmctx', {}, null, 'rid', 'sess', null, null, null, llmCtx);
  assert.deepStrictEqual(capturedLlmCtx, llmCtx, 'registry.execute 应透传 llmCtx');
  // 不传 llmCtx（既有工具零副作用）
  capturedLlmCtx = 'sentinel';
  await reg.execute('probe_llmctx', {}, null, 'rid', 'sess');
  assert.strictEqual(capturedLlmCtx, null, '缺省 llmCtx 为 undefined');
});

test('T01 executeToolCall：llmCtx 第 7 参透传到工具层', async () => {
  capturedLlmCtx = null;
  const llmCtx = { provider: 'anthropic', apiKey: 'ak', model: 'claude', baseUrl: 'http://a' };
  const r = await executeToolCall('probe_llmctx', {}, null, 'rid', null, 'sess', null, null, null, llmCtx);
  assert.strictEqual(r, 'probe-ok');
  assert.deepStrictEqual(capturedLlmCtx, llmCtx, 'executeToolCall 应透传 llmCtx');
});

test('T01 nonStreamingChat：llmCtx 经工具环到达 execute（mock tool_call）', async () => {
  llmScenario = 'ns-toolcall';
  llmRequests = 0;
  capturedLlmCtx = null;
  const llmCtx = { provider: 'openai', apiKey: 'k', model: 'm', baseUrl: llmUrl };
  const r = await nonStreamingChat(
    [{ role: 'user', content: 'hi' }],
    'test-key', 'mock-vision', 'openai', llmUrl,
    null, 'sess-1', [probeDef], null, { _hesiLlm: llmCtx },
  );
  assert.strictEqual(capturedLlmCtx.provider, 'openai', 'nonStreamingChat 应把 llmCtx 透传到工具 execute');
  assert.strictEqual(capturedLlmCtx.baseUrl, llmUrl);
  assert.strictEqual(capturedLlmCtx.apiKey, 'k');
  assert.ok(r && typeof r.content === 'string', '工具环应正常返回');
  llmScenario = 'success';
});

test('T01 resolveLlmContext：llmCtx 优先，无则 resolveForChat 兜底', () => {
  const ctx = vision.resolveLlmContext({ provider: 'openai', apiKey: 'k', model: 'm', baseUrl: 'http://x' });
  assert.deepStrictEqual(ctx, { provider: 'openai', apiKey: 'k', model: 'm', baseUrl: 'http://x' });
  // 空 llmCtx → 兜底（至少解析出 provider/baseUrl 结构，不抛错）
  const fallback = vision.resolveLlmContext(undefined);
  assert.ok(fallback.provider, '兜底应解析出 provider');
  assert.ok('baseUrl' in fallback);
  // 仅 baseUrl（无 provider）也应采用 llmCtx
  const baseOnly = vision.resolveLlmContext({ baseUrl: 'http://local:1234', model: 'local-model' });
  assert.strictEqual(baseOnly.baseUrl, 'http://local:1234');
  assert.strictEqual(baseOnly.provider, 'openai', '无 provider 缺省 openai-compat');
});

// ══════════ P0-1 商品档案 schema ══════════

test('P0-1 POST/PUT /products 持久化 key_features/aliases（归一化）', async () => {
  const r = await api('POST', '/products', {
    code: 'KF-001', name: '特征测试',
    key_features: [' 特征A ', '', '特征B', '特征C', '特征D'], // 空行去、trim
    aliases: [' 别名1 ', '别名1', '别名2', '别名2'],           // 去空、大小写不敏感去重
  });
  assert.strictEqual(r.status, 200);
  const p = r.json.product;
  assert.deepStrictEqual(p.key_features, ['特征A', '特征B', '特征C', '特征D']);
  assert.deepStrictEqual(p.aliases, ['别名1', '别名2']);
  // 非数组不接受
  const bad = await api('POST', '/products', { code: 'KF-002', name: 'X', key_features: 'not-array', aliases: 'not-array' });
  assert.strictEqual(bad.status, 200);
  assert.deepStrictEqual(bad.json.product.key_features, [], '非数组 key_features 落空');
  assert.deepStrictEqual(bad.json.product.aliases, [], '非数组 aliases 落空');
  // PUT 更新 + keyFeaturesSource 校验（非法 ISO 忽略）
  const put = await api('PUT', `/products/${p.id}`, {
    key_features: ['新特征1'],
    keyFeaturesSource: { aiGeneratedAt: 'not-a-date', aiModel: 'fake' },
  });
  assert.strictEqual(put.status, 200);
  assert.deepStrictEqual(put.json.product.key_features, ['新特征1']);
  assert.strictEqual(put.json.product.keyFeaturesSource, undefined, '非法来源标记被忽略（防伪造）');
  const put2 = await api('PUT', `/products/${p.id}`, {
    keyFeaturesSource: { aiGeneratedAt: new Date().toISOString(), aiModel: 'gpt-4o', aiProvider: 'openai' },
  });
  assert.strictEqual(put2.json.product.keyFeaturesSource.aiModel, 'gpt-4o', '合法来源标记可保存');
});

test('P0-1 旧商品无字段读回不报错', async () => {
  const map = store.readProducts();
  map.p_legacy_vis = { id: 'p_legacy_vis', code: 'LEGACY-V', name: '旧商品' };
  store.writeProducts(map);
  const r = await api('GET', '/products/p_legacy_vis');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.product.key_features, undefined, '读路径不强制缺省（识别侧用 || [] 兜底）');
  // 识别目录读取应兜底为空数组不抛错
  const res = await vision.identifyProduct({ imageUrl: null, llmCtx: { provider: 'openai', baseUrl: llmUrl, apiKey: 'k', model: 'm' } });
  assert.ok(res.ok === false, '非法 imageUrl 返回错误不抛异常');
});

// ══════════ P0-4 API 契约 / 上传 ══════════

test('P0-4 /vision/upload + 静态读 + capabilities probe', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([PNG_BUF]), 'in.png');
  const up = await fetch(`${base}/vision/upload`, { method: 'POST', body: fd });
  assert.strictEqual(up.status, 200);
  const uj = await up.json();
  assert.match(uj.url, /^\/api\/inventory\/vision-input\/[0-9a-f-]{36}\.png$/);
  // 静态读回图片字节
  const read = await fetch(`http://127.0.0.1:${srv.address().port}${uj.url}`);
  assert.strictEqual(read.status, 200);
  assert.strictEqual(read.headers.get('content-type'), 'image/png');
  const body = new Uint8Array(await read.arrayBuffer());
  assert.strictEqual(body[0], 0x89, 'PNG 魔数');
  // 非法类型 400
  const bad = new FormData();
  bad.append('file', new Blob([Buffer.alloc(64, 0x4d)]), 'evil.jpg');
  const badRes = await fetch(`${base}/vision/upload`, { method: 'POST', body: bad });
  assert.strictEqual(badRes.status, 400);
  // 缺 file 400
  const noFile = new FormData();
  const noRes = await fetch(`${base}/vision/upload`, { method: 'POST', body: noFile });
  assert.strictEqual(noRes.status, 400);
  // capabilities：vision 恒 probe + lastProbe 字段
  const cap = await api('GET', '/capabilities');
  assert.strictEqual(cap.json.capabilities.vision, 'probe');
  assert.ok('lastProbe' in cap.json.capabilities);
});

// ══════════ P0-2 特征生成 ══════════

test('P0-2 /vision/features：≤6 条特征 + source 来源标记 + 不写库', async () => {
  const url = await uploadVisionImage();
  llmScenario = 'success';
  llmPayload = JSON.stringify({ key_features: ['圆形主体，直径约25mm', '银色金属材质，表面光滑', '中心带十字凹槽', '重量约5克', '边缘倒角', '反面有型号刻字'] });
  const r = await api('POST', '/vision/features', { imageUrl: url, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.ok, true);
  assert.ok(Array.isArray(r.json.keyFeatures) && r.json.keyFeatures.length <= 6);
  assert.ok(r.json.keyFeatures.length >= 1);
  assert.ok(r.json.source.aiGeneratedAt, '来源标记带 aiGeneratedAt');
  assert.strictEqual(r.json.source.aiModel, 'mock-vision');
  // 不写库：无商品被改动（key_features 保持原样）
  const prod = await api('GET', `/products/${productIds[0]}`);
  assert.deepStrictEqual(prod.json.product.key_features, ['圆形主体，直径约25mm', '银色金属材质'], '特征生成不自动写库');
  // unsupported 友好报错 422
  llmScenario = 'unsupported';
  const r2 = await api('POST', '/vision/features', { imageUrl: url, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r2.status, 422);
  assert.match(r2.json.error, /不支持看图识别|支持视觉/);
  llmScenario = 'success';
});

// ══════════ P0-3 识别 ══════════

test('P0-3 /vision/identify：top-3 置信度降序 + 候选数据形状', async () => {
  const url = await uploadVisionImage();
  llmScenario = 'success';
  llmPayload = JSON.stringify({ candidates: [
    { productId: productIds[1], confidence: 0.71, matchReason: '方形主体与档案一致' },
    { productId: productIds[0], confidence: 0.92, matchReason: '圆形主体+银色金属与档案特征一致' },
    { productId: productIds[2], confidence: 0.45, matchReason: '颜色接近' },
  ] });
  const r = await api('POST', '/vision/identify', { imageUrl: url, limit: 3, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.status, 'ok');
  assert.strictEqual(r.json.candidates.length, 3);
  // 置信度降序
  const confs = r.json.candidates.map((c) => c.confidence);
  assert.deepStrictEqual(confs, [...confs].sort((a, b) => b - a), '按置信度降序');
  assert.strictEqual(r.json.candidates[0].productId, productIds[0]);
  // 候选形状（P0-4 API 契约）
  const c0 = r.json.candidates[0];
  for (const k of ['productId', 'name', 'code', 'barcode', 'confidence', 'level', 'matchReason', 'imageUrl', 'thumbUrl', 'imageCompared', 'stock', 'totalQty', 'keyFeatures']) {
    assert.ok(k in c0, `候选缺字段 ${k}`);
  }
  assert.strictEqual(c0.level, 'high');
  assert.strictEqual(c0.imageCompared, true, '有缩略图 → 视觉比对');
  assert.strictEqual(c0.totalQty, 10, 'A-001 期初 10 件');
  assert.ok(c0.thumbUrl, '候选带 thumbUrl');
  assert.ok(c0.keyFeatures.length >= 1, '候选带 keyFeatures');
  assert.ok(c0.stock && c0.stock[warehouseId] === 10, '候选带各仓库存');
  // 色标阈值
  assert.strictEqual(r.json.candidates[1].level, 'medium', '0.71 → medium(黄)');
  assert.strictEqual(r.json.candidates[2].level, 'low', '0.45 → low(红)');
  // probed 实际调用即能力探测
  assert.ok(r.json.probed && r.json.probed.status === 'ok');
  // limit 上限 5 / 默认 3
  const rl = await api('POST', '/vision/identify', { imageUrl: url, limit: 99, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.ok(rl.json.candidates.length <= 5, 'limit 最大 5');
});

test('P0-3 识别 unsupported：友好报错（422）不吞错', async () => {
  const url = await uploadVisionImage();
  llmScenario = 'unsupported';
  const r = await api('POST', '/vision/identify', { imageUrl: url, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 422);
  assert.strictEqual(r.json.ok, false);
  assert.strictEqual(r.json.status, 'unsupported');
  assert.match(r.json.error, /不支持看图识别/);
  assert.strictEqual(r.json.probed.status, 'unsupported', 'probe 记录 unsupported');
});

test('P0-3 识别 timeout：超时 504 + 可重试提示', async () => {
  const url = await uploadVisionImage();
  llmScenario = 'timeout';
  const r = await api('POST', '/vision/identify', { imageUrl: url, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 504);
  assert.strictEqual(r.json.status, 'timeout');
  assert.match(r.json.error, /超时/);
  llmScenario = 'success';
});

test('P0-3 识别 no_match：空候选提示建档（200 + status:no_match）', async () => {
  const url = await uploadVisionImage();
  llmScenario = 'success';
  llmPayload = JSON.stringify({ candidates: [] });
  const r = await api('POST', '/vision/identify', { imageUrl: url, provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.status, 'no_match');
  assert.deepStrictEqual(r.json.candidates, []);
  assert.match(r.json.message, /建档/);
});

test('P0-3 识别 400：imageUrl 缺失/非法', async () => {
  const r = await api('POST', '/vision/identify', { provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.json.ok, false);
  const r2 = await api('POST', '/vision/identify', { imageUrl: '/api/inventory/product-images/../package.json', provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  assert.strictEqual(r2.status, 400, '穿越路径非法');
});

// ══════════ P1-2 盘点批量核对 ══════════

test('P1-2 /vision/stocktake：diff口径 + <0.6 单列待人工 + 并发', async () => {
  // 两张图：图1 命中 A-001（0.92 高置信）；图2 低置信（0.45 → 待人工）
  const url1 = await uploadVisionImage();
  const url2 = await uploadVisionImage();
  llmScenario = 'success';
  llmQueue = [
    JSON.stringify({ candidates: [{ productId: productIds[0], confidence: 0.92, matchReason: '匹配' }] }),
    JSON.stringify({ candidates: [{ productId: productIds[0], confidence: 0.45, matchReason: '疑似但低置信' }] }),
  ];

  const r = await api('POST', '/vision/stocktake', { imageUrls: [url1, url2], provider: 'openai', apiKey: 'k', model: 'mock-vision', baseUrl: llmUrl });
  llmQueue = null;

  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.rows.length, 2, '每张图一行');
  const matched = r.json.rows.find((x) => x.status === 'matched');
  const pending = r.json.rows.find((x) => x.status === 'pending');
  assert.ok(matched && pending, '低置信单列待人工，不静默跳过');
  // diff = 识别数量 − 账面数量（识别数默认 1，A-001 账面 10）
  assert.strictEqual(matched.identifiedQty, 1);
  assert.strictEqual(matched.bookQty, 10);
  assert.strictEqual(matched.diff, -9, 'diff = 识别数 − 账面数');
  assert.strictEqual(pending.identifiedQty, 1);
  assert.strictEqual(pending.bookQty, null, '待人工行账面为 null');
  assert.ok(String(pending.note).includes('待人工'), '待人工行注明原因');
  assert.strictEqual(r.json.summary.total, 2);
  assert.strictEqual(r.json.summary.matched, 1);
  assert.strictEqual(r.json.summary.pending, 1);
  assert.strictEqual(r.json.summary.totalDiff, -9);
});

test('P1-2 /vision/draft：一键生成盘点单草稿（createdBy:ai、DRAFT、不过账）', async () => {
  const r = await api('POST', '/vision/draft', {
    type: 'stocktake',
    items: [{ productId: productIds[0], qty: 2 }], // 盘盈 2
    source: { source: 'vision_stocktake', batchId: 'stk-test' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const doc = r.json.document;
  assert.strictEqual(doc.type, 'stocktake');
  assert.strictEqual(doc.status, 'draft', '只建草稿');
  assert.strictEqual(doc.createdBy, 'ai', 'createdBy:ai 标记');
  assert.ok(String(doc.aiContext).includes('vision_stocktake'), 'aiContext 带识别来源');
  assert.strictEqual(doc.items[0].qty, 2);
  assert.strictEqual(doc.postedAt, null, '不过账');
  assert.match(r.json.message, /草稿需人工/);
  // 未知类型 400
  const bad = await api('POST', '/vision/draft', { type: 'nope', items: [] });
  assert.strictEqual(bad.status, 400);
});

test('P1-2 识别→建单草稿（T05）：createdBy:ai + DRAFT 红线', async () => {
  const r = await api('POST', '/vision/draft', {
    type: 'purchase_receipt',
    items: [{ productId: productIds[0], qty: 5 }],
    source: { source: 'vision_identify', productId: productIds[0], confidence: 0.92 },
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.document.status, 'draft');
  assert.strictEqual(r.json.document.createdBy, 'ai');
  assert.ok(String(r.json.document.aiContext).includes('vision_identify'));
});

test('P0-1 上传带 thumb：双写 thumbUrl + 删除级联删 thumb', async () => {
  const p = await api('POST', '/products', { code: 'THUMB-1', name: '缩略图测试' });
  const pid = p.json.product.id;
  const up = await uploadProductImage(pid, true);
  assert.ok(up.image.thumbUrl, '上传带 thumb → thumbUrl 双写');
  const thumbName = path.basename(up.image.thumbUrl);
  const thumbPath = path.join(images.productImagesDir(), thumbName);
  assert.ok(fs.existsSync(thumbPath), '缩略图文件落盘');
  // 删除图片 → 级联删 thumb
  await api('DELETE', `/products/${pid}/images/${up.image.id}`);
  assert.ok(!fs.existsSync(thumbPath), '删除主图级联删缩略图');
});
