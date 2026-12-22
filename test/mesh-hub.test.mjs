/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// Mesh Hub 单测：hello 注册、频道中继、DM 中继、TTL 防环、去重、存储转发
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MC = require('../lib/mesh/crypto');
const { MeshHub } = require('../lib/mesh/hub');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-mesh-test-'));
process.env.HESI_DATA_DIR = TMP;

function mockWs() {
  return { readyState: 1, sent: [], send(m) { this.sent.push(typeof m === 'string' ? JSON.parse(m) : m); } };
}
function hasMsg(ws, id) {
  return ws.sent.filter((m) => m.type === 'mesh:msg' && m.id === id).length;
}
async function channelEnv(hub, fromId, text) {
  const id = 'ch-' + Math.random().toString(36).slice(2);
  // channelKeys 已升级为 key 环结构（channel-keys.json 持久化）：取当前 key
  const ck = hub.currentChannelKey('#mesh');
  const key = await MC.importChannelKey(ck.key);
  const e = await MC.aesEncrypt(key, JSON.stringify({ text, nick: 'A', ts: Date.now() }));
  // 签名串与前后端实现一致：id|from|fromX|to|channel|iv|ct（频道消息 to 为空）
  const sig = await MC.sign(fromId.ed25519.priv, [id, fromId.ed25519.pub, fromId.dh.pub, '', '#mesh', e.iv, e.ct].join('|'));
  return { type: 'mesh:msg', id, ttl: 7, from: fromId.ed25519.pub, fromX: fromId.dh.pub, channel: '#mesh', kind: 'channel', keyId: ck.id, iv: e.iv, ct: e.ct, sig, hop: 0 };
}
async function dmEnv(hub, fromId, toXPub, text) {
  const id = 'dm-' + Math.random().toString(36).slice(2);
  const key = await MC.deriveSharedKey(fromId.dh.priv, toXPub);
  const e = await MC.aesEncrypt(key, JSON.stringify({ text, nick: 'A', ts: Date.now() }));
  const sig = await MC.sign(fromId.ed25519.priv, [id, fromId.ed25519.pub, fromId.dh.pub, toXPub, 'dm', e.iv, e.ct].join('|'));
  return { type: 'mesh:msg', id, ttl: 7, from: fromId.ed25519.pub, fromX: fromId.dh.pub, channel: 'dm', kind: 'dm', to: toXPub, iv: e.iv, ct: e.ct, sig, hop: 0 };
}

let hub, wsA, wsB, a, b;

before(async () => {
  hub = new MeshHub();
  a = await MC.generateIdentity();
  b = await MC.generateIdentity();
  wsA = mockWs(); wsB = mockWs();
  hub.registerClient(wsA); hub.registerClient(wsB);
  await hub.handleMessage(wsA, { type: 'mesh:hello', xPub: a.dh.pub, edPub: a.ed25519.pub, nick: 'A' });
  await hub.handleMessage(wsB, { type: 'mesh:hello', xPub: b.dh.pub, edPub: b.ed25519.pub, nick: 'B' });
});

after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('hello 后收到 welcome（含频道密钥）与 presence', () => {
  const welcome = wsA.sent.find((m) => m.type === 'mesh:welcome');
  assert.ok(welcome && welcome.channelKey);
  // wsA 会收到多次 presence（每次新节点 hello 后广播），取最后一条（全员已在线）
  const presences = wsA.sent.filter((m) => m.type === 'mesh:presence');
  assert.ok(presences.length > 0);
  const last = presences[presences.length - 1];
  assert.ok(last.peers.length >= 2);
});

test('频道消息中继给其他人，且不回显给发送者', async () => {
  const env = await channelEnv(hub, a, 'hi all');
  const beforeB = hasMsg(wsB, env.id);
  await hub.handleMessage(wsA, env);
  assert.equal(hasMsg(wsB, env.id), beforeB + 1);
  assert.equal(hasMsg(wsA, env.id), 0, '不应回显给发送者');
});

test('DM 仅中继给目标节点', async () => {
  const env = await dmEnv(hub, a, b.dh.pub, 'secret');
  await hub.handleMessage(wsA, env);
  assert.equal(hasMsg(wsB, env.id), 1);
  assert.equal(hasMsg(wsA, env.id), 0);
});

test('TTL 递减到 0 丢弃（防环）', async () => {
  const env = await channelEnv(hub, a, 'ttl');
  env.ttl = 1;
  const before = wsB.sent.length;
  await hub.handleMessage(wsA, env);
  assert.equal(wsB.sent.length, before, 'ttl=1 中继后变 0，应丢弃');
});

test('去重：相同 id 只中继一次', async () => {
  const env = await channelEnv(hub, a, 'dup');
  await hub.handleMessage(wsA, env);
  const c1 = hasMsg(wsB, env.id);
  await hub.handleMessage(wsA, env);
  const c2 = hasMsg(wsB, env.id);
  assert.equal(c1, 1);
  assert.equal(c2, 1, '重复 envelope 应被去重');
});

test('伪造签名被丢弃', async () => {
  const env = await channelEnv(hub, a, 'fake');
  env.sig = 'AAAA' + env.sig.slice(4); // 篡改签名
  const before = wsB.sent.length;
  await hub.handleMessage(wsA, env);
  assert.equal(wsB.sent.length, before, '签名错误应丢弃');
});

test('篡改 to（改投）被验签拦截', async () => {
  const env = await dmEnv(hub, a, b.dh.pub, 'secret');
  env.to = 'some-other-node'; // 中继者改投到别的节点
  const before = wsB.sent.length;
  await hub.handleMessage(wsA, env);
  assert.equal(wsB.sent.length, before, 'to 被篡改应验签失败丢弃');
});

test('篡改 from（冒名）被验签拦截', async () => {
  const env = await channelEnv(hub, a, 'spoof');
  env.from = b.ed25519.pub; // 冒用 B 的公钥
  const before = wsB.sent.length;
  await hub.handleMessage(wsA, env);
  assert.equal(wsB.sent.length, before, 'from 被篡改应验签失败丢弃');
});
