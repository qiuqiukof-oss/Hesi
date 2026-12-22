/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// ============================================================
// HTTP(S) server 工厂（内置 HTTPS，v0.9.5.1）
//
// Hesi 自己当 TLS 终结者（无需外部反代）：.env 配了 HESI_SSL_CERT /
// HESI_SSL_KEY 且文件可读 → https.createServer；否则维持 http（向后兼容，
// 行为与未升级前完全一致）。wsManager.attach(srv) 挂同一 server，
// HTTPS 下自动变 wss，所有 WS 通道零改动。
//
// 证书生成（内网无域名，用 mkcert 带 IP SAN）：
//   mkcert -install && mkcert <服务器IP>
// 要杜绝浏览器「证书不受信任」提示，须把 mkcert 根 CA（mkcert -CAROOT
// 下的 rootCA.pem）分发安装到员工电脑「受信任的根证书颁发机构」。
// ============================================================
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// 内置证书（随仓库/发行携带，mkcert 生成含 IP SAN）：未显式配置
// HESI_SSL_CERT/KEY 时作为「默认 https」兜底；彻底无证书的裁剪发行才回退 http。
// HESI_CERTS_DIR 可覆盖证书目录（测试/裁剪发行用；mcp/config.js 同一判定）。
// 动态读取：env 变更（测试/运行时）即时生效，避免模块加载时固化。
function getCertsDir() {
  return process.env.HESI_CERTS_DIR || path.join(ROOT, 'hesi-certs');
}
const BUNDLED_CERT = () => path.join(getCertsDir(), 'server.pem');
const BUNDLED_KEY = () => path.join(getCertsDir(), 'server-key.pem');

/**
 * 解析实际使用的证书/私钥路径（与 createServerFactory 共用同一份判定，
 * 单一事实源）。HESI_HTTPS=0 强制 http → 返回 null；否则取
 * HESI_SSL_CERT/KEY 或内置兜底证书路径。只返回「路径字符串」，不校验可读性。
 * @returns {{ cert: string, key: string } | null}
 */
function resolveCertKeyPaths() {
  if (process.env.HESI_HTTPS === '0') return null;
  const cert = process.env.HESI_SSL_CERT || BUNDLED_CERT();
  const key = process.env.HESI_SSL_KEY || BUNDLED_KEY();
  if (!cert || !key) return null;
  return { cert, key };
}

/** 是否 HTTPS：与 createServerFactory 保持一致——不仅看变量是否「设置」，
 *  还要证书/私钥文件真实可读。否则会出现「isHttpsConfigured 判 true（cookie
 *  标 Secure）+ createServerFactory 读密钥失败回退 http」的错位，导致明文连接
 *  上浏览器丢弃 Secure cookie、局域网登录无法持久化。HESI_HTTPS=0 强制 http。 */
function isHttpsConfigured() {
  const paths = resolveCertKeyPaths();
  if (!paths) return false;
  try {
    fs.accessSync(paths.cert, fs.constants.R_OK);
    fs.accessSync(paths.key, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 返回 server 工厂。证书文件缺失/不可读 → 警告并回退 http（不阻断启动，
 * 防误配导致服务起不来；启动日志会明确提示当前是 http 还是 https）。
 *
 * @returns {{ kind: 'http'|'https', create: (app: Function) => import('http').Server }}
 */
function createServerFactory() {
  // HESI_HTTPS=0 显式强制 http：内网受控部署无需证书（mesh 等需 secure context 的
  // 功能在 http://内网 IP 下由浏览器 WebCrypto 限制不可用，见 docs/权限平衡方案）。
  // 证书路径解析与 isHttpsConfigured 共用 resolveCertKeyPaths()，保证两者判定一致。
  const paths = resolveCertKeyPaths();
  if (!paths) {
    return { kind: 'http', create: (app) => http.createServer(app) };
  }
  try {
    const cert = fs.readFileSync(paths.cert);
    const key = fs.readFileSync(paths.key);
    return {
      kind: 'https',
      create: (app) => https.createServer({ cert, key }, app),
    };
  } catch (e) {
    console.warn('[server] HTTPS 证书读取失败，回退 http：', e.message);
  }
  return {
    kind: 'http',
    create: (app) => http.createServer(app),
  };
}

/**
 * 明文 HTTP → HTTPS 引导端口（HESI_HTTP_REDIRECT_PORT）。
 * 员工误输 http:// 时不再看到 ERR_EMPTY_RESPONSE（https server 收到明文
 * 直接断连），而是 301 跳转到 https 同源同路径。
 */
function createHttpRedirectServer(httpsPort) {
  return http.createServer((req, res) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '') || 'localhost';
    const target = `https://${host}:${httpsPort}${req.url || '/'}`;
    res.writeHead(301, { Location: target });
    res.end();
  });
}

module.exports = { createServerFactory, isHttpsConfigured, createHttpRedirectServer };
