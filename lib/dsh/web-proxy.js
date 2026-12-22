/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

// ============================================================
// DSH Web UI 反向代理（同源桥接）
//
// 背景：DSH 面板在 Hesi 里以 iframe 内嵌。此前 iframe 直连
//   http://127.0.0.1:3080，存在两个问题：
//   1) Hesi 走 https（企业模式默认带证书）时，https 页面嵌 http
//      iframe 被 Chrome 当作混合内容拦截 → “已阻止此内容”。
//   2) 远程访问 Hesi 时，iframe 里的 127.0.0.1 指向访问者自己的
//      机器而非 Hesi 服务器，页面必然打不开。
//
// 解法：Hesi 在自身端口上以 `/dsh-web/*` 反向代理到 DSH 的
//   127.0.0.1:{port}/*，iframe 改挂同源相对路径。协议自动跟随
//   Hesi（http/https 均可），远程访问也走 Hesi 服务器中转。
//
// 两个转发通道：
//   A. /dsh-web/*  → DSH 静态资源（HTML 绝对路径重写 + CSP 剥离）
//   B. /api/*      → DSH 前端把 API 硬编码为 location.origin + '/api/...'
//                    （client.js 的 API_PATH="/api"），匹配不到 Hesi 路由的
//                    /api 请求回源到 DSH 进程（不剥前缀）。
// 关键处理：
//   · Origin 改写为 DSH 端口（DSH 校验 Origin===Host，否则 403）
//   · 删除 content-length（请求体在中间件链中可能已被消费，保留会挂起）
//   · 剥离 helmet 注入的 CSP（DSH 前端含 new Function，需 unsafe-eval）
//   · WebSocket upgrade 透传（/dsh-web 与 /api/events.*）
// ============================================================

const http = require('http');

/**
 * 重写 DSH 的 HTML 响应：把绝对资源路径（/plugins/…、/assets/… 等）加
 * /dsh-web 前缀。iframe 挂在 /dsh-web/ 下时，浏览器会把 HTML 里的绝对路径
 * 解析到 Hesi 根路径（404）；加前缀后经代理还原回 DSH 端口，页面才能加载。
 * @param {string} html @returns {string}
 */
