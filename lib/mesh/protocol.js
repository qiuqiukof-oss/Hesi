/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// @ts-check
// ============================================================
// Mesh 协议辅助（无加密依赖）
//
// 信封结构（线上 JSON）：
//   { type:'mesh:msg', id, ttl, from(ed25519 pub), fromX(dh/ECDH pub),
//     channel('#mesh'|'@peerXPub'), kind('dm'|'channel'|'system'),
//     to(xPub,仅 dm), iv, ct(AES-GCM 密文), sig(ed25519 签名), hop }
// 本文件只负责：消息 id、TTL 递减/防环、去重集合。
// ============================================================
'use strict';

const { v4: uuidv4 } = require('uuid');

const DEFAULT_TTL = 7; // 7 跳足够覆盖家庭/小办公室 LAN

function newMsgId() {
  return uuidv4();
}

// 内存去重（FIFO 上限，防 7 跳环路刷屏）
function makeDedup(max = 10000) {
  const seen = new Set();
  return {
    has(id) { return seen.has(id); },
    add(id) {
      seen.add(id);
      if (seen.size > max) {
        // 删除最早加入的元素（Set 保持插入顺序）
        const first = seen.values().next().value;
        seen.delete(first);
      }
    },
  };
}

// TTL 递减；<=0 视为应丢弃（防无限中继）
function decrementTtl(ttl) {
  const n = Number.isFinite(ttl) ? ttl : DEFAULT_TTL;
  return n - 1;
}

module.exports = { DEFAULT_TTL, newMsgId, makeDedup, decrementTtl };
