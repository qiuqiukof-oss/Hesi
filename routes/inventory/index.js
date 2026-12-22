/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Router — 进销存 API（v1.2：模块自包含，路径相对，宿主决定挂载）
//
// 挂载（新版 v0.9.x）：
//   app.use('/api/inventory', requireToken, requireAuth, createInventoryRouter());
// 挂载（旧版 v0.8.1 及更早，保持 /api/inventory 前缀）：
//   app.use('/api', requireToken, requireAuth,
//     express.Router().use('/inventory', createInventoryRouter()));
//
// 权限：模块内 compat.guard 版本适配（新版方法级 / 旧版自带中间件）；
// 审批：compat.approvalBridge 能力探测——无 approvals（个人版）直接执行，
//       有 approvals（企业版）对敏感操作（作废/删除/大额过账）创建待审批
//       （P2 完整审批执行轮询，当前返回 pending 并写 audit）。
// ============================================================

'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const store = require('./store');
const domain = require('./domain');
const ledger = require('./ledger');
const accounts = require('./accounts');
const reports = require('./reports');
const importer = require('./import');
const exporter = require('./export');
const compat = require('./compat');
const images = require('./images');
const vision = require('./vision');
const visionInput = require('./vision-input');
const aiTools = require('./ai-tools');
const approvals = require('../../lib/approvals');

