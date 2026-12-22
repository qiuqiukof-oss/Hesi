/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 网络/来源判定工具（Phase 4 G3 单一事实源）
//
// 此前回环判定分散三处（lib/access-auth.js 的 isLoopbackAddr /
// isLoopbackOrigin、lib/exposure.js 的 isLoopbackRequest），消费方各自
// require 原模块。为不破坏既有导出面，access-auth.js 与 exposure.js
// 保留同名 re-export，实现统一收敛在本文件——新增消费请直接引本文件。
//
// 语义要点（三函数各自成立，勿合并）：
//   - isLoopbackAddr(addr)      ：地址字面量判定（IPv4/IPv6 回环串）
//   - isLoopbackOrigin(origin)  ：Origin/Referer URL 源判定（客户端自报头，
//                                 仅用于 CSRF/同源放行，不可用于鉴权豁免）
//   - isLoopbackRequest(req)    ：请求级来源 IP 判定（只信 socket 真实远端
//                                 地址；出现 x-forwarded-* 一律按非本机，
//                                 防反代泄露令牌）
// ============================================================
'use strict';

/**
 * True if the address is a loopback address.
 * @param {string} addr
 * @returns {boolean}
 */
function isLoopbackAddr(addr) {
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr === 'localhost'
  );
}

/**
 * True if an Origin/Referer header points at a loopback host.
 * @param {string} [origin]
 * @returns {boolean}
 */
function isLoopbackOrigin(origin) {
  if (!origin) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(origin);
}

/**
 * 请求是否来自本机（回环来源 IP）。
 *
 * 为什么不能用 getExposure().level：那判的是**服务绑定到哪个地址**，不是**谁在访问**。
 * 典型企业部署 `HOST=0.0.0.0` 会被判成 public，于是机主坐在本机用 localhost 访问也被
 * 当成外人 —— 首次设置令牌因此永远不下发、/setup-token 恒 403，账号删光后系统直接锁死。
 * 判来源 IP 才是「机主本人」的正确语义，而且更安全：远程客户端的 remoteAddress 是其真实
 * 内网/公网 IP，拿不到令牌。
 *
 * 反向代理保护：一旦出现 x-forwarded-* 头，说明请求经由代理转发，此时 remoteAddress 是
 * 代理自身（常为 127.0.0.1），据此判"本机"会把令牌泄露给任意外部访客 —— 一律按非回环处理。
 *
 * @param {{socket?:{remoteAddress?:string}, connection?:{remoteAddress?:string}, ip?:string, headers?:Record<string,unknown>}} req
 * @returns {boolean}
 */
function isLoopbackRequest(req) {
  if (!req) return false;
  const headers = req.headers || {};
  if (headers['x-forwarded-for'] || headers['x-real-ip'] || headers['forwarded']) return false;
  const raw = (req.socket && req.socket.remoteAddress)
    || (req.connection && req.connection.remoteAddress)
    || req.ip
    || '';
  // Node 在双栈 socket 上会把 IPv4 表示成 ::ffff:127.0.0.1
  const addr = String(raw).trim().toLowerCase().replace(/^::ffff:/, '');
  if (!addr) return false;
  if (addr === '::1' || addr === '0:0:0:0:0:0:0:1') return true;
  return addr.startsWith('127.');
}

module.exports = { isLoopbackAddr, isLoopbackOrigin, isLoopbackRequest };