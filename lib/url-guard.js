/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// URL Guard — 共享 SSRF / 协议 / 禁区校验（单一事实源）
//
// 背景：SSRF 判定原先只存在于 routes/browser/helpers.js，`web_fetch`
// （routes/ai-tools/builtin/web-fetch.js）只校验 `^https?://` 就发请求，
// 且 redirect:'follow' —— AI 可被诱导打到 169.254.169.254 云元数据端点。
// 本模块把判定提取为公共层，供 browser / web_fetch / web_search 共用，
// 并支持按权限档位放宽（open 档允许回环，但云元数据端点永不放行）。
//
// 设计要点：
//  - `isSsrfIpv4` / `isSsrfHost` / `validateUrl` 的默认行为与原 helpers.js
//    **逐字节等价**（默认 blockInternal=true），保证浏览器路由零行为变化。
//  - HARD_CORE：链路本地段（169.254.0.0/16、fe80::/10）+ 已知云元数据主机名，
//    任何档位、任何配置都拦截，不可通过 denyList/tier 关闭。
// ============================================================
'use strict';

// ── 允许的 URL 协议白名单 ──
const ALLOWED_URL_PROTOCOLS = ['http:', 'https:'];

// ── 禁止导航的目标（精确 hostname + path 匹配，防止 includes 绕过） ──
// 如需扩展，添加 { hostname, pathPrefix } 对象即可。当前仅含 Chrome Web Store。
const BLOCKED_URL_PATTERNS = [
  { hostname: 'chrome.google.com', pathPrefix: '/webstore' },
];

// ── 硬核心：云元数据主机名（凭据窃取的经典目标，任何档位都拦） ──
// AWS/GCP/Azure 走 169.254.169.254（由 isLinkLocalHost 覆盖）；
// 下列为需要按主机名识别的变体。
const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  '100.100.100.200',        // 阿里云 ECS 元数据
  'metadata.tencentyun.com', // 腾讯云元数据
]);

const MAX_URL_LENGTH = 2048;

/**
 * 判断 IPv4 地址是否属于**链路本地**段（169.254.0.0/16）。
 * 这是云元数据端点所在网段，属硬核心拦截项，任何权限档位都不放行。
 * @param {string} ip
 * @returns {boolean}
 */
function isLinkLocalIpv4(ip) {
  const parts = String(ip).split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  return parts[0] === 169 && parts[1] === 254;
}

/**
 * 判断 IPv4 地址是否属于应被 SSRF 防护拦截的内网/回环/链路本地段。
 * 覆盖：127.0.0.0/8（回环）、169.254.0.0/16（链路本地/云元数据）、0.0.0.0/8。
 * @param {string} ip
 * @returns {boolean}
 */
function isSsrfIpv4(ip) {
  const parts = String(ip).split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 127) return true;                 // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;    // 169.254.0.0/16 link-local (云元数据)
  if (a === 0) return true;                   // 0.0.0.0/8
  return false;
}

