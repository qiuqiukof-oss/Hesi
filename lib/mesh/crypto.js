/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// @ts-check
/* global btoa, atob, window */
// ============================================================
// Mesh 加密原语（双端通用 UMD）
//
// 使用 Web Crypto 标准 API（Node 走 crypto.webcrypto，浏览器走 globalThis.crypto），
// 同一份实现在 Node（lib/mesh/hub.js 验签）与浏览器（public/mesh.js E2E 加解密）复用。
//
// 算法：ECDH(P-256) 协商 → AES-256-GCM 加解密；Ed25519 签名/验签。
//
// ⚠️ 为什么用 P-256 而不是 X25519：浏览器 WebCrypto 的 ECDH namedCurve 只支持
// P-256/P-384/P-521，namedCurve:'X25519' 会抛 "Unrecognized namedCurve"；
// Node webcrypto 另有 {name:'X25519'} 独立算法。为让同一份代码双端可用，
// 统一用 P-256（Node 22+ 与 Chrome/Edge/Firefox/Safari 均支持）。
//
// 每条消息唯一随机 IV，防重放/防环依赖协议层 TTL+去重。
//
// 安全说明：本文件只暴露公钥/密文操作，绝不在客户端外泄露私钥。
// ============================================================
'use strict';

function getSubtle() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  // Node 环境（typeof require 判定：浏览器无 require，直接 require 会抛
  // "require is not defined"。浏览器走到这里 = 非安全上下文（http 内网 IP /
  // 老浏览器）禁用了 crypto.subtle，必须抛可读错误而非掉进 Node 分支。）
  if (typeof require !== 'undefined') {
    const nodeCrypto = require('crypto');
    return nodeCrypto.webcrypto.subtle;
  }
  throw new Error('WebCrypto 不可用：请通过 HTTPS 或 localhost 访问（非安全上下文禁用 crypto.subtle），或升级浏览器');
}

function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBuf(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// ECDH(P-256) 算法描述符：Node webcrypto 与浏览器 WebCrypto 字面量一致，
// 无需按环境分支（X25519 因浏览器不支持已被弃用）。
const DH_ALG = { name: 'ECDH', namedCurve: 'P-256' };
function dhDeriveAlg(publicKey) {
  return { name: 'ECDH', namedCurve: 'P-256', public: publicKey };
}

async function generateIdentity() {
  const subtle = getSubtle();
  const dh = await subtle.generateKey(DH_ALG, true, ['deriveKey']);
  const ed = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const dhPub = bufToB64(await subtle.exportKey('raw', dh.publicKey));
  const dhPriv = bufToB64(await subtle.exportKey('pkcs8', dh.privateKey));
  const edPub = bufToB64(await subtle.exportKey('raw', ed.publicKey));
  const edPriv = bufToB64(await subtle.exportKey('pkcs8', ed.privateKey));
  return { dh: { pub: dhPub, priv: dhPriv }, ed25519: { pub: edPub, priv: edPriv } };
}

async function importDhPub(b64) {
  return getSubtle().importKey('raw', b64ToBuf(b64), DH_ALG, false, []);
}
async function importDhPriv(b64) {
  return getSubtle().importKey('pkcs8', b64ToBuf(b64), DH_ALG, false, ['deriveKey']);
}
// 缓存已导入的公钥 CryptoKey：verify 在每条 relay 消息都会调用，原先每次都
// importKey（一次 native 往返）。公钥不可变，按 b64 缓存，数量=在线 peer 数（有界），
// 免去高频重复 import，直接降低每条消息的验签延迟。
const _importedPubCache = new Map();
async function importEd25519Pub(b64) {
  let key = _importedPubCache.get(b64);
  if (!key) {
    key = await getSubtle().importKey('raw', b64ToBuf(b64), { name: 'Ed25519' }, false, ['verify']);
    _importedPubCache.set(b64, key);
  }
  return key;
}
async function importEd25519Priv(b64) {
  return getSubtle().importKey('pkcs8', b64ToBuf(b64), { name: 'Ed25519' }, false, ['sign']);
}

// ECDH(P-256): 用本方私钥 + 对方公钥 → 共享 AES-GCM 密钥
async function deriveSharedKey(myPrivB64, peerPubB64) {
  const myPriv = await importDhPriv(myPrivB64);
  const peerPub = await importDhPub(peerPubB64);
  return getSubtle().deriveKey(
    dhDeriveAlg(peerPub),
    myPriv,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function aesEncrypt(key, str) {
  const iv = crypto_random(12);
  const ct = await getSubtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(str));
  return { iv: bufToB64(iv), ct: bufToB64(ct) };
}

async function aesDecrypt(key, ivB64, ctB64) {
  const pt = await getSubtle().decrypt({ name: 'AES-GCM', iv: b64ToBuf(ivB64) }, key, b64ToBuf(ctB64));
  return dec.decode(pt);
}

// 通道对称密钥（服务器分发，用于群组频道加密；DM 用 ECDH 真 E2E）
async function importChannelKey(rawBytesB64) {
  const buf = b64ToBuf(rawBytesB64);
  return getSubtle().importKey('raw', buf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
function randomChannelKeyB64() {
  return bufToB64(crypto_random(32));
}

async function sign(edPrivB64, str) {
  const key = await importEd25519Priv(edPrivB64);
  const sig = await getSubtle().sign({ name: 'Ed25519' }, key, enc.encode(str));
  return bufToB64(sig);
}

async function verify(edPubB64, str, sigB64) {
  try {
    const key = await importEd25519Pub(edPubB64);
    return await getSubtle().verify({ name: 'Ed25519' }, key, b64ToBuf(sigB64), enc.encode(str));
  } catch {
    return false;
  }
}

function crypto_random(n) {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
    const a = new Uint8Array(n);
    globalThis.crypto.getRandomValues(a);
    return a;
  }
  if (typeof require !== 'undefined') return require('crypto').randomBytes(n);
  throw new Error('crypto.getRandomValues 不可用（需安全上下文 HTTPS/localhost）');
}

const MeshCrypto = {
  getSubtle,
  bufToB64,
  b64ToBuf,
  generateIdentity,
  importDhPub,
  importDhPriv,
  importEd25519Pub,
  importEd25519Priv,
  deriveSharedKey,
  aesEncrypt,
  aesDecrypt,
  importChannelKey,
  randomChannelKeyB64,
  sign,
  verify,
};

if (typeof module !== 'undefined' && module.exports) module.exports = MeshCrypto;
if (typeof window !== 'undefined') window.MeshCrypto = MeshCrypto;
