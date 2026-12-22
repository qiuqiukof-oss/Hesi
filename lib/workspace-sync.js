/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 工作区实时同步 Hub（P4）
//
// 设计：
//  - 复用主 HTTP 服务上的同一 WebSocketServer（与 agent/terminal/mesh 同连接）。
//  - 消息类型以 `wsync:` 前缀区分，由 ws-handler.js 在 dispatchWSMessage 之前
//    拦截并路由到此 Hub，避免触碰复杂的 terminal/agent 调度逻辑。
//  - 频道(channel)是任意字符串，推荐约定：
//      doc:<nodeId>   文档实时协作（doc 页重拉内容）
//      table:<tableId>  表格实时协作（tables 页重拉记录）
//      workspace:list 工作区列表变更（新建/删除/改名 → workspace 页刷新列表）
//  - 冲突策略：last-write-wins。Hub 只做广播中继，不解决文本级合并；
//    接收端在收到 `wsync:update` 时重新拉取最新内容（REST GET）。
//  - per-node 是否开启由前端在订阅前用 confirm 确认（opt-in），本模块只管中继。
//  - 服务端 REST 写操作后由路由层 publish（见 routes/tables.js publishTable /
//    routes/workspace-nodes.js publish），前端保存后不再自行 publish（避免双发）。
// ============================================================
'use strict';

const WS_OPEN = 1;

class WorkspaceHub {
  constructor() {
    /** channel -> Set<ws> */
    this.channels = new Map();
    /** ws -> Set<channel> */
    this.subs = new Map();
    /** channel -> { lastSent, pending, timer }  节流广播状态（publishThrottled 用） */
    this._throttle = new Map();
  }

  _safeSend(ws, obj) {
    try { if (ws && ws.readyState === WS_OPEN) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
    catch { /* ws 已断 */ }
  }

  subscribe(ws, channel) {
    if (!channel) return;
    if (!this.channels.has(channel)) this.channels.set(channel, new Set());
    this.channels.get(channel).add(ws);
    if (!this.subs.has(ws)) this.subs.set(ws, new Set());
    this.subs.get(ws).add(channel);
    this._safeSend(ws, { type: 'wsync:subscribed', channel });
  }

  unsubscribe(ws, channel) {
    const set = this.channels.get(channel);
    if (set) { set.delete(ws); if (set.size === 0) this.channels.delete(channel); }
    const s = this.subs.get(ws);
    if (s) { s.delete(channel); if (s.size === 0) this.subs.delete(ws); }
  }

  removeClient(ws) {
    const s = this.subs.get(ws);
    if (s) {
      for (const ch of s) {
        const set = this.channels.get(ch);
        if (set) { set.delete(ws); if (set.size === 0) this.channels.delete(ch); }
      }
    }
    this.subs.delete(ws);
  }

  // 把更新广播给频道内其他订阅者（不发回发送者）
  publish(channel, payload, exceptWs) {
    const set = this.channels.get(channel);
    if (!set) return 0;
    let n = 0;
    for (const ws of set) {
      if (ws === exceptWs) continue;
      this._safeSend(ws, payload);
      n++;
    }
    return n;
  }

  // 节流广播：同一 channel 在 windowMs 内多次发布合并为「首条立即 + 窗口内合并为一条」
  // 高频写操作（批量改行/连续保存）经此聚合，避免接收端风暴式重拉。
  publishThrottled(channel, payload, exceptWs, windowMs = 200) {
    const now = Date.now();
    const entry = this._throttle.get(channel);
    if (entry && now - entry.lastSent < windowMs) {
      // 窗口内：只记录待发，延后一窗口再发（保证不丢通知）
      entry.pending = payload;
      if (!entry.timer) {
        entry.timer = setTimeout(() => {
          this._throttle.delete(channel);
          if (entry.pending) this.publish(channel, entry.pending, exceptWs);
        }, windowMs);
        if (entry.timer.unref) entry.timer.unref();
      }
      return;
    }
    // 窗口外：立即发
    this._throttle.set(channel, { lastSent: now, pending: null, timer: null });
    this.publish(channel, payload, exceptWs);
  }

  handle(ws, msg) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'wsync:subscribe':
        return this.subscribe(ws, String(msg.channel || ''));
      case 'wsync:unsubscribe':
        return this.unsubscribe(ws, String(msg.channel || ''));
      case 'wsync:update': {
        const channel = String(msg.channel || '');
        if (!channel) return;
        // 中继给同频道其他端。payload 透传（含 ts / 摘要），接收端据此重新拉取。
        return this.publish(channel, {
          type: 'wsync:update',
          channel,
          updatedAt: Date.now(),
          hint: msg.hint || null,
        }, ws);
      }
      default:
        return;
    }
  }
}

module.exports = { WorkspaceHub, WS_OPEN };
