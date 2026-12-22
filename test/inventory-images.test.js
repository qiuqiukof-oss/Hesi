/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 商品图片录入（含扫码）测试：
//   1. images.js 单测：魔数校验 / 双校验 / 文件读写 / 穿越防护 / record 工厂
//   2. HTTP 集成：扫码定位 / 上传（首图主图、伪扩展名拦截、超限拒绝）/
//      删除（元数据+物理文件）/ 设主图互斥 / 标签持久化 / 能力探测
// 风格对齐 test/access-auth.test.js（node:test + node:assert，CommonJS）。
// ============================================================

'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-inv-images-'));
process.env.HESI_DATA_DIR = tmp;

const images = require('../routes/inventory/images.js');
const store = require('../routes/inventory/store.js');
const { createRouter } = require('../routes/inventory/index.js');

// 最小合法图片缓冲（魔数 + 填充，满足 magicOf 的 ≥12 字节读取）
const JPEG_BUF = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 0)]);
const PNG_BUF = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(56, 0),
]);
const WEBP_BUF = Buffer.concat([
  Buffer.from([0x52, 0x49, 0x46, 0x46]), // RIFF
  Buffer.alloc(4, 0),
  Buffer.from([0x57, 0x45, 0x42, 0x50]), // WEBP
  Buffer.alloc(48, 0),
]);

let srv;
let base;
let root;
let productId;

before(async () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { req.user = { username: 'boss', role: 'admin' }; next(); });
  app.use('/api/inventory', createRouter());
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  root = `http://127.0.0.1:${srv.address().port}`;
  base = `${root}/api/inventory`;

  const post = async (u, b) => (await fetch(base + u, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
  })).json();
  const p = await post('/products', { code: 'IMG001', name: '图片测试商品', barcode: '6901234567890', unit: '个' });
  productId = p.product.id;
});