/** 归一化主机名：小写 + 去 IPv6 方括号。 */
function normalizeHost(hostname) {
  if (!hostname || typeof hostname !== 'string') return '';
  return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

/**
 * 硬核心判定：链路本地 / 云元数据主机名。
 * 任何权限档位（含"开放所有能力"）都必须拦截 —— 属系统完整性，不可卸。
 * @param {string} hostname
 * @returns {boolean}
 */
function isLinkLocalHost(hostname) {
  const h = normalizeHost(hostname);
  if (!h) return false;
  if (METADATA_HOSTNAMES.has(h)) return true;
  if (h.startsWith('fe80:')) return true;                  // IPv6 链路本地
  if (h === 'fd00:ec2::254') return true;                  // AWS IMDSv2 IPv6
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isLinkLocalIpv4(mapped[1]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isLinkLocalIpv4(h);
  return false;
}

/**
 * 判断主机名是否为 SSRF 防护需拦截的内网/回环地址。
 * 处理 IPv4、IPv4-mapped IPv6、IPv6 回环/链路本地/唯一本地，以及 localhost。
 * @param {string} hostname
 * @returns {boolean}
 */
function isSsrfHost(hostname) {
  if (!hostname || typeof hostname !== 'string') return false;
  // 修复既有绕过：URL.hostname 对 IPv6 返回带方括号形式（`http://[::1]/` → `[::1]`），
  // 原实现只比对裸 `::1`，导致 IPv6 回环/唯一本地地址可绕过 SSRF 防护。
  const h = normalizeHost(hostname);
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '::' || h === '::ffff') return true;
  if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true; // 链路本地/唯一本地
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isSsrfIpv4(mapped[1]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isSsrfIpv4(h);
  if (METADATA_HOSTNAMES.has(h)) return true;
  return false;
}

/**
 * 通配符主机匹配：支持 `*.example.com`、`10.0.*`、精确主机名。
 * @param {string} hostname
 * @param {string[]} patterns
 * @returns {string|null} 命中的 pattern，未命中返回 null
 */
function matchHostPattern(hostname, patterns) {
  const h = normalizeHost(hostname);
  if (!h || !Array.isArray(patterns) || !patterns.length) return null;
  for (const raw of patterns) {
    const p = String(raw || '').trim().toLowerCase();
    if (!p) continue;
    if (p === h) return raw;
    // `*.example.com` 同时匹配 example.com 自身及其子域
    if (p.startsWith('*.') && (h === p.slice(2) || h.endsWith(p.slice(1)))) return raw;
    if (p.includes('*')) {
      const re = new RegExp(`^${p.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      if (re.test(h)) return raw;
    }
  }
  return null;
}

/**
 * Validate URL safety (protocol whitelist, blocked patterns, SSRF guard, length limits).
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {boolean} [opts.blockInternal=true] 是否拦截内网/回环（open 档可置 false；
 *        置 false 时**仍然**拦截链路本地/云元数据，属硬核心）。
 * @param {string[]} [opts.denyHosts] 用户维护的禁区主机（禁用区域档）。
 * @param {string[]} [opts.allowedProtocols] 覆盖协议白名单。
 * @returns {{valid:boolean, error?:string, url?:string, hardCore?:boolean}}
 */
function validateUrl(url, opts = {}) {
  const blockInternal = opts.blockInternal !== false;
  const denyHosts = Array.isArray(opts.denyHosts) ? opts.denyHosts : [];
  const protocols = Array.isArray(opts.allowedProtocols) && opts.allowedProtocols.length
    ? opts.allowedProtocols
    : ALLOWED_URL_PROTOCOLS;

  if (!url || typeof url !== 'string') {
    return { valid: false, error: 'URL 不能为空' };
  }

  // 限制最大长度
  if (url.length > MAX_URL_LENGTH) {
    return { valid: false, error: `URL 过长（最大 ${MAX_URL_LENGTH} 字符）` };
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { valid: false, error: `URL 格式无效: ${url}` };
  }

  // 协议白名单
  if (!protocols.includes(parsed.protocol)) {
    return { valid: false, error: `不允许的协议: ${parsed.protocol}（仅允许 http/https）` };
  }

  // 硬核心：链路本地 / 云元数据端点 —— 任何档位都拦，不可通过配置放行
  if (isLinkLocalHost(parsed.hostname)) {
    return {
      valid: false,
      hardCore: true,
      error: `云元数据/链路本地地址属不可卸安全底线，任何权限档位均拒绝: ${parsed.hostname}`,
    };
  }

  // 用户禁区（禁用区域档）
  const denied = matchHostPattern(parsed.hostname, denyHosts);
  if (denied) {
    return { valid: false, error: `命中用户禁区主机: ${parsed.hostname}（规则 ${denied}）` };
  }

  // SSRF 防护：拦截导航到内网/回环/链路本地地址（云元数据 169.254.169.254、
  // 本机回环服务、0.0.0.0 等）。AI 浏览器被诱导访问内网地址可造成信息泄露。
  if (blockInternal && isSsrfHost(parsed.hostname)) {
    return { valid: false, error: `不允许导航到内网/回环地址（SSRF 防护）: ${parsed.hostname}` };
  }

  // 禁止导航（精确 hostname + path 前缀匹配）
  for (const { hostname, pathPrefix } of BLOCKED_URL_PATTERNS) {
    if (parsed.hostname === hostname && parsed.pathname.startsWith(pathPrefix)) {
      return { valid: false, error: `不允许导航到受限制的地址: ${hostname}${pathPrefix}` };
    }
  }

  return { valid: true, url: parsed.href };
}

module.exports = {
  ALLOWED_URL_PROTOCOLS,
  BLOCKED_URL_PATTERNS,
  METADATA_HOSTNAMES,
  MAX_URL_LENGTH,
  isLinkLocalIpv4,
  isLinkLocalHost,
  isSsrfIpv4,
  isSsrfHost,
  matchHostPattern,
  normalizeHost,
  validateUrl,
};
