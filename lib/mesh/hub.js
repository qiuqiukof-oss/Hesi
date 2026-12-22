/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// @ts-check
// ============================================================
// Mesh 中继 Hub（仅 Node 端，运行于 ws-handler 进程内）
//
// 职责：
//  - 维护在线客户端（ws → {xPub, edPub, nick, channels}）
//  - mesh:hello/join/nick 处理 + 在线成员广播（presence）
//  - mesh:msg 中继：Ed25519 验签（防伪造）→ TTL 递减（防 7 跳环路）→
//    内存去重 → 按 dm/channel 转发；离线接收方进入存储转发队列，重连补投
//  - 绝不解密消息内容（DM 用 ECDH(P-256) E2E；频道用服务器分发对称密钥，hub 仅中继密文）
//
// 范围（P1）：单 Hesi 实例内多浏览器端成网。节点间 node-to-node 网状为 P2。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const crypto = require('./crypto');
const protocol = require('./protocol');
const { ensureIdentity, meshDir } = require('./identity');

const QUEUE_FILE = path.join(meshDir(), 'queue.json');
const CHANNEL_KEYS_FILE = path.join(meshDir(), 'channel-keys.json');

// 存储转发队列上限：单个从不回线的接收方最多缓存这么多条，超限丢最旧保最新，
// 防止 xPub 队列无限累积刷爆磁盘（去重表另有 1w 上限，这是第二道闸）。
const MAX_QUEUE_PER_RECIPIENT = 500;

// 频道 key 保留上限：轮换时旧 key 保留用于解密历史消息，只留最近 32 把足够
// （每把 key 覆盖的窗口远大于现实中历史消息的存活期）。
const MAX_CHANNEL_KEYS_PER_CHANNEL = 32;

function loadQueue() {
  try {
    const raw = fs.readFileSync(QUEUE_FILE, 'utf-8');
    const obj = JSON.parse(raw);
    const m = new Map();
    for (const k of Object.keys(obj || {})) m.set(k, obj[k]);
    return m;
  } catch { return new Map(); }
}

// 非阻塞持久化：原先 fs.writeFileSync 在消息热路径（离线 DM / hello 补投）会
// 同步卡住整个事件循环，连带拖慢同进程的所有终端/agent WS 会话。改为异步写 +
// Promise 串行化，既脱离事件循环，又避免并发写互相覆盖（内存 Map 始终同步更新，
// 落盘只是最终一致，串行链保证后写的总是最新且不被早到的旧快照覆盖）。
let _saveChain = Promise.resolve();
function saveQueue(map) {
  _saveChain = _saveChain
    .then(async () => {
      const obj = {};
      for (const [k, v] of map) obj[k] = v;
      await fs.promises.writeFile(QUEUE_FILE, JSON.stringify(obj), { mode: 0o600 });
    })
    .catch(() => { /* 队列持久化失败不阻断中继 */ });
  return _saveChain;
}