after(async () => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** multipart 上传辅助：buffer + originalname + label */
async function uploadImage(buf, name, label, product = productId) {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  if (label != null) fd.append('label', label);
  const res = await fetch(`${base}/products/${product}/images`, { method: 'POST', body: fd });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  return { status: res.status, json };
}

// ══════════ 1. images.js 单测 ══════════

test('magicOf：识别 jpg/png/webp，非法内容返回 null', () => {
  assert.strictEqual(images.magicOf(JPEG_BUF), 'jpg');
  assert.strictEqual(images.magicOf(PNG_BUF), 'png');
  assert.strictEqual(images.magicOf(WEBP_BUF), 'webp');
  assert.strictEqual(images.magicOf(Buffer.alloc(64, 0x4d)), null);      // "MZ" exe 头
  assert.strictEqual(images.magicOf(Buffer.alloc(4, 0x41)), null);       // 长度不足 12
  assert.strictEqual(images.magicOf(null), null);
  assert.strictEqual(images.magicOf(Buffer.alloc(0)), null);
});

test('validateImage：扩展名 + 魔数双校验', () => {
  assert.strictEqual(images.validateImage(JPEG_BUF, '.jpg'), true);
  assert.strictEqual(images.validateImage(JPEG_BUF, '.jpeg'), true);     // jpeg 归一 jpg
  assert.strictEqual(images.validateImage(PNG_BUF, '.png'), true);
  assert.strictEqual(images.validateImage(WEBP_BUF, '.webp'), true);
  // 扩展名与魔数不一致 → 拦截
  assert.strictEqual(images.validateImage(JPEG_BUF, '.png'), false);
  assert.strictEqual(images.validateImage(PNG_BUF, '.jpg'), false);
  // 伪扩展名：exe 内容改名 .jpg → 拦截
  assert.strictEqual(images.validateImage(Buffer.alloc(64, 0x4d), '.jpg'), false);
  // 不允许的扩展名
  assert.strictEqual(images.validateImage(JPEG_BUF, '.gif'), false);
  assert.strictEqual(images.validateImage(JPEG_BUF, '.exe'), false);
  assert.strictEqual(images.validateImage(JPEG_BUF, ''), false);
});

test('isAllowedExt / extOf / imageUrlOf', () => {
  assert.strictEqual(images.isAllowedExt('.jpg'), true);
  assert.strictEqual(images.isAllowedExt('.jpeg'), true);
  assert.strictEqual(images.isAllowedExt('.png'), true);
  assert.strictEqual(images.isAllowedExt('.webp'), true);
  assert.strictEqual(images.isAllowedExt('.gif'), false);
  assert.strictEqual(images.isAllowedExt('.JPG'), true); // 大小写不敏感
  assert.strictEqual(images.extOf('photo.JPEG'), '.jpeg');
  assert.strictEqual(images.extOf('/a/b/c.png'), '.png');
  assert.strictEqual(images.imageUrlOf('abc.jpg'), '/api/inventory/product-images/abc.jpg');
  assert.strictEqual(images.imageUrlOf('a b.jpg'), '/api/inventory/product-images/a%20b.jpg');
});

test('writeImageBuffer / deleteImageFile：uuid 落盘 + 穿越防护', () => {
  const { filename, size } = images.writeImageBuffer(JPEG_BUF, '.jpeg');
  assert.strictEqual(size, JPEG_BUF.length);
  assert.match(filename, /^[0-9a-f-]{36}\.jpg$/, 'jpeg 应归一为 .jpg 落盘');
  const filepath = path.join(images.productImagesDir(), filename);
  assert.ok(fs.existsSync(filepath), '文件应落盘 product-images/');
  assert.deepStrictEqual(fs.readFileSync(filepath), JPEG_BUF, '内容一致');
  // 穿越文件名 → 只删 basename，不越界
  const trap = path.join(images.productImagesDir(), 'trap.txt');
  fs.writeFileSync(trap, 'x');
  images.deleteImageFile('../../trap.txt');
  assert.ok(!fs.existsSync(trap), '穿越删除只作用于 product-images 内的 basename');
  // 正常删除
  images.deleteImageFile(filename);
  assert.ok(!fs.existsSync(filepath), '删除后文件消失');
  images.deleteImageFile(''); // 空值静默
  images.deleteImageFile(null); // null 静默
});

test('toImageRecord：默认值兜底 + label 白名单', () => {
  const r = images.toImageRecord({ id: 'u1', url: '/u1.jpg', label: 'front', primary: true, createdAt: '2026-08-06T00:00:00.000Z' });
  assert.deepStrictEqual(r, { id: 'u1', url: '/u1.jpg', thumbUrl: '', label: 'front', primary: true, createdAt: '2026-08-06T00:00:00.000Z' });
  const d = images.toImageRecord({});
  assert.strictEqual(d.id, '');
  assert.strictEqual(d.url, '');
  assert.strictEqual(d.thumbUrl, '', 'thumbUrl 缺省空串');
  assert.strictEqual(d.label, '');
  assert.strictEqual(d.primary, false);
  assert.ok(d.createdAt, 'createdAt 默认当前时间');
  assert.strictEqual(images.toImageRecord({ label: 'side' }).label, 'side');
  assert.strictEqual(images.toImageRecord({ label: 'detail' }).label, 'detail');
  assert.strictEqual(images.toImageRecord({ label: 'evil' }).label, '', '非法 label 落空');
  assert.strictEqual(images.toImageRecord({ label: 'Front' }).label, '', '大小写敏感白名单');
  // v0.8.0 增量：thumbUrl 透传
  const withThumb = images.toImageRecord({ id: 'u2', url: '/u2.jpg', thumbUrl: '/u2.thumb.jpg' });
  assert.strictEqual(withThumb.thumbUrl, '/u2.thumb.jpg', 'thumbUrl 透传保留');
});

test('writeImageBufferWithThumb / deleteImageFile：缩略图双写 + 级联删除', () => {
  const { filename, thumbFilename } = images.writeImageBufferWithThumb(JPEG_BUF, '.jpg', PNG_BUF);
  assert.match(filename, /^[0-9a-f-]{36}\.jpg$/);
  assert.match(thumbFilename, /^[0-9a-f-]{36}\.thumb\.jpg$/, '缩略图 <base>.thumb.jpg');
  const mainPath = path.join(images.productImagesDir(), filename);
  const thumbPath = path.join(images.productImagesDir(), thumbFilename);
  assert.ok(fs.existsSync(mainPath), '主图落盘');
  assert.ok(fs.existsSync(thumbPath), '缩略图落盘');
  // 无 thumbBuf → thumbFilename 空串
  const noThumb = images.writeImageBufferWithThumb(JPEG_BUF, '.jpg');
  assert.strictEqual(noThumb.thumbFilename, '', '无缩略图时 thumbFilename 空串');
  // 级联删除：删主图连带删缩略图
  images.deleteImageFile(filename);
  assert.ok(!fs.existsSync(mainPath), '删除后主图消失');
  assert.ok(!fs.existsSync(thumbPath), '删除后缩略图级联消失');
  // thumbUrlOf：文件存在 → URL；不存在 → 空串
  const { filename: f2, thumbFilename: t2 } = images.writeImageBufferWithThumb(JPEG_BUF, '.jpg', PNG_BUF);
  assert.strictEqual(images.thumbUrlOf(f2), `/api/inventory/product-images/${t2}`);
  assert.strictEqual(images.thumbUrlOf('nonexistent.jpg'), '', '无缩略图返回空串');
  images.deleteImageFile(f2);
});

test('store.ensureInit：启动即建 product-images 目录', () => {
  store.ensureInit();
  assert.ok(fs.existsSync(path.join(images.productImagesDir())), 'product-images 目录应存在');
});

// ══════════ 2. HTTP 集成 ══════════

test('扫码定位：精确命中 / 未命中 404 / 空白 400', async () => {
  const hit = await fetch(`${base}/products/barcode/6901234567890`);
  assert.strictEqual(hit.status, 200);
  const hitJson = await hit.json();
  assert.strictEqual(hitJson.ok, true);
  assert.strictEqual(hitJson.product.id, productId);

  const miss = await fetch(`${base}/products/barcode/9999999999999`);
  assert.strictEqual(miss.status, 404);
  const missJson = await miss.json();
  assert.strictEqual(missJson.ok, false);
  assert.strictEqual(missJson.error, '未找到该条码商品');

  // 空白条码（URL 编码空格 → 解码后 trim 为空）→ 400
  const blank = await fetch(`${base}/products/barcode/${encodeURIComponent('   ')}`);
  assert.strictEqual(blank.status, 400);
  const blankJson = await blank.json();
  assert.strictEqual(blankJson.error, 'barcode 不能为空');
});

test('上传：首张自动主图 + label 落库 + 文件落盘 + 读图端点 200', async () => {
  const r1 = await uploadImage(JPEG_BUF, 'front.jpg', 'front');
  assert.strictEqual(r1.status, 200, `上传失败: ${JSON.stringify(r1.json)}`);
  assert.strictEqual(r1.json.ok, true);
  assert.strictEqual(r1.json.image.label, 'front');
  assert.strictEqual(r1.json.image.primary, true, '首张自动主图');
  assert.strictEqual(r1.json.product.images.length, 1);
  const img1 = r1.json.image;
  assert.strictEqual(img1.url, `/api/inventory/product-images/${img1.id}.jpg`);
  // 文件物理落盘
  const filepath = path.join(images.productImagesDir(), `${img1.id}.jpg`);
  assert.ok(fs.existsSync(filepath), '图片文件应落盘');

  // 第二张：非主图 + 标签 side
  const r2 = await uploadImage(PNG_BUF, 'side.png', 'side');
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.json.image.label, 'side');
  assert.strictEqual(r2.json.image.primary, false, '非首张不得自动主图');

  // webp 也可上传
  const r3 = await uploadImage(WEBP_BUF, 'detail.webp', 'detail');
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(r3.json.image.primary, false);

  // 读图端点：鉴权路径返回图片流（image.url 含 /api/inventory 前缀，直接用 root 拼）
  const read = await fetch(root + img1.url);
  assert.strictEqual(read.status, 200);
  assert.strictEqual(read.headers.get('content-type'), 'image/jpeg');
  const body = new Uint8Array(await read.arrayBuffer());
  assert.deepStrictEqual(Array.from(body.slice(0, 3)), [0xff, 0xd8, 0xff], '返回真实图片字节');

  // 读图防穿越：%2e%2e 编码穿越 → 404 且不泄漏
  const trav = await fetch(`${base}/product-images/..%2f..%2fpackage.json`);
  assert.strictEqual(trav.status, 404);
  const trav2 = await fetch(`${base}/product-images/%2e%2e%2f%2e%2e%2fpackage.json`);
  assert.strictEqual(trav2.status, 404);
});

