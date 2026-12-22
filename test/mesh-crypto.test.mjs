/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// Mesh 加密单测：身份生成、ECDH 共享密钥、AES-GCM 往返、Ed25519 签名验签
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MC = require('../lib/mesh/crypto');

test('generateIdentity 产出 ECDH(P-256)+Ed25519 密钥对', async () => {
  const id = await MC.generateIdentity();
  assert.ok(id.dh.pub && id.dh.priv);
  assert.ok(id.ed25519.pub && id.ed25519.priv);
});

test('ECDH 双方推导出相同共享密钥（可互解密）', async () => {
  const a = await MC.generateIdentity();
  const b = await MC.generateIdentity();
  const ka = await MC.deriveSharedKey(a.dh.priv, b.dh.pub);
  const kb = await MC.deriveSharedKey(b.dh.priv, a.dh.pub);
  const e = await MC.aesEncrypt(ka, 'hello mesh');
  const plain = await MC.aesDecrypt(kb, e.iv, e.ct);
  assert.equal(plain, 'hello mesh');
});

test('AES-GCM 频道密钥往返', async () => {
  const key = await MC.importChannelKey(MC.randomChannelKeyB64());
  const e = await MC.aesEncrypt(key, '频道消息');
  assert.equal(await MC.aesDecrypt(key, e.iv, e.ct), '频道消息');
});

test('Ed25519 签名验签', async () => {
  const id = await MC.generateIdentity();
  const msg = 'payload-to-sign';
  const sig = await MC.sign(id.ed25519.priv, msg);
  assert.equal(await MC.verify(id.ed25519.pub, msg, sig), true);
  assert.equal(await MC.verify(id.ed25519.pub, 'tampered', sig), false);
  const other = await MC.generateIdentity();
  assert.equal(await MC.verify(other.ed25519.pub, msg, sig), false);
});
