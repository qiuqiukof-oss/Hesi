/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Local Agent Registry — 服务端侧「员工机薄代理」连接表（C 方案）
//
// 职责（单一、轻量）：
//   - userId → ws 映射（一台员工的机器对应一个在线代理）
//   - 心跳：超时未活动即判定离线并反注册
//   - sendAndAwait(userId, msg, { timeout, onChunk })：把工具调用发往代理，
//     用 msg.id 关联，流式 chunk 经 onChunk 回传，tool:result 时 Promise resolve
//
// 这是旧 bridge-registry 的轻量翻版：旧件已随本机桥移除，这里重写更干净，
// 且只服务于「员工机本地工具执行」这一件事，不掺 LLM/文件同步。
// ============================================================
'use strict';

const EventEmitter = require('events');

const HEARTBEAT_TIMEOUT_MS = Number(process.env.HESI_LOCAL_AGENT_HB_MS) || 90000;

class LocalAgentRegistry extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, {ws:any, deviceId:string|null, lastSeen:number, meta:object}>} */
    this.devices = new Map();
    /** @type {Map<string, {resolve:Function, reject:Function, onChunk?:Function, timer:NodeJS.Timeout}>} */
    this.pending = new Map();
    this._sweepTimer = setInterval(() => this._sweep(), 15000);
    if (this._sweepTimer.unref) this._sweepTimer.unref();
  }

  /** 注册一台在线代理。同一 userId 重复上线会覆盖旧连接。 */
  register(userId, ws, meta = {}) {
    const prev = this.devices.get(userId);
    if (prev && prev.ws && prev.ws !== ws) {
      try { prev.ws.close(4001, 'replaced'); } catch { /* ignore */ }
    }
    this.devices.set(userId, {
      ws,
      deviceId: meta.deviceId || null,
      lastSeen: Date.now(),
      meta,
    });
    this.emit('online', userId, meta);
  }

  /** 连接关闭时反注册（仅当 ws 与当前记录一致，避免误删新连接）。 */
  unregister(userId, ws) {
    const e = this.devices.get(userId);
    if (e && e.ws === ws) {
      this.devices.delete(userId);
      this.emit('offline', userId);
    }
  }

  isOnline(userId) {
    return this.devices.has(userId);
  }

  onlineUsers() {
    return [...this.devices.keys()];
  }

  touch(userId) {
    const e = this.devices.get(userId);
    if (e) e.lastSeen = Date.now();
  }

  _sweep() {
    const now = Date.now();
    for (const [uid, e] of this.devices) {
      if (now - e.lastSeen > HEARTBEAT_TIMEOUT_MS) {
        try { e.ws.close(4000, 'heartbeat-timeout'); } catch { /* ignore */ }
        this.devices.delete(uid);
        this.emit('offline', uid);
      }
    }
  }

  /**
   * 发送工具调用并等待结果。
   * @param {string} userId
   * @param {object} msg 必须带 id（关联号）；若缺省自动生成
   * @param {{timeout?:number, onChunk?:Function}} [opts]
   * @returns {Promise<object>} 解析为代理回传的 tool:result 载荷
   */
  sendAndAwait(userId, msg, opts = {}) {
    const entry = this.devices.get(userId);
    if (!entry) return Promise.reject(new Error('NO_AGENT'));
    const id = msg.id || (msg.id = `la-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const timeout = opts.timeout || Number(process.env.HESI_LOCAL_AGENT_TIMEOUT_MS) || 60000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('AGENT_TIMEOUT'));
      }, timeout);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, onChunk: opts.onChunk, timer });
      try {
        entry.ws.send(JSON.stringify(msg));
        entry.lastSeen = Date.now();
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  /**
   * 由 ws-handler 在收到代理消息时调用。
   * tool:chunk → 触发 onChunk（保持 pending 等待）；tool:result → resolve。
   * @param {string} userId
   * @param {object} msg
   */
  handleAgentMessage(userId, msg) {
    if (!msg || !msg.id) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'tool:chunk') {
      if (p.onChunk) {
        try { p.onChunk(msg.chunk != null ? String(msg.chunk) : ''); } catch { /* ignore */ }
      }
      return; // 继续等 result
    }
    if (msg.type === 'tool:result') {
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      p.resolve(msg);
    }
  }
}

module.exports = new LocalAgentRegistry();