test('上传：伪扩展名（exe 内容改名 .jpg）被魔数拦截 400', async () => {
  const r = await uploadImage(Buffer.alloc(64, 0x4d), 'evil.jpg', ''); // "MZ" exe 头
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /jpg\/png\/webp|扩展名与文件内容/);
});

test('上传：商品不存在 404', async () => {
  const r = await uploadImage(JPEG_BUF, 'a.jpg', '', 'p_nonexistent');
  assert.strictEqual(r.status, 404);
  assert.strictEqual(r.json.error, '商品不存在');
});

test('上传：超过 5MB 被 multer 拒绝 400', async () => {
  const big = Buffer.concat([JPEG_BUF, Buffer.alloc(images.MAX_IMG_BYTES, 0)]); // >5MB
  const r = await uploadImage(big, 'big.jpg', '');
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /5MB|5MB/);
});

test('上传：缺少 file 字段 400；非法 label 落空串', async () => {
  const fd = new FormData();
  fd.append('label', 'evil');
  const res = await fetch(`${base}/products/${productId}/images`, { method: 'POST', body: fd });
  assert.strictEqual(res.status, 400);
  assert.strictEqual((await res.json()).error, 'file 必填（图片文件）');

  const r = await uploadImage(JPEG_BUF, 'badlabel.jpg', 'evil');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.image.label, '', '非法 label 落空串');
});