// 审批执行器注册：批准后由审批桥回调续跑（真挂起闭环，见 _approvalGate）。
// 执行器负责自己的并发锁/事务（ledger 内部 withLock）。
approvals.registerExecutors({
  'inventory:post': async (params) => {
    const d = store.readDocuments({ id: params.id })[0];
    if (!d) throw new Error('单据不存在');
    const r = await ledger.postDocument(d);
    return { document: r.doc, movements: r.movements.length };
  },
  'inventory:void': async (params) => {
    const r = await ledger.voidDocument(params.id, params.reason);
    return { document: r.doc };
  },
  'inventory:delete': async (params) => {
    const d = store.readDocuments({ id: params.id })[0];
    if (!d) throw new Error('单据不存在');
    const list = store.readMonth('documents', d.date).filter((x) => x.id !== d.id);
    store.writeMonth('documents', d.date, list);
    return { ok: true };
  },
});

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// ── P0-1 视觉档案字段归一化（服务端强制；非数组不接受；旧商品读回缺省 []）──
// key_features：逐条 trim、去空行、上限 20 条（防御）。
function normalizeKeyFeatures(v) {
  if (!Array.isArray(v)) return undefined;
  const out = [];
  for (const x of v) {
    const s = String(x == null ? '' : x).trim();
    if (s && out.length < 20) out.push(s);
  }
  return out;
}
// aliases：逐条 trim、去空、去重（大小写不敏感，保留首现大小写）、上限 20 条。
function normalizeAliases(v) {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set();
  const out = [];
  for (const x of v) {
    const s = String(x == null ? '' : x).trim();
    if (!s || out.length >= 20) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
// keyFeaturesSource：仅接受 { aiGeneratedAt(合法 ISO), aiModel?, aiProvider? }（防伪造来源标记）。
function normalizeFeaturesSource(v) {
  if (!v || typeof v !== 'object') return undefined;
  const at = String(v.aiGeneratedAt || '');
  if (!at || Number.isNaN(Date.parse(at))) return undefined;
  const out = { aiGeneratedAt: at };
  if (v.aiModel) out.aiModel = String(v.aiModel).slice(0, 200);
  if (v.aiProvider) out.aiProvider = String(v.aiProvider).slice(0, 100);
  return out;
}

// 视觉端点 LLM 配置解析：请求体可选 provider/apiKey/model/baseUrl（与 /api/chat 请求体同形态），
// 缺省返回 undefined → vision.resolveLlmContext 方案②（resolveForChat('chat') 兜底，单用户版≈当前会话模型）。
function resolveEndpointLlm(b) {
  if (!b || typeof b !== 'object') return undefined;
  const has = !!(b.provider || b.baseUrl);
  return has ? { provider: b.provider, apiKey: b.apiKey, model: b.model, baseUrl: b.baseUrl } : undefined;
}

// 审批闸：命中审批（敏感操作/超阈值）→ 返回 { pending: true, approvalId, summary } 挂起；
// 否则返回 null 直接执行。真挂起闭环：批准后由审批桥调用上面注册的执行器续跑。
function _approvalGate(req, action, summary, opts = {}) {
  const bridge = compat.approvalBridge();
  if (!bridge.hasApprovals) return null; // 无审批桥：直接执行（v0.8.0 缺 approvals 时 compat 既定降级）
  const authMode = (process.env.AUTH_MODE || 'local').toLowerCase();
  if (authMode !== 'enterprise') return null; // 本地模式自动放行
  const settings = store.readSettings();
  const threshold = Number(settings.approvalThresholdCents || 0);
  const sensitive = action === 'void' || action === 'delete';
  if (sensitive || (opts.amountCents && opts.amountCents >= threshold && threshold > 0)) {
    try {
      const approval = bridge.withOwnerApproval({ req, type: `inventory:${action}`, summary, action, params: opts.params });
      // 企业版 approvals 返回 { approvalId }，另一版本线返回 { id }——兼容两种结构
      const approvalId = (approval && (approval.approvalId || approval.id)) || null;
      if (approvalId) return { pending: true, approvalId, summary };
    } catch (e) {
      // 创建审批记录失败不阻断（fail-open 到直接执行 + audit）
    }
  }
  return null;
}

function createRouter() {
  const router = express.Router();
  // 启动即建数据目录（documents / movements / product-images，幂等）：保证
  // 商品图片持久目录在应用代码侧真正落盘（此前仅测试调用 ensureInit）。
  store.ensureInit();
  // 模块内权限（版本适配）
  router.use(compat.guard('workspaces:write', 'workspaces:read'));

  // ══════════ 基础资料 ══════════

  // v0.8.0 能力探测（增量：废除 env 静态开关）：
  // vision 恒 'probe'（能力探测式——实际调用一次，成功即支持；按钮常显，失败友好报错），
  // lastProbe 为上次识别/生成实际调用结果缓存（best-effort 内存）。
  router.get('/capabilities', (req, res) => {
    const lp = vision.getLastProbe();
    res.json({ ok: true, capabilities: { vision: 'probe', lastProbe: lp, barcodeDetector: false } });
  });

  // 商品图片上传（memoryStorage：校验失败无残留临时文件；≤5MB 无内存压力）
  // v0.8.0 增量：multipart 支持 file（主图）+ thumb（≤256px 缩略图，前端 canvas 生成）双写
  const uploadImg = multer({ storage: multer.memoryStorage(), limits: { fileSize: images.MAX_IMG_BYTES } });

  // 商品列表（分页/搜索/分类过滤）
  router.get('/products', (req, res) => {
    try {
      const map = store.readProducts();
      const { q, categoryId, type, page = '1', limit = '100' } = req.query;
      let list = Object.values(map);
      if (q) { const s = String(q).toLowerCase(); list = list.filter((p) => (p.name || '').toLowerCase().includes(s) || (p.code || '').toLowerCase().includes(s) || (p.barcode || '').includes(s)); }
      if (categoryId) list = list.filter((p) => p.categoryId === categoryId);
      if (type) list = list.filter((p) => p.type === type);
      const total = list.length;
      const p = Math.max(1, parseInt(page, 10) || 1);
      const lim = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
      res.json({ ok: true, total, page: p, limit: lim, items: list.slice((p - 1) * lim, p * lim) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 新建商品
  router.post('/products', (req, res) => {
    try {
      const b = req.body || {};
      if (!b.code || !b.name) return res.status(400).json({ ok: false, error: 'code 和 name 必填' });
      const map = store.readProducts();
      if (Object.values(map).some((p) => p.code === b.code)) return res.status(400).json({ ok: false, error: `商品编码已存在: ${b.code}` });
      const p = {
        id: uid('p'), code: String(b.code), name: String(b.name),
        barcode: b.barcode || '', categoryId: b.categoryId || '',
        type: b.type === 'assembly' || b.type === 'component' ? b.type : 'normal',
        unit: b.unit || '个', units: Array.isArray(b.units) ? b.units : [],
        purchasePriceCents: Number(b.purchasePriceCents) || 0,
        salePriceCents: Number(b.salePriceCents) || 0,
        minStock: Number(b.minStock) || 0, maxStock: Number(b.maxStock) || 0,
        // P0-1 视觉档案增量：key_features（AI 生成、人工可改）+ aliases（识别匹配用）
        key_features: normalizeKeyFeatures(b.key_features) || [],
        aliases: normalizeAliases(b.aliases) || [],
        stock: {}, isActive: true,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      map[p.id] = p;
      store.writeProducts(map);
      res.json({ ok: true, product: p });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 商品详情 / 更新 / 软删除
  // ⚠️ 路由顺序：/products/barcode/:barcode 与 /products/stock 必须注册在
  // /products/:id 之前，否则「stock」等字面路径段会被 :id 吞掉返回 404
  // （2026-08-14 修复：/products/stock 原注册在 :id 之后被遮蔽，快照接口不可达）。
  router.get('/products/stock', (req, res) => {
    const map = store.readProducts();
    const rows = Object.values(map).map((p) => ({ productId: p.id, name: p.name, code: p.code, stock: p.stock || {} }));
    res.json({ ok: true, items: rows });
  });

  router.get('/products/barcode/:barcode', (req, res) => {
    try {
      // Express 4 已对路径参数做一次 decodeURIComponent，这里直接取解码值避免二次解码
      const barcode = String(req.params.barcode || '').trim();
      if (!barcode) return res.status(400).json({ ok: false, error: 'barcode 不能为空' });
      const product = Object.values(store.readProducts()).find((p) => String(p.barcode || '').trim() === barcode);
      if (!product) return res.status(404).json({ ok: false, error: '未找到该条码商品' });
      res.json({ ok: true, product });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // P0-1 鉴权读图：path.basename 防穿越；Content-Type 由扩展名映射（对齐 routes/upload.js 写法）
  router.get('/product-images/:filename', (req, res) => {
    try {
      const name = path.basename(req.params.filename); // 防穿越
      const filepath = path.join(images.productImagesDir(), name);
      if (!fs.existsSync(filepath)) return res.status(404).json({ ok: false, error: '图片不存在' });
      res.setHeader('Content-Type', images.EXT_TO_MIME[images.extOf(name)] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.sendFile(filepath);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // P0-2 上传商品图片（multipart：file + label + 可选 thumb；扩展名 + 魔数双校验，首张自动主图）
  router.post('/products/:id/images', (req, res, next) => {
    uploadImg.fields([{ name: 'file', maxCount: 1 }, { name: 'thumb', maxCount: 1 }])(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ ok: false, error: `图片不能超过 ${Math.round(images.MAX_IMG_BYTES / 1024 / 1024)}MB` });
        return res.status(400).json({ ok: false, error: `上传解析失败: ${err.message}` });
      }
      next();
    });
  }, (req, res) => {
    try {
      const map = store.readProducts();
      const p = map[req.params.id];
      if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
      const file = (req.files && req.files.file && req.files.file[0]) || req.file || null;
      if (!file || !file.buffer) return res.status(400).json({ ok: false, error: 'file 必填（图片文件）' });
      const ext = images.extOf(file.originalname || '');
      if (!images.validateImage(file.buffer, ext)) {
        return res.status(400).json({ ok: false, error: '仅支持 jpg/png/webp 图片（扩展名与文件内容需一致）' });
      }
      p.images = p.images || [];
      if (p.images.length >= images.MAX_IMAGES_PER_PRODUCT) {
        return res.status(400).json({ ok: false, error: `图片数量已达上限（${images.MAX_IMAGES_PER_PRODUCT} 张）` });
      }
      // label 白名单：非法值落 ''（front/side/detail）
      const label = images.LABELS.includes(String(req.body.label || '')) ? String(req.body.label) : '';
      // v0.8.0 增量：可选 thumb 缩略图（前端 canvas 生成 ≤256px）双写 thumbUrl；缩略图同样双校验
      const thumbFile = (req.files && req.files.thumb && req.files.thumb[0]) || null;
      let thumbBuf = null;
      if (thumbFile && thumbFile.buffer && thumbFile.buffer.length) {
        if (images.validateImage(thumbFile.buffer, images.extOf(thumbFile.originalname || ext))) {
          thumbBuf = thumbFile.buffer;
        } else {
          // 缩略图非法：不阻断主图上传，仅丢弃 thumb（主图仍成功）
          console.warn('[inventory] thumb 校验失败已忽略:', thumbFile.originalname);
        }
      }
      const { filename, size, thumbFilename } = images.writeImageBufferWithThumb(file.buffer, ext, thumbBuf);
      // 主图互斥：无图时首张自动主图；客户端可指定 primary=true 让新图成为主图（其余图 primary 置 false）
      const wantPrimary = p.images.length === 0 || String(req.body.primary) === 'true';
      if (wantPrimary && p.images.length) p.images.forEach((i) => { i.primary = false; });
      const image = images.toImageRecord({
        id: path.basename(filename, path.extname(filename)), // uuid（文件名去 ext）
        url: images.imageUrlOf(filename),
        thumbUrl: thumbFilename ? images.imageUrlOf(thumbFilename) : '',
        label,
        primary: wantPrimary,
        createdAt: new Date().toISOString(),
      });
      p.images.push(image);
      p.updatedAt = new Date().toISOString();
      store.writeProducts(map);
      res.json({ ok: true, image, product: p, size });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // P1-2 删除图片：先摘元数据（原子写）、后删文件（失败静默降级）；删主图自动提升剩余首张
  router.delete('/products/:id/images/:imageId', (req, res) => {
    try {
      const map = store.readProducts();
      const p = map[req.params.id];
      if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
      p.images = p.images || [];
      const idx = p.images.findIndex((i) => i.id === req.params.imageId);
      if (idx === -1) return res.status(404).json({ ok: false, error: '图片不存在' });
      const [removed] = p.images.splice(idx, 1);
      if (removed.primary && p.images.length) p.images[0].primary = true; // 自动升主图
      p.updatedAt = new Date().toISOString();
      store.writeProducts(map);                 // 先元数据
      images.deleteImageFile(removed.url || ''); // 后删文件（内部 path.basename 防穿越，失败静默）
      res.json({ ok: true, product: p });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // P1-2 设主图：primary 互斥（其余置 false）
  router.post('/products/:id/images/:imageId/primary', (req, res) => {
    try {
      const map = store.readProducts();
      const p = map[req.params.id];
      if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
      p.images = p.images || [];
      if (!p.images.some((i) => i.id === req.params.imageId)) return res.status(404).json({ ok: false, error: '图片不存在' });
      p.images.forEach((i) => { i.primary = (i.id === req.params.imageId); });
      p.updatedAt = new Date().toISOString();
      store.writeProducts(map);
      res.json({ ok: true, product: p });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  router.get('/products/:id', (req, res) => {
    const p = store.readProducts()[req.params.id];
    if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
    res.json({ ok: true, product: p });
  });
  router.put('/products/:id', (req, res) => {
    try {
      const map = store.readProducts();
      const p = map[req.params.id];
      if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
      const b = req.body || {};
      for (const k of ['name', 'barcode', 'categoryId', 'unit', 'units']) if (b[k] !== undefined) p[k] = b[k];
      for (const k of ['purchasePriceCents', 'salePriceCents', 'minStock', 'maxStock']) if (b[k] !== undefined) p[k] = Number(b[k]) || 0;
      // P0-1 视觉档案增量：key_features / aliases 服务端归一化（旧商品缺省 []，不报错）
      const kf = normalizeKeyFeatures(b.key_features);
      if (kf !== undefined) p.key_features = kf;
      const al = normalizeAliases(b.aliases);
      if (al !== undefined) p.aliases = al;
      // keyFeaturesSource 来源标记：仅接受含合法 ISO aiGeneratedAt 的对象（防伪造来源标记）
      const src = normalizeFeaturesSource(b.keyFeaturesSource);
      if (src !== undefined) p.keyFeaturesSource = src;
      // 图片元数据更新（v0.8.0 增量）：仅允许按 id 更新已存在记录的 label/primary，
      // 新 id / 新 url 一律忽略——图片新增/替换只能走 POST /products/:id/images。
      if (Array.isArray(b.images)) {
        const byId = new Map((p.images || []).map((i) => [i.id, i]));
        for (const cand of b.images) {
          const cur = cand && byId.get(String(cand.id || ''));
          if (!cur) continue; // 未知 id 忽略（不可新增/替换图片）
          cur.label = images.LABELS.includes(String(cand.label || '')) ? String(cand.label) : '';
          if (typeof cand.primary === 'boolean') {
            if (cand.primary) (p.images || []).forEach((i) => { i.primary = (i.id === cur.id); }); // 主图互斥
            else cur.primary = false;
          }
        }
      }
      p.updatedAt = new Date().toISOString();
      store.writeProducts(map);
      res.json({ ok: true, product: p });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.delete('/products/:id', (req, res) => {
    try {
      const map = store.readProducts();
      const p = map[req.params.id];
      if (!p) return res.status(404).json({ ok: false, error: '商品不存在' });
      // 被单据引用时禁止硬删，只能停用
      const used = store.readDocuments({}).some((d) => d.status !== 'draft' && d.items.some((it) => it.productId === p.id));
      if (used) { p.isActive = false; p.updatedAt = new Date().toISOString(); store.writeProducts(map); return res.json({ ok: true, disabled: true, product: p }); }
      delete map[p.id];
      store.writeProducts(map);
      // 硬删商品：先摘元数据、后清理图片物理文件（孤儿文件防泄漏；失败静默降级 + warn）
      for (const im of (p.images || [])) images.deleteImageFile(im.url || '');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ══════════ AI 视觉档案（v0.8.0 增量：inventory_vision_archive） ══════════

  // 识别/特征生成图上传（multipart file；前端已压缩 ≤768/1280px；落盘 vision-input/ 临时目录）
  const uploadVision = multer({ storage: multer.memoryStorage(), limits: { fileSize: visionInput.MAX_VISION_BYTES } });
  router.post('/vision/upload', (req, res, next) => {
    uploadVision.single('file')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ ok: false, error: `图片不能超过 ${Math.round(visionInput.MAX_VISION_BYTES / 1024 / 1024)}MB` });
        return res.status(400).json({ ok: false, error: `上传解析失败: ${err.message}` });
      }
      next();
    });
  }, (req, res) => {
    try {
      const file = req.file;
      if (!file || !file.buffer) return res.status(400).json({ ok: false, error: 'file 必填（图片文件）' });
      const r = visionInput.writeVisionBuffer(file.buffer, file.originalname || '');
      res.json({ ok: true, url: r.url });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // 识别输入图静态读（basename 防穿越；private cache）
  router.get('/vision-input/:filename', visionInput.serveFile);

  // 识别（结构化 JSON 给前端按钮；双入口之 HTTP 端点）
  router.post('/vision/identify', async (req, res) => {
    try {
      const b = req.body || {};
      const r = await vision.identifyProduct({ imageUrl: b.imageUrl, limit: b.limit, llmCtx: resolveEndpointLlm(b) });
      if (!r.ok) {
        const statusCode = r.status === 'unsupported' ? 422 : (r.status === 'timeout' ? 504 : 400);
        return res.status(statusCode).json(r);
      }
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 特征生成（不自动写库；返回 keyFeatures + source 供前端人工 PUT 保存）
  router.post('/vision/features', async (req, res) => {
    try {
      const b = req.body || {};
      const r = await vision.generateFeatures({ imageUrl: b.imageUrl, llmCtx: resolveEndpointLlm(b) });
      if (!r.ok) {
        const statusCode = r.status === 'unsupported' ? 422 : (r.status === 'timeout' ? 504 : 400);
        return res.status(statusCode).json(r);
      }
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 盘点批量核对（≤50 张，服务端并发 3，逐张识别；<0.6 单列待人工）
  router.post('/vision/stocktake', async (req, res) => {
    try {
      const b = req.body || {};
      const r = await vision.stocktakeDiff({ imageUrls: b.imageUrls, limit: b.limit, llmCtx: resolveEndpointLlm(b) });
      if (!r.ok) {
        const statusCode = r.status === 'unsupported' ? 422 : (r.status === 'timeout' ? 504 : 400);
        return res.status(statusCode).json(r);
      }
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 一键生成单据草稿（识别确认后；复用 ai-tools.createDocumentDraft 核心：
  // createdBy:'ai' + aiContext 来源标记 + DRAFT 状态，AI 不自动过账红线不变）
  router.post('/vision/draft', async (req, res) => {
    try {
      const b = req.body || {};
      if (!b.type) return res.status(400).json({ ok: false, error: 'type 必填' });
      const r = await aiTools.createDocumentDraft({
        type: b.type,
        items: b.items || [],
        partnerName: b.partnerName, partnerId: b.partnerId,
        warehouseId: b.warehouseId, toWarehouseId: b.toWarehouseId,
        date: b.date, remark: b.remark,
        aiContext: b.aiContext || (b.source ? JSON.stringify(b.source) : 'vision'),
      });
      if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
      res.json({
        ok: true,
        document: r.doc,
        message: `已创建${domain.ruleOf(r.doc.type).name}草稿 ${r.doc.no}。注意：草稿需人工在进销存页面确认后过账。`,
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 分类树
  router.get('/categories', (req, res) => res.json({ ok: true, items: store.readCategories() }));
  router.post('/categories', (req, res) => {
    try {
      const b = req.body || {};
      if (!b.name) return res.status(400).json({ ok: false, error: 'name 必填' });
      const list = store.readCategories();
      const c = { id: uid('c'), name: String(b.name), parentId: b.parentId || '', createdAt: new Date().toISOString() };
      list.push(c);
      store.writeCategories(list);
      res.json({ ok: true, category: c });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 仓库
  router.get('/warehouses', (req, res) => res.json({ ok: true, items: Object.values(store.readWarehouses()) }));
  router.post('/warehouses', (req, res) => {
    try {
      const b = req.body || {};
      if (!b.name) return res.status(400).json({ ok: false, error: 'name 必填' });
      const map = store.readWarehouses();
      const w = { id: uid('wh'), name: String(b.name), code: b.code || '', isActive: true, createdAt: new Date().toISOString() };
      map[w.id] = w;
      store.writeWarehouses(map);
      res.json({ ok: true, warehouse: w });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 往来单位（供应商/客户）
  router.get('/partners', (req, res) => {
    const { kind, q } = req.query;
    let list = Object.values(store.readPartners());
    if (kind) list = list.filter((p) => p.kind === kind);
    if (q) { const s = String(q).toLowerCase(); list = list.filter((p) => (p.name || '').toLowerCase().includes(s)); }
    res.json({ ok: true, items: list });
  });
  router.post('/partners', (req, res) => {
    try {
      const b = req.body || {};
      if (!b.name) return res.status(400).json({ ok: false, error: 'name 必填' });
      const map = store.readPartners();
      const pt = {
        id: uid('ptn'), kind: b.kind === 'supplier' ? 'supplier' : 'customer',
        name: String(b.name), contact: b.contact || '', phone: b.phone || '', address: b.address || '',
        openingReceivableCents: Number(b.openingReceivableCents) || 0,
        openingPayableCents: Number(b.openingPayableCents) || 0,
        creditLimitCents: Number(b.creditLimitCents) || 0,
        isActive: true, createdAt: new Date().toISOString(),
      };
      map[pt.id] = pt;
      store.writePartners(map);
      res.json({ ok: true, partner: pt });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // BOM 配方
  router.get('/boms', (req, res) => res.json({ ok: true, items: store.readBoms() }));
  router.put('/boms/:productId', (req, res) => {
    try {
      const map = store.readBoms();
      const b = req.body || {};
      if (!Array.isArray(b.items)) return res.status(400).json({ ok: false, error: 'items 必填（配件数组）' });
      map[req.params.productId] = b.items.map((it) => ({ componentId: it.componentId, qty: Number(it.qty) }))
        .filter((it) => it.componentId && it.qty > 0);
      store.writeBoms(map);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.get('/products/:id/bom', (req, res) => {
    const boms = store.readBoms();
    const components = boms[req.params.id] || [];
    const referencedBy = Object.entries(boms).filter(([, items]) => items.some((it) => it.componentId === req.params.id)).map(([pid]) => pid);
    res.json({ ok: true, components, referencedBy });
  });

  // 设置
  router.get('/settings', (req, res) => res.json({ ok: true, settings: store.readSettings() }));
  router.put('/settings', (req, res) => {
    try {
      const cur = store.readSettings();
      const b = req.body || {};
      for (const k of ['defaultWarehouseId', 'allowNegativeStock', 'approvalThresholdCents', 'prefixes', 'units']) {
        if (b[k] !== undefined) cur[k] = b[k];
      }
      store.writeSettings(cur);
      res.json({ ok: true, settings: cur });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ══════════ 单据 ══════════

  // 列表（多条件）
  router.get('/documents', (req, res) => {
    try {
      const { type, status, from, to, page = '1', limit = '50' } = req.query;
      let list = store.readDocuments({ type, status, from, to });
      list = list.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const total = list.length;
      const p = Math.max(1, parseInt(page, 10) || 1);
      const lim = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
      res.json({ ok: true, total, page: p, limit: lim, items: list.slice((p - 1) * lim, p * lim) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 创建草稿（自动编号）
  router.post('/documents', async (req, res) => {
    try {
      const b = req.body || {};
      if (!b.type) return res.status(400).json({ ok: false, error: 'type 必填' });
      domain.validateDocBasics(b);
      const date = b.date || new Date().toISOString().slice(0, 10);
      const no = await store.withLock('inv:seq', () => domain.nextDocNo(b.type, date));
      const doc = {
        id: uid('doc'), no, type: b.type, status: domain.DRAFT,
        partnerId: b.partnerId || '', warehouseId: b.warehouseId || '',
        toWarehouseId: b.toWarehouseId || '',
        date, refNo: b.refNo || '', remark: b.remark || '',
        assemblyFeeCents: Number(b.assemblyFeeCents) || 0,
        items: b.items.map((it) => ({
          productId: it.productId,
          qty: Number(it.qty),
          unitPriceCents: Number(it.unitPriceCents) || 0,
          amountCents: domain.lineAmountCents(it.qty, it.unitPriceCents),
          costCents: 0,
        })),
        totals: { amountCents: b.items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents), 0), taxCents: 0 },
        settleAmountCents: b.items.reduce((s, it) => s + domain.lineAmountCents(it.qty, it.unitPriceCents), 0),
        createdBy: (req.user && (req.user.username || req.user.id)) || 'admin',
        createdAt: new Date().toISOString(),
        postedAt: null, voidedAt: null, voidReason: '',
      };
      store.writeDocument(doc);
      res.json({ ok: true, document: doc });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // 详情 / 更新草稿 / 删除草稿
  router.get('/documents/:id', (req, res) => {
    const d = store.readDocuments({ id: req.params.id })[0];
    if (!d) return res.status(404).json({ ok: false, error: '单据不存在' });
    res.json({ ok: true, document: d });
  });
  router.put('/documents/:id', (req, res) => {
    try {
      const d = store.readDocuments({ id: req.params.id })[0];
      if (!d) return res.status(404).json({ ok: false, error: '单据不存在' });
      if (d.status !== domain.DRAFT) return res.status(400).json({ ok: false, error: '只有草稿可修改' });
      const b = req.body || {};
      if (b.items) {
        const copy = { ...d, ...b, items: b.items };
        domain.validateDocBasics(copy);
        d.items = copy.items.map((it) => ({ ...it, amountCents: domain.lineAmountCents(it.qty, it.unitPriceCents) }));
        d.totals = { amountCents: d.items.reduce((s, it) => s + it.amountCents, 0), taxCents: 0 };
        d.settleAmountCents = d.totals.amountCents;
      }
      for (const k of ['partnerId', 'warehouseId', 'toWarehouseId', 'date', 'refNo', 'remark', 'assemblyFeeCents']) {
        if (b[k] !== undefined) d[k] = b[k];
      }
      store.writeDocument(d);
      res.json({ ok: true, document: d });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });
  router.delete('/documents/:id', (req, res) => {
    try {
      const d = store.readDocuments({ id: req.params.id })[0];
      if (!d) return res.status(404).json({ ok: false, error: '单据不存在' });
      if (d.status !== domain.DRAFT) return res.status(400).json({ ok: false, error: '只有草稿可删除' });
      // 草稿删除：从月份文件移除
      const list = store.readMonth('documents', d.date).filter((x) => x.id !== d.id);
      store.writeMonth('documents', d.date, list);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 过账
  router.post('/documents/:id/post', async (req, res) => {
    try {
      const d = store.readDocuments({ id: req.params.id })[0];
      if (!d) return res.status(404).json({ ok: false, error: '单据不存在' });
      const total = d.items.reduce((s, it) => s + Number(it.amountCents || 0), 0);
      const gate = _approvalGate(req, 'post', `过账单据 ${d.no}`, { params: { id: d.id }, amountCents: total });
      if (gate) return res.json({ ok: true, pending: true, approvalId: gate.approvalId, message: `已提交审批，待批准后过账：${gate.summary}` });
      const r = await ledger.postDocument(d);
      res.json({ ok: true, document: r.doc, movements: r.movements.length });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // 作废/红冲（必填原因；强制审批）
  router.post('/documents/:id/void', async (req, res) => {
    try {
      const b = req.body || {};
      if (!b.reason || !String(b.reason).trim()) return res.status(400).json({ ok: false, error: '作废必须填写原因' });
      const d = store.readDocuments({ id: req.params.id })[0];
      if (!d) return res.status(404).json({ ok: false, error: '单据不存在' });
      const gate = _approvalGate(req, 'void', `作废单据 ${d.no}（${b.reason}）`, { params: { id: d.id, reason: b.reason } });
      if (gate) return res.json({ ok: true, pending: true, approvalId: gate.approvalId, message: `作废已提交审批：${gate.summary}` });
      const r = await ledger.voidDocument(d.id, b.reason);
      res.json({ ok: true, document: r.doc });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // ══════════ 库存与流水 ══════════
  router.get('/movements', (req, res) => {
    try {
      const { productId, warehouseId, from, to, page = '1', limit = '100' } = req.query;
      let list = store.readMovements({ productId, warehouseId, from, to });
      list = list.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      const total = list.length;
      const p = Math.max(1, parseInt(page, 10) || 1);
      const lim = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
      res.json({ ok: true, total, page: p, limit: lim, items: list.slice((p - 1) * lim, p * lim) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  router.get('/alerts/low-stock', (req, res) => res.json({ ok: true, items: reports.lowStockAlerts() }));

  router.post('/recompute', (req, res) => {
    try {
      const acc = accounts.recomputeAccounts();
      res.json({ ok: true, accounts: acc });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ══════════ 审批（老板面板 API：待审批列表 / 批准 / 驳回 / 撤销） ══════════
  function isBoss(req) {
    const role = (req.user || req.sessionUser || {}).role;
    return role === 'admin' || role === 'leader';
  }
  router.get('/approvals', (req, res) => {
    try {
      if (!isBoss(req)) return res.status(403).json({ ok: false, error: '仅管理员/负责人可查看审批' });
      const { status = 'pending' } = req.query;
      res.json({ ok: true, status, items: approvals.list({ status }) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.post('/approvals/:id/approve', async (req, res) => {
    try {
      if (!isBoss(req)) return res.status(403).json({ ok: false, error: '仅管理员/负责人可审批' });
      const by = (req.user || req.sessionUser || {}).username || 'unknown';
      const r = await approvals.approve(req.params.id, { by, reason: (req.body || {}).reason });
      res.json(r);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });
  router.post('/approvals/:id/reject', (req, res) => {
    try {
      if (!isBoss(req)) return res.status(403).json({ ok: false, error: '仅管理员/负责人可审批' });
      const by = (req.user || req.sessionUser || {}).username || 'unknown';
      const r = approvals.reject(req.params.id, { by, reason: (req.body || {}).reason || '驳回' });
      res.json(r);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });
  router.post('/approvals/:id/cancel', (req, res) => {
    try {
      const by = (req.user || req.sessionUser || {}).username || 'unknown';
      const r = approvals.cancel(req.params.id, { by });
      res.json(r);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // ══════════ 批量导入（CSV：商品/往来/期初库存） ══════════
  router.post('/import/preview', (req, res) => {
    try {
      const b = req.body || {};
      if (!importer.KIND_COLUMNS[b.kind]) return res.status(400).json({ ok: false, error: `未知导入类型: ${b.kind}（可选 ${Object.keys(importer.KIND_COLUMNS).join('/')}）` });
      const r = importer.preview(b.kind, b.csvText || '');
      res.json({ ok: true, kind: b.kind, columns: importer.KIND_COLUMNS[b.kind], ...r });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.post('/import/commit', async (req, res) => {
    try {
      const b = req.body || {};
      if (!importer.KIND_COLUMNS[b.kind] || !b.preview) return res.status(400).json({ ok: false, error: 'kind 与 preview 必填' });
      const r = await importer.commit(b.kind, b.preview, { batchId: b.batchId });
      res.json({ ok: true, kind: b.kind, ...r });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ══════════ CSV 导出（与导入模板互逆；商品/往来/期初/单据/流水） ══════════
  router.get('/export', (req, res) => {
    try {
      const kind = String(req.query.kind || 'product');
      const { filename, csv } = exporter.exportCsv(kind);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
      res.send(`\uFEFF${  csv}`); // UTF-8 BOM：Excel 中文不乱码
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // ══════════ 报表 ══════════
  router.get('/reports/summary', (req, res) => {
    try { res.json({ ok: true, rows: reports.summary(req.query) }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.get('/reports/sales', (req, res) => {
    try { res.json({ ok: true, ...reports.sales(req.query) }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.get('/reports/purchase', (req, res) => {
    try { res.json({ ok: true, ...reports.purchase(req.query) }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.get('/reports/accounts', (req, res) => {
    try {
      const acc = store.readAccounts();
      const aging = accounts.agingByPartner(req.query.asOf);
      res.json({ ok: true, accounts: acc, aging });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
  router.get('/dashboard', (req, res) => {
    try { res.json({ ok: true, ...reports.dashboard() }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 路由遮蔽防御检查（审查建议 #1）：字面路由被 :param 吞掉会静默 404。
  // 默认告警；HESI_STRICT_ROUTES=1 时抛错（CI 卡死防回归）。
  const { shadowCheck } = require('../../lib/route-guard');
  shadowCheck(router);

  return router;
}

module.exports = { createRouter };
