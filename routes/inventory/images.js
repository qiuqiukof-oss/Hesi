/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Images — 商品图片服务模块（v0.8.0 增量：product_image_entry）
//
// 职责：商品图片的持久目录 / 类型校验（扩展名 + 魔数）/ 文件读写 /
//       images[] 记录工厂。路由层（index.js）只做 HTTP 编解码，领域逻辑收口于此。
//
// 存储约定：
//   - 目录 <dataRoot>/inventory/product-images/（随 data/ 一起备份，无 TTL 清理）
//   - 文件名一律服务端 uuid 生成（<uuid>.jpg|png|webp），不信任 originalname
//   - 元数据（images[]）写进 products.json，由 store.writeProducts 原子写
//   - 平铺不分商品子目录：文件名即 uuid，删除时由元数据里的 url 反查文件名
//
// 安全红线：读图/删图一律 path.basename 防穿越；扩展名 + 魔数双校验；
//           multer fileSize 上限 5MB（前端已压缩到 ≤500KB）。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { inventoryDataDir } = require('./compat');

const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
// 扩展名 → 落盘基准名（jpeg 归一为 jpg）
const EXT_BASE = { '.jpg': 'jpg', '.jpeg': 'jpg', '.png': 'png', '.webp': 'webp' };
const MAX_IMG_BYTES = 5 * 1024 * 1024; // 服务器兜底（前端已压到 ≤500KB）
const MAX_IMAGES_PER_PRODUCT = 20;     // 每商品图片上限（防御性）
const LABELS = ['front', 'side', 'detail', '']; // 角度标签白名单

/**
 * 商品图片持久目录：<dataRoot>/inventory/product-images。
 * @returns {string}
 */
function productImagesDir() {
  return path.join(inventoryDataDir(), 'product-images');
}

/**
 * 确保图片目录存在（不存在则递归创建）。
 * @returns {string} 目录路径
 */
function ensureDir() {
  const dir = productImagesDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 取文件名/URL 的扩展名（小写，含点）。
 * 兼容两种入参：完整文件名（'front.jpg' → '.jpg'）或已是扩展名（'.jpg' → '.jpg'）——
 * 注意 path.extname('.jpg') 会返回 ''（前导点被当作隐藏文件），故先做直判。
 * @param {string} name
 * @returns {string}
 */
function extOf(name) {
  const s = String(name || '');
  if (s.startsWith('.') && s.length > 1 && !s.includes('/') && !s.includes('\\')) {
    return s.toLowerCase();
  }
  return path.extname(s).toLowerCase();
}

/**
 * 扩展名是否允许（jpg/jpeg/png/webp）。
 * @param {string} ext
 * @returns {boolean}
 */
function isAllowedExt(ext) {
  return IMG_EXTS.has(String(ext || '').toLowerCase());
}

/**
 * 魔数探测：读缓冲区前 12 字节判断真实图片类型。
 *   JPEG: FF D8 FF
 *   PNG : 89 50 4E 47 0D 0A 1A 0A
 *   WebP: "RIFF" .... "WEBP"（偏移 0..3 = RIFF，8..11 = WEBP）
 * @param {Buffer} buf
 * @returns {'jpg'|'png'|'webp'|null}
 */
function magicOf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  // WebP：RIFF....WEBP
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
  return null;
}

/**
 * 双校验：扩展名允许 且 魔数与扩展名一致。
 * @param {Buffer} buf 文件内容
 * @param {string} ext 扩展名（含点，如 '.jpg'）
 * @returns {boolean}
 */
function validateImage(buf, ext) {
  const e = extOf(ext);
  if (!isAllowedExt(e)) return false;
  const magic = magicOf(buf);
  if (!magic) return false;
  return EXT_BASE[e] === magic;
}

/**
 * 图片缓冲区落盘：生成 uuid 文件名（ext 归一为 jpg|png|webp），返回文件名与字节数。
 * @param {Buffer} buf
 * @param {string} ext 扩展名（含点；'.jpeg' 会归一为 '.jpg'）
 * @returns {{ filename: string, size: number }}
 */
