/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// 暴露面分级（Exposure）
//
// 背景：此前 server.js 内联的 isPublicBind() 只把 0.0.0.0 与公网 IPv4 判为
// "暴露"，把 10./192.168./172.16-31./169.254. 这些**私有网段**判为 false。
// 于是 `HOST=192.168.1.20`（典型局域网办公部署）既不告警，还会打印
// "仅本机回环可访问" —— 文案与事实相反，用户无从分辨自己是否在裸奔。
//
// 这里把绑定地址收敛成三档，并作为**全局可查询状态**暴露给 /api/auth/me，
// 让前端能显示真实的暴露状态（控制台 WARN 在 tray.bat 双击启动时看不到）：
//   loopback — 仅本机（127.0.0.1 / ::1 / localhost）
//   lan      — 私有网段 / 链路本地：同局域网任何人可达
//   public   — 0.0.0.0、:: 通配，或公网地址：任何能路由到的人可达
//
// 判定原则是 fail-safe：**认不出来的一律当 public**（宁可多告警，不可漏报）。
// ============================================================
'use strict';

// Phase 4 G3：请求级回环判定统一收敛 lib/utils/network-utils.js（本模块 re-export 保导出面）
const { isLoopbackRequest } = require('./utils/network-utils');

/** 直接等价于"仅本机"的字面量绑定值。 */
const LOOPBACK_LITERALS = new Set([
  '127.0.0.1', '::1', '0:0:0:0:0:0:0:1', 'localhost', 'loopback',
]);

/** 绑定到"所有网卡"的通配写法 —— 含公网网卡，按 public 处理。 */
const WILDCARD_LITERALS = new Set(['0.0.0.0', '::', '*']);

/** 暴露程度排序，用于双栈绑定时取最宽的一档。 */
const LEVEL_RANK = { loopback: 0, lan: 1, public: 2 };

/**
 * 把绑定地址归类为 loopback / lan / public。
 * @param {string} host 绑定地址（含 'loopback' 这类内部关键字）
 * @returns {'loopback'|'lan'|'public'}
 */
function classifyBind(host) {
  const h = String(host == null ? '' : host).trim().toLowerCase();
  if (!h) return 'loopback';                    // 未指定 → 默认双栈回环
  if (LOOPBACK_LITERALS.has(h)) return 'loopback';
  if (h.startsWith('127.')) return 'loopback';  // 整个 127.0.0.0/8
  if (WILDCARD_LITERALS.has(h)) return 'public';

  // IPv4 私有 / 链路本地 → 局域网可达
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h)) return 'lan';
  // IPv6 唯一本地地址 fc00::/7 与链路本地 fe80::/10
  if (/^(f[cd][0-9a-f]{2}:|fe80:)/.test(h)) return 'lan';

  return 'public'; // 公网 IP / 主机名 / 认不出的写法 —— 一律按最坏情况告警
}

/** 当前进程实际绑定到的最宽暴露面（由 server.js 在 listen 回调里登记）。 */
let current = { host: null, level: 'loopback' };

/**
 * 登记一个已成功绑定的地址。双栈绑定会调用多次，只保留最宽的一档。
 * @param {string} host
 * @returns {'loopback'|'lan'|'public'} 本次登记地址的分级
 */
function recordBind(host) {
  const level = classifyBind(host);
  if (current.host === null || LEVEL_RANK[level] > LEVEL_RANK[current.level]) {
    current = { host, level };
  }
  return level;
}

/** 测试用：复位已登记的绑定状态。 */
function resetBind() {
  current = { host: null, level: 'loopback' };
}

/**
 * 请求是否来自本机（回环来源 IP）—— 实现见 lib/utils/network-utils.js（Phase 4 G3 收敛）。
 * 语义：只信 socket 真实远端地址；出现 x-forwarded-* 一律按非本机（防反代泄露令牌）。
 *
 * @param {{socket?:{remoteAddress?:string}, connection?:{remoteAddress?:string}, ip?:string, headers?:Record<string,unknown>}} req
 * @returns {boolean}
 */

/**
 * 当前运行时的暴露状态快照，供 /api/auth/me 下发给前端。
 * `insecure` 为 true 表示：服务能被本机以外访问，但三层访问控制全部休眠。
 * @returns {{bind:string|null, level:'loopback'|'lan'|'public',
 *            tokenEnabled:boolean, authMode:string, insecure:boolean}}
 */
function getExposure() {
  const tokenEnabled = !!process.env.QCLI_ACCESS_TOKEN;
  const authMode = require('./config').getAuthMode();
  // 有任意一把真锁（实例令牌 / 企业账号体系）即视为已受控。
  const guarded = tokenEnabled || authMode === 'enterprise';
  return {
    bind: current.host,
    level: current.level,
    tokenEnabled,
    authMode,
    insecure: current.level !== 'loopback' && !guarded,
  };
}

module.exports = { classifyBind, recordBind, resetBind, getExposure, isLoopbackRequest };