// 频道对称密钥环（channel → { keys:[{id,key,createdAt}], currentId }）。
// 落盘 data/mesh/channel-keys.json（0600）：重启复用同一把 current key，
// 否则 queue.json 里缓存的历史密文（用旧 key 加密）在重启后全部解不开。
// keyId 随 welcome/消息信封下发给前端，接收端按 keyId 取对应 key 解密；
// 轮换时新 key 设为 current、旧 key 保留（可解历史消息），见 rotateChannelKey。
function loadChannelKeys() {
  try {
    const obj = JSON.parse(fs.readFileSync(CHANNEL_KEYS_FILE, 'utf-8'));
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

function saveChannelKeys(map) {
  try {
    fs.writeFileSync(CHANNEL_KEYS_FILE, JSON.stringify(map, null, 2), { mode: 0o600 });
  } catch (e) {
    // key 落盘失败不阻断 mesh 启动（本次运行仍可用，重启后 key 变化仅影响历史消息）
    console.warn('[mesh] 无法持久化频道密钥：', e.message);
  }
}

function sanitizeNick(n) {
  return String(n || '').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 32) || 'anon';
}

class MeshHub {
  constructor() {
    /** @type {Map<object, {xPub:string, edPub:string, nick:string, channels:Set<string>}>} */
    this.clients = new Map();
    this.dedup = protocol.makeDedup();
    // 服务器分发的公共频道对称密钥（频道消息用它加密；hub 仅中继密文，不解密）。
    // 持久化到 data/mesh/channel-keys.json：重启复用同一把 key + keyId 索引，
    // 历史频道消息（含离线缓存）重启后仍可解密。
    this.channelKeys = loadChannelKeys();
    this._ensureChannelKey('#mesh');
    this.queue = loadQueue();
    this.nodeId = null;
  }

  // 确保频道有 current key；无则生成并落盘（幂等，重启复用既有 key）
  _ensureChannelKey(ch) {
    const entry = this.channelKeys[ch];
    if (entry && Array.isArray(entry.keys) && entry.keys.length &&
        entry.keys.some((k) => k.id === entry.currentId)) {
      return;
    }
    const id = randomUUID();
    const key = crypto.randomChannelKeyB64();
    this.channelKeys[ch] = { keys: [{ id, key, createdAt: Date.now() }], currentId: id };
    saveChannelKeys(this.channelKeys);
  }

  // 频道当前 key（含 keyId）。未知频道返回 null。
  currentChannelKey(ch) {
    const entry = this.channelKeys[ch];
    if (!entry || !Array.isArray(entry.keys)) return null;
    return entry.keys.find((k) => k.id === entry.currentId) || null;
  }

  // 轮换频道 key：新 key 设为 current（后续消息用它加密），旧 key 保留供
  // 历史消息解密（keyRing 按 keyId 索引）。本轮不自动调用，供未来管理入口
  // 接入（如定期轮换 / 泄露处置）。
  rotateChannelKey(ch) {
    this._ensureChannelKey(ch);
    const entry = this.channelKeys[ch];
    const id = randomUUID();
    const key = crypto.randomChannelKeyB64();
    entry.keys.push({ id, key, createdAt: Date.now() });
    entry.currentId = id;
    if (entry.keys.length > MAX_CHANNEL_KEYS_PER_CHANNEL) {
      entry.keys.splice(0, entry.keys.length - MAX_CHANNEL_KEYS_PER_CHANNEL);
    }
    saveChannelKeys(this.channelKeys);
    return this.currentChannelKey(ch);
  }

  async init() {
    const id = await ensureIdentity();
    this.nodeId = id.ed25519.pub;
  }

  registerClient(ws) {
    this.clients.set(ws, { xPub: null, edPub: null, nick: 'anon', channels: new Set(['#mesh']) });
  }

  removeClient(ws) {
    this.clients.delete(ws);
    this.broadcastPresence();
  }

  findClientByXPub(xPub) {
    for (const [, c] of this.clients) if (c.xPub === xPub) return c;
    return null;
  }

  send(ws, obj) {
    try { if (ws && ws.readyState === 1) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); } catch { /* ws 已断 */ }
  }

  peerList() {
    const peers = [];
    for (const [, c] of this.clients) {
      if (c.xPub) peers.push({ xPub: c.xPub, edPub: c.edPub, nick: c.nick });
    }
    return peers;
  }

  broadcastPresence() {
    const peers = this.peerList();
    for (const [ws] of this.clients) this.send(ws, { type: 'mesh:presence', peers });
  }

  async handleMessage(ws, msg) {
    const client = this.clients.get(ws);
    if (!client) return;
    try {
      switch (msg.type) {
        case 'mesh:hello': return await this.onHello(ws, client, msg);
        case 'mesh:join': return this.onJoin(ws, client, msg);
        case 'mesh:nick': return this.onNick(ws, client, msg);
        case 'mesh:msg': return await this.onMsg(ws, client, msg);
        default: return;
      }
    } catch (e) {
      // 单条 mesh 消息出错绝不能拖垮整个 WS 服务
      console.error('[mesh] handleMessage error:', e && e.message);
    }
  }

  async onHello(ws, client, msg) {
    if (!msg.xPub || !msg.edPub) return;
    client.xPub = String(msg.xPub);
    client.edPub = String(msg.edPub);
    client.nick = sanitizeNick(msg.nick);
    client.channels.add('#mesh');
    // meshHub.init() 是异步的：若启动早期客户端就 hello，nodeId 可能还没就绪，
    // 这里等一下就绪再发 welcome，避免前端拿到 null nodeId。
    if (!this.nodeId) { try { await this.init(); } catch { /* 保持 null */ } }
    const ck = this.currentChannelKey('#mesh');
    this.send(ws, {
      type: 'mesh:welcome',
      channel: '#mesh',
      channelKey: ck ? ck.key : null,
      keyId: ck ? ck.id : null,
      ttl: protocol.DEFAULT_TTL,
      nodeId: this.nodeId,
    });
    // 存储转发：补投本客户端离线期间缓存的消息
    const q = this.queue.get(client.xPub);
    if (q && q.length) {
      for (const env of q) this.send(ws, env);
      this.queue.delete(client.xPub);
      saveQueue(this.queue);
    }
    this.broadcastPresence();
  }

  onJoin(ws, client, msg) {
    const ch = String(msg.channel || '');
    if (ch.startsWith('#')) {
      client.channels.add(ch);
      const ck = this.currentChannelKey(ch);
      if (ck) this.send(ws, { type: 'mesh:channel-key', channel: ch, channelKey: ck.key, keyId: ck.id });
    }
  }

  onNick(ws, client, msg) {
    client.nick = sanitizeNick(msg.nick);
    this.broadcastPresence();
  }

  async onMsg(ws, client, msg) {
    // 1) 验签（防伪造/篡改）：签名覆盖 id|from|fromX|to|channel|iv|ct，
    //    把发送者与目标绑定进签名——中继者篡改 to（改投）、from/fromX（冒名）
    //    都会导致验签失败。ttl/hop 是中继职责，不进签名。
    const payload = `${msg.id}|${msg.from || ''}|${msg.fromX || ''}|${msg.to || ''}|${msg.channel}|${msg.iv}|${msg.ct}`;
    const ok = await crypto.verify(msg.from, payload, msg.sig);
    if (!ok) return; // 伪造信封，丢弃
    // 2) 去重
    if (this.dedup.has(msg.id)) return;
    this.dedup.add(msg.id);
    // 3) TTL 防环
    const ttl = protocol.decrementTtl(msg.ttl);
    if (ttl <= 0) return;
    // 4) 转发（不改密文/不重签，仅更新 ttl/hop）
    const out = Object.assign({}, msg, { ttl, hop: (msg.hop || 0) + 1 });
    if (msg.kind === 'dm') {
      let targetWs = null;
      for (const [cws, c] of this.clients) {
        if (c.xPub === msg.to) { targetWs = cws; break; }
      }
      if (targetWs) this.send(targetWs, out);
      else {
        // 离线 → 存储转发（每接收方有上限，超限丢最旧保最新，防刷爆磁盘）
        let q = this.queue.get(msg.to);
        if (!q) { q = []; this.queue.set(msg.to, q); }
        q.push(out);
        if (q.length > MAX_QUEUE_PER_RECIPIENT) q.splice(0, q.length - MAX_QUEUE_PER_RECIPIENT);
        saveQueue(this.queue);
      }
    } else if (msg.kind === 'channel') {
      for (const [cws, c] of this.clients) {
        if (cws === ws) continue; // 不发回发送者
        if (c.channels.has(msg.channel)) this.send(cws, out);
      }
    } else {
      // system：广播全员
      for (const [cws] of this.clients) this.send(cws, out);
    }
  }
}

module.exports = { MeshHub };
