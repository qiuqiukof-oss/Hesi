/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Relaxed CSP for a local-only loopback app. We never fully disable CSP
// (defense-in-depth against any injected inline script), but we allow inline
// <script>/<style> because the SPA shell + bundle rely on them, and we allow
// local ws/http + https image/font loading. External navigations stay blocked
// by default-src 'self'.

// 端口从 lib/port 单一事实源读取（默认 4264），保证与 server.js 监听端口同步，
// 避免改 PORT 后 CSP 白名单指向已不存在的端口而 WS 握手被拦截白屏。
const { getPort } = require('./port');

module.exports = {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // 脚本来源收紧：仅信任同源(self)与本地内联。
      // 历史上此处放行了 7 个第三方 CDN 镜像域（mermaid 多镜像回退），属供应链信任面。
      // mermaid 已本地化至 /vendor/mermaid，不再信任任何第三方 CDN。
      // 仅保留 cdn.jsdelivr.net：graphviz(@hpcc-js/wasm) 与 plantuml(@plantuml/core)
      // 的 wasm 暂无法本地化（@hpcc-js/wasm@2.15.0 的 npm 包未随附 .wasm，需后续单独处理），
      // 故这两个图表引擎仍走该单一 CDN 域。后续若完成本地化可彻底移除。
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://cdn.jsdelivr.net",
      ],
      // HTML 属性形式的 inline handler（如 <button onclick="...">、innerHTML 拼接的
      // onclick）受 script-src-attr 约束。helmet 默认值为 'none'，会拦截全站所有
      // 内联事件处理器。本机 loopback 应用已整体放开 script-src 的 'unsafe-inline'，
      // 此处对等放开 script-src-attr，消除 "inline event handler violates CSP" 报错。
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: (() => {
        const port = getPort();
        // 'self' 放行同源 WS（前端 ws 地址按 location.host 拼接，含 192.168.x.x 局域网）；
        // 下面 127.0.0.1/[::1] 为冗余兜底。
        return ["'self'", `ws://127.0.0.1:${port}`, `ws://[::1]:${port}`, `http://127.0.0.1:${port}`, `http://[::1]:${port}`];
      })(),
      frameSrc: ["'self'", 'https:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      // Hesi 默认是纯 HTTP 本地/局域网服务，无 HTTPS。Helmet 默认会启用
      // upgrade-insecure-requests，导致浏览器把 http://192.168.x.x:4264/ 下的
      // 所有 CSS/JS/WS 子资源升级到 https，而服务没有 HTTPS → 子资源全部加载
      // 失败，页面呈现为无样式裸 DOM。显式设为 null 关闭该指令。
      "upgrade-insecure-requests": null,
    },
  },
  crossOriginEmbedderPolicy: false,
  frameguard: { action: 'sameorigin' },
};
