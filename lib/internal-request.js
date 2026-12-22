/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 内部转发请求（2026-08-14）
// ------------------------------------------------------------
// bot 通道 / AI 工具把请求内部转发到本机 /api（127.0.0.1:{PORT}）。
// 此前硬编码 http:// —— 服务为 https 模式（HESI_SSL_CERT/KEY）时
// http 端口不通 → fetch failed → bot 消息全部「处理失败」。
//
// 本 helper 零依赖（node:http/https + Readable.toWeb）：
//   - 协议自适应：https 模式 → https://127.0.0.1:{PORT}（自签证书容忍，
//     rejectUnauthorized:false 仅限本机回环内部转发）
//   - 返回 fetch 兼容对象（ok/status/headers/body(getReader 的 web stream)/
//     text()/json()），调用方无需改动读取方式
// ============================================================
const http = require('http');
const https = require('https');
const { Readable } = require('stream');
const { getPort } = require('./port');
const { isHttpsConfigured } = require('./server-factory');

/** 内部转发基址（https 模式自适应） */
function internalBase() {
  return isHttpsConfigured() ? `https://127.0.0.1:${getPort()}` : `http://127.0.0.1:${getPort()}`;
}

/**
 * 内部转发请求（fetch 兼容）。
 * @param {string} path — 以 / 开头（如 '/api/chat'）
 * @param {{ method?: string, headers?: object, body?: object, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, status: number, headers: object, body: import('stream').Readable, text(): Promise<string>, json(): Promise<any> }>}
 */
function internalFetch(path, opts = {}) {
  const { method = 'GET', headers = {}, body, timeoutMs = 120000 } = opts;
  return new Promise((resolve, reject) => {
    const base = internalBase();
    const mod = base.startsWith('https') ? https : http;
    const url = new URL(base + path);
    const req = mod.request(
      {
        host: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        // 仅本机回环内部转发：自签证书容忍（Hesi 自签 hesi-certs）
        rejectUnauthorized: false,
        // Hesi 证书 CN=localhost —— IP 直连需带 SNI，否则服务端 TLS 关闭连接（socket hang up）
        servername: 'localhost',
        timeout: timeoutMs,
      },
      (res) => {
        const webBody = Readable.toWeb(res);
        const result = {
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: res.headers,
          body: webBody,
        };
        result.text = async function text() {
          let s = '';
          for await (const chunk of res) s += chunk;
          return s;
        };
        result.json = async function json() {
          return JSON.parse(await result.text());
        };
        resolve(result);
      }
    );
    req.on('timeout', () => req.destroy(new Error(`internal request timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

module.exports = { internalBase, internalFetch };