test('设主图互斥：其余 primary 全部 false', async () => {
  // 先清空该商品图片（便于断言）
  const prod = await (await fetch(`${base}/products/${productId}`)).json();
  for (const im of (prod.product.images || [])) {
    await fetch(`${base}/products/${productId}/images/${im.id}`, { method: 'DELETE' });
  }
  const r1 = await uploadImage(JPEG_BUF, 'a.jpg', 'front');
  const r2 = await uploadImage(PNG_BUF, 'b.png', 'side');
  const r3 = await uploadImage(WEBP_BUF, 'c.webp', 'detail');
  const secondId = r2.json.image.id;
  const thirdId = r3.json.image.id;

  const set = await fetch(`${base}/products/${productId}/images/${thirdId}/primary`, { method: 'POST' });
  assert.strictEqual(set.status, 200);
  const images3 = (await (await fetch(`${base}/products/${productId}`)).json()).product.images;
  assert.strictEqual(images3.find((i) => i.id === thirdId).primary, true);
  assert.strictEqual(images3.find((i) => i.id === secondId).primary, false, '其余互斥为 false');
  assert.strictEqual(images3.find((i) => i.id === r1.json.image.id).primary, false);

  // 设不存在的 imageId → 404
  const bad = await fetch(`${base}/products/${productId}/images/nope/primary`, { method: 'POST' });
  assert.strictEqual(bad.status, 404);
});

test('删除：元数据摘除 + 文件物理删除 + 剩余首张自动升主图', async () => {
  const prod = await (await fetch(`${base}/products/${productId}`)).json();
  const imgs = prod.product.images || [];
  assert.ok(imgs.length >= 2, '应有 2+ 张图');
  const primaryIdx = imgs.findIndex((i) => i.primary);
  const primary = imgs[primaryIdx];
  const others = imgs.filter((i) => i.id !== primary.id);
  assert.ok(others.length, '删除主图前应有其他图');

  const del = await fetch(`${base}/products/${productId}/images/${primary.id}`, { method: 'DELETE' });
  assert.strictEqual(del.status, 200);
  const afterJson = await del.json();
  assert.strictEqual(afterJson.product.images.some((i) => i.id === primary.id), false, '元数据已摘除');
  // 主图已删 → 剩余首张自动升主图
  const remaining = afterJson.product.images;
  assert.strictEqual(remaining[0].primary, true, '删除主图后剩余首张升主图');
  // 物理文件删除
  const filepath = path.join(images.productImagesDir(), `${primary.id}.jpg`);
  assert.ok(!fs.existsSync(filepath), '图片文件已物理删除');

  // 删除不存在的图片 → 404
  const bad = await fetch(`${base}/products/${productId}/images/nope`, { method: 'DELETE' });
  assert.strictEqual(bad.status, 404);
});

