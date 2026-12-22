/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Inventory Vision Input — 识别/特征生成临时图目录（v0.8.0 增量：inventory_vision_archive）
//
// 职责：AI 识别（inventory_identify_product）与特征生成（inventory_generate_features）
//       的「查询图」落盘目录 <dataRoot>/inventory/vision-input/：
//   - 前端压缩（识别 ≤768px / 特征生成 ≤1280px）后经 POST /vision/upload 上传
//   - 文件名一律服务端 uuid（<uuid>.jpg|png|webp），不信任 originalname
//   - 扩展名 + 魔数双校验（复用 images.js 的校验逻辑与 EXT_TO_MIME）
//   - 静态读：path.basename 防穿越 + 扩展名→MIME 映射（复用 images.js 风格）
//   - 默认不清理（P2-3 识别历史审计可复用该目录留存识别记录）
//
// 与 product-images/ 的区别：vision-input 是「过程图」（识别/生成特征用的输入），
// 不进入商品 images[] 元数据；商品正式档案图仍走 images.js。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { inventoryDataDir } = require('./compat');
const images = require('./images');

const MAX_VISION_BYTES = 5 * 1024 * 1024; // 服务器兜底（前端已压到 ≤500KB）
const EXT_TO_MIME = images.EXT_TO_MIME;   // 复用扩展名 → MIME 映射

/**
 * 识别输入临时目录：<dataRoot>/inventory/vision-input。
 * @returns {string}
 */
function visionInputDir() {
  return path.join(inventoryDataDir(), 'vision-input');
}

/**
 * 确保目录存在（不存在则递归创建）。
 * @returns {string} 目录路径
 */
function ensureDir() {
  const dir = visionInputDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 识别/特征图缓冲区落盘：uuid 文件名 + 双校验（扩展名 + 魔数）。
 * @param {Buffer} buf
 * @param {string} ext 扩展名（含点；'.jpeg' 会归一为 '.jpg'）
 * @returns {{ url: string, filename: string, size: number }}
 * @throws {Error} 非法图片类型抛错（供路由 400）
 */
function writeVisionBuffer(buf, ext) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('file 必填（图片文件）');
  const e = images.extOf(ext);
  if (!images.validateImage(buf, e)) {
    throw new Error('仅支持 jpg/png/webp 图片（扩展名与文件内容需一致）');
  }
  const base = images.EXT_BASE[e] || 'jpg';
  const dir = ensureDir();
  const filename = `${uuidv4()}.${base}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  return { url: visionUrlOf(filename), filename, size: buf.length };
}

/**
 * 相对 URL → 绝对路径（basename 防穿越；文件不存在返回 null）。
 * @param {string} relativeUrl 如 /api/inventory/vision-input/<uuid>.jpg
 * @returns {string|null}
 */
function resolveVisionFile(relativeUrl) {
  const name = path.basename(String(relativeUrl || ''));
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return null;
  const filepath = path.join(visionInputDir(), name);
  return fs.existsSync(filepath) ? filepath : null;
}

/**
 * 文件名 → 相对 URL（同源 <img> 直连）。
 * @param {string} filename
 * @returns {string}
 */
function visionUrlOf(filename) {
  return `/api/inventory/vision-input/${encodeURIComponent(String(filename || ''))}`;
}

/**
 * 静态读中间件：GET /api/inventory/vision-input/:filename。
 * basename 防穿越；Content-Type 由扩展名映射；Cache-Control private, max-age=300。
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
function serveFile(req, res) {
  try {
    const name = path.basename(String(req.params.filename || ''));
    if (!name) return res.status(404).json({ ok: false, error: '图片不存在' });
    const filepath = path.join(visionInputDir(), name);
    if (!fs.existsSync(filepath)) return res.status(404).json({ ok: false, error: '图片不存在' });
    res.setHeader('Content-Type', EXT_TO_MIME[images.extOf(name)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(filepath);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
}

module.exports = {
  visionInputDir,
  ensureDir,
  writeVisionBuffer,
  resolveVisionFile,
  visionUrlOf,
  serveFile,
  MAX_VISION_BYTES,
  EXT_TO_MIME,
};
