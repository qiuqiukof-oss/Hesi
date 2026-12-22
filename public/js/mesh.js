/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */
// Mesh 前端（P1）：浏览器端 E2E 加解密 + 中继收发。依赖 window.MeshCrypto（/mesh-lib/crypto.js）。
(function () {
  'use strict';

  const MC = window.MeshCrypto;
  // v2：密钥交换算法从 X25519 换为 P-256 ECDH（浏览器 WebCrypto 不支持
  // X25519），旧 v1 身份（X25519 密钥）无法复用，换 key 强制重新生成。
  const STORE_KEY = 'hesi_mesh_identity_v2';
  const state = {
    id: null,        // {dh:{pub,priv}, ed25519:{pub,priv}}（dh = ECDH P-256）
    ws: null,
    // 频道 key 环：keyId -> {key(b64), obj(CryptoKey)}。服务端重启复用同一把
    // current key（channel-keys.json 持久化）；轮换时旧 key 保留，消息信封带
    // keyId 索引，接收端按 keyId 取对应 key 解密历史消息（keyRing 支持多 key）。
    channelKeyId: null,      // 当前 keyId（发送用；welcome/channel-key 下发）
    channelKeys: {},         // keyId -> base64
    channelKeyObjs: {},      // keyId -> CryptoKey（import 缓存）
    nodeId: null,
    peers: [],
    dmTarget: null,          // {xPub, nick} 或 null(#mesh)
    nick: 'user' + Math.random().toString(36).slice(2, 6),
    pendingImages: [],       // dataURL 列表（发送前待发图，单条 ≤4 张）
  };

  // 记录（或取回）某 keyId 对应的频道密钥；首次见时 import 并缓存 CryptoKey。
  // 返回 CryptoKey（import 失败返回 null，不阻塞后续消息）。
  async function recordChannelKey(keyId, keyB64) {
    if (!keyId || !keyB64) return null;
    if (!state.channelKeys[keyId]) {
      state.channelKeys[keyId] = keyB64;
      try { state.channelKeyObjs[keyId] = await MC.importChannelKey(keyB64); } catch { return null; }
    }
    return state.channelKeyObjs[keyId] || null;
  }

  // 当前 key（发送用）
  function currentChannelKeyObj() {
    return state.channelKeyId ? (state.channelKeyObjs[state.channelKeyId] || null) : null;
  }

  // ── 图片发送（base64 内联进加密 payload，中继者看不到图片内容）──
  const MAX_IMG_BYTES = 2 * 1024 * 1024;   // 单张原始 ≤2MB
  const MAX_IMG_SIDE = 1024;               // 压到最长边 ≤1024px
  const MAX_IMAGES_PER_MSG = 4;

  function fileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('读取文件失败')); };
      r.readAsDataURL(file);
    });
  }

  // 校验 + 压缩图片，返回 dataURL；不合法返回 null（已 alert 说明）。
  async function compressImage(file) {
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file.type)) { alert('仅支持 PNG / JPG / GIF / WebP 图片'); return null; }
    if (file.size > MAX_IMG_BYTES) { alert('图片超过 2MB，请压缩后再发送'); return null; }
    const dataUrl = await fileToDataUrl(file);
    const img = new Image();
    await new Promise(function (res, rej) {
      img.onload = res;
      img.onerror = function () { rej(new Error('图片解析失败')); };
      img.src = dataUrl;
    });
    const scale = Math.min(1, MAX_IMG_SIDE / Math.max(img.width, img.height));
    // 小图（尺寸足够小且 <300KB）直接用原图，避免无谓重编码
    if (scale >= 1 && file.size < 300 * 1024) return dataUrl;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * scale));
    c.height = Math.max(1, Math.round(img.height * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  }

  function renderPending() {
    const strip = document.getElementById('img-pending');
    if (!strip) return;
    strip.innerHTML = '';
    if (!state.pendingImages.length) { strip.style.display = 'none'; return; }
    strip.style.display = 'flex';
    state.pendingImages.forEach(function (src, i) {
      const item = document.createElement('span');
      item.className = 'img-pending-item';
      const im = document.createElement('img');
      im.src = src;
      const del = document.createElement('button');
      del.className = 'img-pending-del';
      del.textContent = '✕';
      del.title = '移除';
      del.onclick = function () { state.pendingImages.splice(i, 1); renderPending(); };
      item.appendChild(im);
      item.appendChild(del);
      strip.appendChild(item);
    });
  }

  // 把图片文件压缩后加入待发列表；返回是否成功加入过
  async function enqueueImages(files) {
    if (!files || !files.length) return false;
    let added = false;
    for (const f of files) {
      if (state.pendingImages.length >= MAX_IMAGES_PER_MSG) {
        alert('单条消息最多 ' + MAX_IMAGES_PER_MSG + ' 张图片');
        break;
      }
      try {
        const dataUrl = await compressImage(f);
        if (dataUrl) { state.pendingImages.push(dataUrl); renderPending(); added = true; }
      } catch (e) {
        console.warn('[mesh] 图片处理失败：', e && e.message);
      }
    }
    return added;
  }

  // ── 粘贴 / 拖拽发图（类似 AI 助手对话）──
  // 从 ClipboardItems / FileList 提取图片文件
  function collectImageFiles(list) {
    const out = [];
    if (!list) return out;
    for (const it of list) {
      if (it.kind === 'file' && it.getAsFile) {
        const f = it.getAsFile();
        if (f && /^image\//i.test(f.type)) out.push(f);
      }
    }
    return out;
  }
  // 粘贴：剪贴板含图片文件才拦截；纯文本粘贴照常进输入框
  document.addEventListener('paste', function (e) {
    if (!e.clipboardData) return;
    const files = collectImageFiles(e.clipboardData.items);
    if (e.clipboardData.files && e.clipboardData.files.length) {
      for (const f of e.clipboardData.files) {
        if (/^image\//i.test(f.type)) files.push(f);
      }
    }
    // 去重（items 与 files 可能指向同一对象）
    const seen = new Set();
    const dedup = [];
    for (const f of files) {
      const k = f.name + ':' + f.size + ':' + f.type;
      if (!seen.has(k)) { seen.add(k); dedup.push(f); }
    }
    if (!dedup.length) return;
    e.preventDefault(); // 阻止图片以 base64 文本插进输入框
    enqueueImages(dedup);
  });
  // 拖拽：图片拖到页面任意位置即加入待发
  ['dragover', 'dragenter'].forEach(function (evt) {
    document.addEventListener(evt, function (e) {
      const items = (e.dataTransfer && e.dataTransfer.items) || [];
      for (const it of items) {
        if (it.kind === 'file' && /^image\//i.test(it.type)) { e.preventDefault(); break; }
      }
    });
  });
  document.addEventListener('drop', function (e) {
    if (!e.dataTransfer) return;
    const files = Array.prototype.filter.call(e.dataTransfer.files || [], function (f) {
      return /^image\//i.test(f.type);
    });
    if (!files.length) return;
    e.preventDefault();
    enqueueImages(files);
  });

  function $(id) { return document.getElementById(id); }

  function ensureIdentity() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) { state.id = JSON.parse(raw); return; }
    } catch { /* ignore */ }
    // 首次：生成并持久化（私钥仅留本机浏览器）
    MC.generateIdentity().then(function (id) {
      state.id = id;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(id)); } catch { /* ignore */ }
    }).catch(function (e) {
      // 身份生成失败：WebCrypto 不可用（非安全上下文 http 内网 / 老浏览器不支持
      // Ed25519 或 ECDH P-256）。直接透出可读原因，不再误导为"升级浏览器"。
      console.error('[mesh] 身份生成失败：', e && e.message);
      const st = document.getElementById('mesh-status');
      if (st) { st.textContent = '身份生成失败'; st.className = 'mesh-status off'; }
      const input = document.getElementById('msg-input');
      if (input) input.placeholder = (e && e.message) || 'WebCrypto 不可用，请升级浏览器后重试';
    });
  }

  function newId() {
    return (globalThis.crypto && globalThis.crypto.randomUUID)
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  function setStatus(ok, text) {
    const el = $('mesh-status');
    el.textContent = text || (ok ? '已连接' : '未连接');
    el.className = 'mesh-status ' + (ok ? 'on' : 'off');
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(proto + '//' + location.host);
    state.ws = ws;
    ws.onopen = function () {
      setStatus(true);
      ws.send(JSON.stringify({ type: 'mesh:hello', xPub: state.id.dh.pub, edPub: state.id.ed25519.pub, nick: state.nick }));
    };
    ws.onclose = function () { setStatus(false); setTimeout(connect, 2000); };
    ws.onmessage = function (ev) {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      // 服务端连接级心跳（15s×5 无响应强制断开）：收到 ping 立即回 pong，
      // 否则 mesh 页会被误判离线反复断连（主应用 ws-manager 同款回包逻辑）
      if (msg.type === 'ping') { send({ type: 'pong', _echo: msg.t || null }); return; }
      onServer(msg);
    };
  }

  function send(obj) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj)); }

  async function onServer(msg) {
    if (msg.type === 'mesh:welcome') {
      state.channelKeyId = msg.keyId || null;
      await recordChannelKey(msg.keyId, msg.channelKey);
      state.nodeId = msg.nodeId;
    } else if (msg.type === 'mesh:channel-key') {
      // 加入自定义频道时服务端下发的频道密钥（keyId 索引进 keyRing）
      await recordChannelKey(msg.keyId, msg.channelKey);
    } else if (msg.type === 'mesh:presence') {
      state.peers = msg.peers || [];
      renderPeers();
    } else if (msg.type === 'mesh:msg') {
      await onEnvelope(msg);
    } else if (msg.type === 'mesh:error') {
      // 角色闸拒绝：访客无 comms:read（连不上频道），只读成员无 comms:write（发不出）。
      // 不提示的话前端只会静默失败，用户以为是网络问题。
      setStatus(false, '权限不足：当前身份不能使用通讯');
      console.warn('[mesh] 服务端拒绝：', msg.error || 'Insufficient permissions');
    }
  }

  function renderPeers() {
    const list = $('peer-list');
    list.innerHTML = '';
    $('peer-count').textContent = state.peers.length;
    state.peers.forEach(function (p) {
      if (p.xPub === state.id.dh.pub) return; // 不显示自己
      const item = document.createElement('div');
      item.className = 'peer-item' + (state.dmTarget && state.dmTarget.xPub === p.xPub ? ' active' : '');
      const name = document.createElement('span');
      name.className = 'peer-name';
      name.textContent = p.nick + (p.xPub === state.id.dh.pub ? '（我）' : '');
      const key = document.createElement('span');
      key.className = 'peer-key';
      key.textContent = p.xPub.slice(0, 8);
      item.appendChild(name);
      item.appendChild(key);
      item.onclick = function () { openDM(p.xPub, p.nick); };
      list.appendChild(item);
    });
  }

  function openDM(xPub, nick) {
    state.dmTarget = { xPub: xPub, nick: nick };
    $('dm-header').style.display = 'block';
    $('dm-header').innerHTML = '';
    const title = document.createElement('span');
    title.textContent = '🔒 端到端私聊 · ' + nick;
    const close = document.createElement('span');
    close.className = 'dm-close';
    close.textContent = '✕ 返回 #mesh';
    close.onclick = function () {
      state.dmTarget = null;
      $('dm-header').style.display = 'none';
      $('msg-input').placeholder = '发到 #mesh，或选择节点后私聊…';
    };
    $('dm-header').appendChild(title);
    $('dm-header').appendChild(close);
    $('msg-input').placeholder = '私聊 ' + nick + '（端到端加密）…';
    renderPeers();
  }

  async function onEnvelope(env) {
    try {
      if (env.kind === 'dm' && env.to === state.id.dh.pub) {
        const dmKey = await MC.deriveSharedKey(state.id.dh.priv, env.fromX);
        const dmPlain = await MC.aesDecrypt(dmKey, env.iv, env.ct);
        appendMsg(JSON.parse(dmPlain), 'dm', env.hop, false);
      } else if (env.kind === 'channel' && env.channel === '#mesh') {
        // 优先按信封 keyId 取 key（历史/轮换期消息）；无 keyId 或未收录时
        // 回退当前 key（兼容旧版本消息：重启后 key 持久化不变，仍可解）。
        const keyObj = (env.keyId && state.channelKeyObjs[env.keyId]) || currentChannelKeyObj();
        if (!keyObj) return;
        const chPlain = await MC.aesDecrypt(keyObj, env.iv, env.ct);
        appendMsg(JSON.parse(chPlain), 'channel', env.hop, env.from === state.id.ed25519.pub);
      }
    } catch (e) {
      // 解密/解析失败（密钥不匹配、密文损坏等）：丢弃并留日志，不再产生
      // unhandled rejection / 静默吞掉。
      console.warn('[mesh] 解密/解析消息失败，已丢弃：', e && e.message);
    }
  }

  // 签名串与后端验签保持一致：id|from|fromX|to|channel|iv|ct
  // 把发送者与目标绑进签名，中继者无法改投（to）或冒名（from/fromX）。
  function signedPayload(id, iv, ct, channel, to) {
    return [id, state.id.ed25519.pub, state.id.dh.pub, to || '', channel, iv, ct].join('|');
  }

  async function sendCurrent() {
    const input = $('msg-input');
    const text = input.value.trim();
    if (!text && !state.pendingImages.length) return;
    input.value = '';
    const id = newId();
    let iv, ct;
    const plainObj = { text: text, nick: state.nick, ts: Date.now() };
    if (state.pendingImages.length) plainObj.images = state.pendingImages.slice();
    const plain = JSON.stringify(plainObj);
    // 发送（或回显）后清空待发图片
    const clearPending = function () { state.pendingImages = []; renderPending(); };
    if (state.dmTarget) {
      const key = await MC.deriveSharedKey(state.id.dh.priv, state.dmTarget.xPub);
      const e = await MC.aesEncrypt(key, plain);
      iv = e.iv; ct = e.ct;
      const sig = await MC.sign(state.id.ed25519.priv, signedPayload(id, iv, ct, 'dm', state.dmTarget.xPub));
      send({ type: 'mesh:msg', id: id, ttl: 7, from: state.id.ed25519.pub, fromX: state.id.dh.pub, channel: 'dm', kind: 'dm', to: state.dmTarget.xPub, iv: iv, ct: ct, sig: sig, hop: 0 });
      // 本地立即回显自己的 DM
      appendMsg(plainObj, 'dm', 0, true);
      clearPending();
    } else {
      const curId = state.channelKeyId;
      const curObj = curId ? (state.channelKeyObjs[curId] || null) : null;
      if (!curObj) {
        // welcome 尚未到达（页面刚加载 ~100ms 窗口），频道密钥未就绪：
        // 此前会 aesEncrypt(null) 抛错、消息静默丢失。这里还原输入并提示。
        appendMsg({ text: '⚠ 频道密钥未就绪（正在连接服务器），请稍后再发', nick: 'system', ts: Date.now() }, 'channel', 0, true);
        input.value = text;
        return;
      }
      const e2 = await MC.aesEncrypt(curObj, plain);
      iv = e2.iv; ct = e2.ct;
      const sig2 = await MC.sign(state.id.ed25519.priv, signedPayload(id, iv, ct, '#mesh', ''));
      send({ type: 'mesh:msg', id: id, ttl: 7, from: state.id.ed25519.pub, fromX: state.id.dh.pub, channel: '#mesh', kind: 'channel', keyId: curId, iv: iv, ct: ct, sig: sig2, hop: 0 });
      appendMsg(plainObj, 'channel', 0, true);
      clearPending();
    }
  }

  function formatTime(ts) {
    const d = ts ? new Date(ts) : new Date();
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function appendMsg(obj, kind, hop, mine) {
    const stream = $('msg-stream');
    const box = document.createElement('div');
    box.className = 'msg' + (mine ? ' mine' : '');
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const who = document.createElement('span');
    who.textContent = obj.nick || '匿名';
    const enc = document.createElement('span');
    enc.className = 'enc ' + (kind === 'dm' ? 'e2e' : 'chan');
    enc.textContent = kind === 'dm' ? '🔒 端到端' : '🔑 频道加密';
    const hopEl = document.createElement('span');
    hopEl.className = 'hop';
    hopEl.textContent = '跳数 ' + (hop || 0);
    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = formatTime(obj.ts);
    meta.appendChild(who);
    meta.appendChild(enc);
    meta.appendChild(hopEl);
    meta.appendChild(timeEl);
    const body = document.createElement('div');
    body.textContent = obj.text || '';
    box.appendChild(meta);
    box.appendChild(body);
    // 图片（dataURL 已随加密 payload 传输；点击缩略图可放大/还原）
    if (obj.images && obj.images.length) {
      const imgRow = document.createElement('div');
      imgRow.className = 'msg-images';
      obj.images.forEach(function (src) {
        const im = document.createElement('img');
        im.src = src;
        im.alt = '图片';
        im.onclick = function () { im.classList.toggle('zoom'); };
        imgRow.appendChild(im);
      });
      box.appendChild(imgRow);
    }
    stream.appendChild(box);
    // 首条消息到达后移除空状态欢迎卡（懒找，0 节点也是 0 次操作）
    const welcome = stream.querySelector('.mesh-welcome');
    if (welcome) welcome.remove();
    stream.scrollTop = stream.scrollHeight;
  }

  document.addEventListener('DOMContentLoaded', function () {
    ensureIdentity();
    // 等身份生成（本地，极快）再连
    const tryConnect = function () {
      if (state.id) connect();
      else setTimeout(tryConnect, 50);
    };
    tryConnect();
    $('msg-send').onclick = function () { sendCurrent(); };
    $('msg-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendCurrent(); });
    // 图片发送：🖼️ 选图 / Ctrl+V 粘贴 / 拖拽 → 压缩 → 待发预览；发送时随文本一起加密发出
    $('img-btn').onclick = function () { $('img-file').click(); };
    $('img-file').addEventListener('change', function () {
      const files = Array.prototype.slice.call(this.files || []);
      this.value = '';
      enqueueImages(files);
    });
    $('nick-input').value = state.nick;
    $('nick-input').addEventListener('change', function () {
      state.nick = this.value.trim() || state.nick;
      send({ type: 'mesh:nick', nick: state.nick });
    });
  });
})();