function writeImageBuffer(buf, ext) {
  const base = EXT_BASE[extOf(ext)] || 'jpg';
  const dir = ensureDir();
  const filename = `${uuidv4()}.${base}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  return { filename, size: buf.length };
}

/**
 * 图片缓冲区 + 缩略图双写（v0.8.0 视觉档案增量）：
 * 主图落盘 <uuid>.<ext>，缩略图落盘 <uuid>.thumb.<ext>（≤256px，前端 canvas 生成后随 multipart 提交）。
 * 视觉比对内联 thumbUrl（base64 小图控 token）；无缩略图的旧商品 → 文字比对降级（imageCompared:false）。
 * @param {Buffer} buf 主图内容
 * @param {string} ext 扩展名（含点；'.jpeg' 会归一为 '.jpg'）
 * @param {Buffer} [thumbBuf] 缩略图内容（可选；缺失则 thumbUrl 落空串）
 * @returns {{ filename: string, size: number, thumbFilename: string }}
 */
function writeImageBufferWithThumb(buf, ext, thumbBuf) {
  const base = EXT_BASE[extOf(ext)] || 'jpg';
  const dir = ensureDir();
  const filename = `${uuidv4()}.${base}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  let thumbFilename = '';
  if (thumbBuf && Buffer.isBuffer(thumbBuf) && thumbBuf.length) {
    thumbFilename = `${path.basename(filename, path.extname(filename))}.thumb.${base}`;
    fs.writeFileSync(path.join(dir, thumbFilename), thumbBuf);
  }
  return { filename, size: buf.length, thumbFilename };
}

/**
 * 删除图片文件（含级联删缩略图）：path.basename 防穿越；不存在静默（失败不阻断主流程）。
 * @param {string} filenameOrUrl 文件名或相对 URL（如 /api/inventory/product-images/<uuid>.jpg）
 * @returns {void}
 */
function deleteImageFile(filenameOrUrl) {
  try {
    const name = path.basename(String(filenameOrUrl || ''));
    if (!name) return;
    const dir = productImagesDir();
    const filepath = path.join(dir, name);
    if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
    // v0.8.0 视觉档案增量：级联删除同名缩略图（<base>.thumb.<ext>）
    const parsed = path.parse(name);
    const thumbPath = path.join(dir, `${parsed.name}.thumb${parsed.ext}`);
    if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
  } catch (e) {
    console.warn('[inventory-images] deleteImageFile:', e && e.message);
  }
}

/**
 * 文件名 → 相对 URL（同源 <img> 直连）。
 * @param {string} filename
 * @returns {string}
 */
function imageUrlOf(filename) {
  return `/api/inventory/product-images/${encodeURIComponent(String(filename || ''))}`;
}

/**
 * 主图文件名 → 缩略图相对 URL（<base>.thumb.<ext>；无缩略图返回 ''）。
 * @param {string} filename
 * @returns {string}
 */
function thumbUrlOf(filename) {
  const name = String(filename || '');
  if (!name) return '';
  const parsed = path.parse(name);
  const thumbName = `${parsed.name}.thumb${parsed.ext}`;
  const filepath = path.join(productImagesDir(), thumbName);
  if (!fs.existsSync(filepath)) return '';
  return imageUrlOf(thumbName);
}

/**
 * images[] 元素工厂：默认值兜底 + label 白名单。
 * @param {{ id?: string, url?: string, thumbUrl?: string, label?: string, primary?: boolean, createdAt?: string }} opts
 * @returns {{ id: string, url: string, thumbUrl: string, label: string, primary: boolean, createdAt: string }}
 */
function toImageRecord(opts = {}) {
  const label = String(opts.label == null ? '' : opts.label);
  return {
    id: String(opts.id || ''),
    url: String(opts.url || ''),
    thumbUrl: String(opts.thumbUrl || ''),
    label: LABELS.includes(label) ? label : '',
    primary: opts.primary === true,
    createdAt: String(opts.createdAt || new Date().toISOString()),
  };
}

module.exports = {
  productImagesDir,
  ensureDir,
  extOf,
  isAllowedExt,
  magicOf,
  validateImage,
  writeImageBuffer,
  writeImageBufferWithThumb,
  deleteImageFile,
  imageUrlOf,
  thumbUrlOf,
  toImageRecord,
  IMG_EXTS,
  EXT_TO_MIME,
  EXT_BASE,
  MAX_IMG_BYTES,
  MAX_IMAGES_PER_PRODUCT,
  LABELS,
};