test('PUT /products/:id 支持 images[] 标签持久化', async () => {
  const prod = await (await fetch(`${base}/products/${productId}`)).json();
  const imgs = prod.product.images || [];
  assert.ok(imgs.length >= 1);
  const target = imgs[0];
  const updated = imgs.map((i) => (i.id === target.id ? { ...i, label: 'detail' } : i));
  const put = await fetch(`${base}/products/${productId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ images: updated }),
  });
  assert.strictEqual(put.status, 200);
  const after = (await (await fetch(`${base}/products/${productId}`)).json()).product;
  assert.strictEqual(after.images.find((i) => i.id === target.id).label, 'detail', '标签已持久化');
  // 旧字段不受影响
  assert.strictEqual(after.name, '图片测试商品');
});

test('上传指定 primary=true：主图互斥（仅新图为主图，其余置 false）', async () => {
  // 清空该商品图片，保证确定性
  const prod = await (await fetch(`${base}/products/${productId}`)).json();
  for (const im of (prod.product.images || [])) {
    await fetch(`${base}/products/${productId}/images/${im.id}`, { method: 'DELETE' });
  }
  const r1 = await uploadImage(JPEG_BUF, 'a.jpg', 'front');
  assert.strictEqual(r1.json.image.primary, true, '首张自动主图');
  const r2 = await uploadImage(JPEG_BUF, 'b.jpg', 'side');
  assert.strictEqual(r2.json.image.primary, false, '未指定 primary 的第二张非主图');
  // 第三张带 primary=true → 应成为唯一主图
  const fd = new FormData();
  fd.append('file', new Blob([WEBP_BUF]), 'c.webp');
  fd.append('label', 'detail');
  fd.append('primary', 'true');
  const r3res = await fetch(`${base}/products/${productId}/images`, { method: 'POST', body: fd });
  assert.strictEqual(r3res.status, 200);
  const r3 = await r3res.json();
  assert.strictEqual(r3.image.primary, true, '指定 primary=true 的图应为主图');
  const after = (await (await fetch(`${base}/products/${productId}`)).json()).product;
  const primaries = after.images.filter((i) => i.primary);
  assert.strictEqual(primaries.length, 1, '主图互斥：只能有一张 primary');
  assert.strictEqual(primaries[0].id, r3.image.id, '主图应为最后指定的那张');
});

test('PUT images[] 仅允许更新已存在记录（新 id/新 url 忽略，不可新增替换）', async () => {
  const prod = await (await fetch(`${base}/products/${productId}`)).json();
  const imgs = prod.product.images || [];
  assert.ok(imgs.length >= 1);
  const target = imgs[0];
  const evil = { id: 'brand_new_id', url: '/api/inventory/product-images/fake.jpg', label: 'front', primary: true, createdAt: '2026-01-01T00:00:00.000Z' };
  const updated = imgs.map((i) => (i.id === target.id ? { ...i, label: 'side' } : i)).concat(evil);
  const put = await fetch(`${base}/products/${productId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ images: updated }),
  });
  assert.strictEqual(put.status, 200);
  const after = (await (await fetch(`${base}/products/${productId}`)).json()).product;
  assert.ok(!after.images.some((i) => i.id === 'brand_new_id'), 'PUT 不可新增图片（新 id 忽略）');
  assert.strictEqual(after.images.find((i) => i.id === target.id).label, 'side', '已存在记录 label 可更新');
});

test('硬删商品：清理图片物理文件（孤儿文件防泄漏）', async () => {
  const post = async (u, b) => (await fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  const p = await post('/products', { code: 'IMG_DEL', name: '待删商品' });
  const pid = p.product.id;
  const up = await uploadImage(JPEG_BUF, 'a.jpg', 'front', pid);
  const imgId = up.json.image.id;
  const filepath = path.join(images.productImagesDir(), `${imgId}.jpg`);
  assert.ok(fs.existsSync(filepath), '上传后文件存在');
  const del = await fetch(`${base}/products/${pid}`, { method: 'DELETE' });
  assert.strictEqual(del.status, 200);
  assert.ok(!fs.existsSync(filepath), '硬删商品后图片文件应被清理');
});

test('capabilities：vision 恒 probe + lastProbe（能力探测式，无 env 静态开关）', async () => {
  const r = await fetch(`${base}/capabilities`);
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.capabilities.vision, 'probe', 'vision 恒 probe（能力探测式语义）');
  assert.strictEqual(j.capabilities.barcodeDetector, false);
  // lastProbe：未识别过 → null（best-effort 内存缓存）
  assert.ok('lastProbe' in j.capabilities, 'capabilities 透出 lastProbe 字段');
});

test('新商品对象兼容：无 images 字段读侧视为空数组', async () => {
  // 直接写一个无 images 字段的商品（模拟旧数据），读侧应返回空数组
  const map = store.readProducts();
  map.p_legacy = { id: 'p_legacy', code: 'LEGACY', name: '旧商品' };
  store.writeProducts(map);
  assert.deepStrictEqual(store.readProductImages('p_legacy'), [], '旧商品 images 视为 []');
  const res = await fetch(`${base}/products/barcode/LEGACY_BARCODE`);
  assert.strictEqual(res.status, 404, '无条码商品扫码未命中');
});