function rewriteHtmlPaths(html) {
  return html
    .replace(/(["'()])\/(plugins|assets|_dsh)\//g, `$1/dsh-web/$2/`)
    .replace(/(["'()])\/(manifest\.webmanifest|favicon\.svg)/g, `$1/dsh-web/$2`);
}

/**
 * 安全上下文 polyfill：`crypto.randomUUID()` 仅在 https 或 localhost 可用。
 * 员工通过 http://<局域网 IP>:4264 访问时（不可信 origin）该 API 是
 * undefined —— DSH 前端大量用它生成消息/RPC/工作区 ID（报错 `crypto.randomUUID
 * is not a function`，选择工作区、保存设置全部失败）。
 * 在代理的 HTML 里注入 polyfill：缺失时用 `getRandomValues`（所有上下文可用）
 * 实现标准 UUID v4。不碰 DSH 包，升级无影响。
 */
const CRYPTO_UUID_POLYFILL = `<script>(function(){var c=window.crypto;if(!c||typeof c.getRandomValues!=='function'||typeof c.randomUUID==='function')return;c.randomUUID=function(){var b=new Uint8Array(16);c.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var h='';for(var i=0;i<16;i++){h+=b[i].toString(16).padStart(2,'0')}return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)};})();</script>`;

/** 在 HTML 的 <head 前注入 polyfill（注入总是无害：已存在该函数则立即 return）。 */
function injectPolyfill(html) {
  const head = '<head';
  const at = html.indexOf(head);
  if (at === -1) return CRYPTO_UUID_POLYFILL + '\n' + html;
  return html.slice(0, at) + CRYPTO_UUID_POLYFILL + '\n' + html.slice(at);
}

/** 组装转发请求头：Origin/Host 改写 + 清理可能致 DSH 挂起/403 的头。 */
function buildForwardHeaders(req, port, extra) {
  const h = { ...req.headers };
  if (h.origin) h.origin = `http://127.0.0.1:${port}`;
  h.host = `127.0.0.1:${port}`;
  delete h['x-forwarded-host'];
  delete h['content-length'];
  delete h['transfer-encoding'];
  return { ...h, ...extra };
}

/** 剥离 Hesi helmet 注入的 CSP（DSH 前端需要 eval；DSH 为本地受信子进程）。 */
function stripCsp(headers) {
  const out = { ...headers };
  delete out['content-security-policy'];
  delete out['content-security-policy-report-only'];
  return out;
}

/**
 * 创建 DSH web 反向代理中间件。
 * @param {() => number} getPortFn — 返回 DSH 当前监听端口（0 = 未运行）
 * @returns {import('express').RequestHandler}
 */
function createDshWebProxy(getPortFn) {
  const PREFIX = '/dsh-web';

  /** 转发单个 HTTP 请求到 DSH（剥掉 /dsh-web 前缀后回源）。 */
  function forward(req, res) {
    const port = getPortFn();
    if (!port) {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('DSH 引擎未运行');
      return;
    }
    // 客户端可能在响应途中断开（刷新/关闭页面）。Express res 在断开连接上
    // write/end 会抛 ECONNABORTED，同样会冒泡成 uncaughtException 杀全服务。
    // 这里静默吞掉：连接中止不是应用错误，代理应把错误局限在单条请求上。
    res.on('error', () => { /* 客户端断开，忽略 */ });
    // helmet 在代理之前已把 CSP 头 set 到 res 上（请求阶段），writeHead 合并时
    // 会保留；必须在 writeHead 前显式移除，DSH 前端才能 eval（Vite new Function）。
    res.removeHeader('content-security-policy');
    res.removeHeader('content-security-policy-report-only');
    // 剥掉 /dsh-web 前缀后转发原路径（含 query）
    const targetPath = (req.url || '/').replace(/^\/dsh-web(?=\/|$)/, '') || '/';
    const outHeaders = buildForwardHeaders(req, port);

    let proxyReq;
    try {
      proxyReq = http.request(
        {
          host: '127.0.0.1',
          port,
          path: targetPath,
          method: req.method,
          headers: outHeaders,
        },
        (proxyRes) => {
          const outHeaders2 = stripCsp(proxyRes.headers);
          const ct = String(outHeaders2['content-type'] || '');
          if (ct.includes('text/html')) {
            // HTML 需要重写绝对路径；缓冲后整体替换再下发。
            // 注意：DSH 原始响应可能带 Transfer-Encoding: chunked（原生 node http
            // 无 content-length 时自动分块）；若同时带 content-length 与
            // transfer-encoding 会触发 HPE_INVALID_CONTENT_LENGTH。重写后把这两个
            // 头也删掉，交给 Express/compression 按自身规则重新编码。
            const chunks = [];
            proxyRes.on('data', (c) => chunks.push(c));
            proxyRes.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              // 1) 绝对资源路径加 /dsh-web 前缀；2) 注入 crypto.randomUUID polyfill
              //    （http 局域网 IP 非安全上下文下该 API 缺失，选择工作区/保存设置报错）。
              const rewritten = injectPolyfill(rewriteHtmlPaths(body));
              delete outHeaders2['content-length'];
              delete outHeaders2['transfer-encoding'];
              try {
                res.writeHead(proxyRes.statusCode, outHeaders2);
                res.end(rewritten);
              } catch { /* 客户端断开，忽略 */ }
            });
            proxyRes.on('error', (err) => res.destroy(err));
            return;
          }
          try {
            res.writeHead(proxyRes.statusCode, outHeaders2);
            proxyRes.pipe(res);
          } catch { /* 客户端断开，忽略 */ }
        }
      );
    } catch (e) {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`DSH 代理失败: ${e.message}`);
      } else {
        res.destroy();
      }
      return;
    }

    proxyReq.on('error', (err) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      try {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`DSH 代理失败: ${err.message}`);
      } catch { /* 客户端断开，忽略 */ }
    });


    // Hesi 的全局 body-parser（lib/body-limits.js）在路由挂载前已解析 body，
    // 请求流随之结束（req.complete=true）——从流读 body 必然为空。改用 body-parser
    // 留下的 req.body 重新序列化转发，保证 DSH 收到完整 JSON。
    // 注意：body-parser 对 GET 也会置 req.body = {}，但 DSH 拒绝「GET 带 body」
    // （400）。只有带请求体的方法（POST/PUT/PATCH）才转发 body。
    const HAS_BODY_METHOD = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
    let rawBody = null;
    if (HAS_BODY_METHOD) {
      const rb = req.body;
      if (rb !== undefined) {
        try { rawBody = Buffer.from(JSON.stringify(rb)); } catch { rawBody = null; }
      }
    }
    if (rawBody) proxyReq.write(rawBody);
    proxyReq.end();
    req.on('error', (err) => proxyReq.destroy(err));
  }

  /** 向（可能已断开的）socket 安全写数据：客户端断开（ECONNABORTED/EPIPE/ECONNRESET）
   *  是 WebSocket 转发中的常态（员工刷新/关闭页面），绝不能让它冒泡成 uncaughtException
   *  —— Hesi 的全局处理器会把任何未捕获异常当 FATAL 优雅关停整个服务（曾因
   *  `write ECONNABORTED` 导致全服务崩溃、员工端全部 ERR_CONNECTION_REFUSED）。 */
  function safeWrite(socket, chunk) {
    try {
      socket.write(chunk);
    } catch {
      /* 对端已断开，忽略 */
    }
  }

  /** 给升级链路两端加 error 守卫：任一端断开都只销毁另一端，不向外抛。 */
  function guardUpgradeSockets(socket, proxySocket) {
    socket.on('error', () => { try { proxySocket.destroy(); } catch { /* ignore */ } });
    proxySocket.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } });
    socket.on('close', () => { try { proxySocket.destroy(); } catch { /* ignore */ } });
    proxySocket.on('close', () => { try { socket.destroy(); } catch { /* ignore */ } });
  }

  /** 转发 WebSocket upgrade 到 DSH（/dsh-web 与 /api/events.*，剥前缀）。 */
  function forwardUpgrade(req, socket, head) {
    const port = getPortFn();
    if (!port) {
      socket.destroy();
      return;
    }
    const targetPath = (req.url || '/').replace(/^\/dsh-web(?=\/|$)/, '') || '/';
    const outHeaders = buildForwardHeaders(req, port, { connection: 'upgrade' });
    const proxyReq = http.request({
      host: '127.0.0.1',
      port,
      path: targetPath,
      method: req.method || 'GET',
      headers: outHeaders,
    });
    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      guardUpgradeSockets(socket, proxySocket);
      // 101 响应的头必须**完整透传**：WebSocket 握手的必需头是
      // `Connection: Upgrade` + `Upgrade: websocket` + `Sec-WebSocket-Accept`。
      // 曾因跳过 connection 头导致浏览器收到不完整的 101 → 判定握手失败 →
      // 前端 `[web-runtime] connection lost, retry #N` 循环（员工端设置页/事件
      // 流时断时续）。Node 的 http 库会把 connection 头解析为小写键
      // `connection`，值含 `upgrade`；按原样转发即可。
      safeWrite(socket, `HTTP/${proxyRes.httpVersion} ${proxyRes.statusCode} ${proxyRes.statusMessage}\r\n`);
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        // 不剥离任何头；只有 hop-by-hop 的 transfer-encoding 需要去掉
        // （101 后是裸 socket 流，该头无意义且会误导对端）。
        if (k === 'transfer-encoding') continue;
        safeWrite(socket, `${k}: ${v}\r\n`);
      }
      safeWrite(socket, '\r\n');
      if (proxyHead && proxyHead.length) safeWrite(socket, proxyHead);
      proxySocket.pipe(socket);
      socket.pipe(proxySocket);
    });
    proxyReq.on('error', () => {
      socket.destroy();
    });
    proxyReq.end();
  }

  // Express 中间件：GET /dsh-web/* 及子资源
  const middleware = (req, res, next) => {
    if (req.url === PREFIX || req.url.startsWith(PREFIX + '/')) {
      return forward(req, res);
    }
    next();
  };
  middleware.PREFIX = PREFIX;
  middleware.forwardUpgrade = forwardUpgrade;

  /**
   * DSH API 回源中间件：DSH 前端把 API 硬编码为 `location.origin + '/api/...'`
   * （client.js 的 API_PATH="/api"），因此请求会打到 Hesi 自身的 /api/*。
   * Hesi 的 API 路由先匹配（/api/chat、/api/dsh/* 等），匹配不到的才落到这里
   * ——此时转发给 DSH 进程（不剥前缀，DSH 的 API 路径就是 /api/...）。
   * 挂载位置：notFoundHandler 之前。DSH 未运行时保持 Hesi 原有 404。
   */
  const apiFallback = (req, res, next) => {
    if (!req.url.startsWith('/api/')) return next();
    if (!getPortFn()) return next(); // DSH 未运行 → 保持 Hesi 的 404
    return forward(req, res);
  };

  /**
   * DSH 插件通道回源：DSH 前端的 HMR 驱动用 `new EventSource('/plugins/events')`
   * （绝对路径）订阅插件 SSE 通道，dsh-client-hmr 硬编码该端点，不走 /dsh-web 前缀。
   * 请求打到 Hesi 根级 /plugins/* → Hesi 无此路由（Hesi 的插件管理在 /api/plugins 下）
   * → 404，员工端表现为「DSH 设置调不了」。这里把根级 /plugins/* 回源给 DSH
   * （不剥前缀，DSH 的插件路径就是 /plugins/...），与 apiFallback 同构。
   * 注意：必须放在 Hesi 自身路由之后（apiFallback 挂载点即在此），避免误吞 Hesi 的 /api/plugins。
   */
  const pluginsFallback = (req, res, next) => {
    if (!req.url.startsWith('/plugins/')) return next();
    if (!getPortFn()) return next(); // DSH 未运行 → 保持 Hesi 的 404
    return forward(req, res);
  };

  /**
   * 判断 upgrade 请求是否属于 DSH（/dsh-web/* 静态代理 + /api/events.* 事件流）。
   * @param {string} url @returns {boolean}
   */
  function isDshUpgrade(url) {
    return url === PREFIX || url.startsWith(PREFIX + '/') || url.startsWith('/api/events.');
  }

  middleware.apiFallback = apiFallback;
  middleware.pluginsFallback = pluginsFallback;
  middleware.isDshUpgrade = isDshUpgrade;
  return middleware;
}

module.exports = { createDshWebProxy };
