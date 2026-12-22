/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * SSRF 防护集中化（审查建议 #2）——「用户可控 URL」出站请求统一防线。
 *
 * 防护内容：
 *   1. DNS 解析 → 仅允许公网 IPv4（拒绝私网/回环/链路本地/CGN/组播/保留段）
 *   2. 元数据端点显式黑名单（169.254.169.254 等，任何选项下都禁）
 *   3. redirect:'manual' 逐跳跟随，每跳重校验，≤6 跳，跳内网即拒绝
 *   4. 超时（默认 8s）+ 响应大小上限（默认 10MB）
 *   5. 默认禁回环；内部可信工具显式 `allowLoopback: true`（责任明确）
 *
 * 范围：只管用户可控 URL（bot 图床/网页抓取/粘贴链接）。可信业务出站
 * （LLM API/连接器/kb-bridge/git）与 internalFetch（内部回环转发）不并入。
 *
 * 用法：
 *   const { fetchSafe } = require('../lib/fetch-safe');
 *   const res = await fetchSafe(userUrl, { maxBytes: 10 * 1024 * 1024 });
 */

const dns = require('node:dns').promises;

/** 元数据端点（云厂商 credential 服务）——硬黑名单，任何选项下都禁 */
const METADATA_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', 'metadata.azure.com', '169.254.170.2']);

/** 默认响应上限 10MB */
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
/** 默认超时 8s */
const DEFAULT_TIMEOUT_MS = 8000;
/** 最大重定向跳数（含首跳共 MAX+1 次请求） */
const MAX_REDIRECTS = 5;

/** IPv4 私网/回环/保留段判断（SSRF 防护用） */
function isPrivateIp(ip) {
  if (METADATA_HOSTS.has(ip)) return true; // 元数据端点硬黑名单
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 10) return true;                        // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true;          // 192.168/16
  if (a === 127) return true;                       // 127/8 回环
  if (a === 169 && b === 254) return true;          // 169.254/16 链路本地
  if (a === 0) return true;                         // 0.0.0.0/8
  if (a >= 224) return true;                        // 组播/保留
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGN
  return false;
}

/** DNS 解析 host，全地址须为公网 IPv4；allowLoopback 时放行回环。 */
async function assertPublicDns(host, { allowLoopback = false } = {}) {
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error('域名解析失败');
  }
  if (!addresses.length) throw new Error('域名解析失败');
  for (const a of addresses) {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(a.address)) throw new Error('目标不可达（仅允许公网 IPv4）');
    const priv = isPrivateIp(a.address);
    if (priv && !(allowLoopback && (a.address.startsWith('127.') || a.address === '::1'))) {
      throw new Error('目标不可达（仅允许公网地址）');
    }
  }
}

/**
 * 安全出站请求：公网校验 + 逐跳重定向校验 + 超时 + 大小上限。
 * @param {string} url
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs=8000]
 * @param {number} [opts.maxBytes=10MB]
 * @param {boolean} [opts.allowLoopback=false] - 内部可信工具显式开启（默认关闭）
 * @param {object} [opts.headers] - 额外请求头
 * @param {boolean} [opts.returnBody=true] - false 时只做请求校验（用于探测）
 * @returns {Promise<{ ok: boolean, status: number, headers: object, body?: Buffer, error?: string }>}
 *   成功 ok=true + body；失败 ok=false + error（绝不抛，便于调用方降级）
 */
async function fetchSafe(url, opts = {}) {
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes || DEFAULT_MAX_BYTES;
  const allowLoopback = opts.allowLoopback === true;

  let current;
  try {
    current = new URL(url);
    if (!/^https?:$/i.test(current.protocol)) return { ok: false, error: '仅支持 http/https' };
  } catch {
    return { ok: false, error: 'URL 非法' };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      // 每一跳（含初始 URL）都重新校验目标为公网 IPv4
      try {
        await assertPublicDns(current.hostname, { allowLoopback });
      } catch (e) {
        return { ok: false, error: e.message };
      }
      res = await fetch(current, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: opts.headers || {},
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break; // 无 Location 的 3xx → 按非重定向处理（下方 !ok）
        try {
          current = new URL(loc, current);
        } catch {
          return { ok: false, error: '重定向目标非法' };
        }
        continue;
      }
      break;
    }
    if (!res) return { ok: false, error: '请求失败' };
    if (res.status >= 300 && res.status < 400) return { ok: false, error: '重定向次数超限' };
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const hdrs = {};
    res.headers.forEach((v, k) => { hdrs[k] = v; });
    if (opts.returnBody === false) {
      // 探测模式：不读 body（避免大文件下载），释放连接
      res.body?.cancel?.().catch?.(() => {});
      return { ok: true, status: res.status, headers: hdrs };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) return { ok: false, error: `超过 ${Math.round(maxBytes / 1048576)}MB 限制` };
    return { ok: true, status: res.status, headers: hdrs, body: buf };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '请求超时' : (e && e.message) || String(e);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchSafe, isPrivateIp, assertPublicDns };
