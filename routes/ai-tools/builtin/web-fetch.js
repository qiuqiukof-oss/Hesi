/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Builtin Tool: web_fetch
//
// 获取 URL 内容，返回纯文本或 HTML。
// 支持 JSON 自动格式化，自动清洗 HTML 标签。
// 可选 Playwright JS 渲染降级。
// ============================================================

// G6（SSRF 护栏）：共享 URL 校验层（链路本地/内网/云元数据/协议白名单），
// 由 lib/url-guard.js 单一事实源提供，与浏览器路由、web_search 共用判定。
const { validateUrl } = require('../../../lib/url-guard');
// 按权限档位决定 SSRF 策略（default/deny 拦截内网，open 仅留硬核心）。
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { resolveTier, ssrfPolicy } = require('../../../lib/policy-service');

/**
 * 在当前 registry 上注册 web_fetch 工具。
 * @param {import('../registry').ToolRegistry} registry
 */
function register(registry) {
  registry.register({
    name: 'web_fetch',
    noTruncate: true, // 内部自己做截断
    description: '获取一个 URL 的内容并返回纯文本/HTML。适用于读取网页、API 响应、文档等。注意：某些网站可能会屏蔽自动化抓取。中文：抓取网页内容',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '要抓取的完整 URL（必须以 http:// 或 https:// 开头）',
        },
        maxLength: {
          type: 'number',
          description: '最大返回字符数，默认 10000，最大 50000',
          default: 10000,
        },
        format: {
          type: 'string',
          enum: ['text', 'html'],
          description: '返回格式：text（纯文本，自动去标签）或 html（原始 HTML）',
          default: 'text',
        },
        jsRender: {
          type: 'boolean',
          description: '如果页面是 SPA 或需要 JS 渲染，尝试使用 Playwright 渲染（需要已安装 playwright）',
          default: false,
        },
      },
      required: ['url'],
    },
    execute: async (args, broadcastFn, requestId, sessionId, tierCfg) => {
      const url = (args.url || '').trim();
      const maxLength = Math.min(args.maxLength || 10000, 50000);
      const format = args.format || 'text';
      const useJsRender = args.jsRender === true;

      if (!url) return 'Error: url is required';
      if (!/^https?:\/\//i.test(url)) return 'Error: URL must start with http:// or https://';

      // G6（SSRF 护栏）：按权限档位决定是否拦截内网地址。云元数据 / 链路本地端点
      // 属不可卸硬核心，任何档位（含 open）都拦截。validateUrl 同时做协议白名单与长度校验。
      const tier = tierCfg || resolveTier(null);
      const net = ssrfPolicy(tier);
      const guard = validateUrl(url, { blockInternal: net.blockInternal, denyHosts: net.denyHosts });
      if (!guard.valid) {
        return `Error: ${guard.hardCore ? '安全底线拦截' : 'URL 被权限档位拒绝'}：${guard.error}`;
      }

      try {
        // 基本 fetch
        let content;
        let contentType;
        let statusCode;

        if (useJsRender) {
          // 尝试 Playwright JS 渲染
          const rendered = await _fetchWithPlaywright(url, net);
          if (rendered) {
            content = rendered;
            contentType = 'text/html';
            statusCode = 200;
          } else {
            // Playwright 不可用，降级到普通 fetch
            const basic = await _basicFetch(url, format, net);
            content = basic.content;
            contentType = basic.contentType;
            statusCode = basic.statusCode;
          }
        } else {
          const basic = await _basicFetch(url, format, net);
          content = basic.content;
          contentType = basic.contentType;
          statusCode = basic.statusCode;
        }

        // 如果普通 fetch 返回空/极少内容，自动尝试 Playwright 渲染
        if (!useJsRender && content.trim().length < 200 && !contentType.includes('json')) {
          const rendered = await _fetchWithPlaywright(url, net);
          if (rendered && rendered.trim().length > content.trim().length) {
            content = rendered;
          }
        }

        if (content.length > maxLength) {
          content = `${content.slice(0, maxLength) 
            }\n\n[... 内容已截断，共 ${content.length} 字符，显示前 ${maxLength} 字符]`;
        }

        return `URL: ${url}\nStatus: ${statusCode}\nContent-Type: ${contentType}\n\n${content}`;
      } catch (err) {
        const { classifyError } = require('../errors');
        const e = classifyError(err);
        // 对某些错误类型提供额外建议
        const suggestion = e.type === 'NETWORK_ERROR' ? ' 建议：检查网络连接或尝试其他 URL。' :
          e.type === 'TIMEOUT' ? ' 建议：网站可能过慢，可尝试 jsRender=true（如已安装 Playwright）。' :
          e.type === 'FORBIDDEN' ? ' 建议：该网站屏蔽了自动化抓取。' : '';
        return `[${e.type}] ${e.message}${suggestion}`;
      }
    },
  });
}

/**
 * 使用 Node.js fetch 获取 URL 内容并清洗。
 */
async function _basicFetch(url, format, netPolicy) {
  const resp = await _followFetch(url, netPolicy, 0);

  const contentType = resp.headers.get('content-type') || 'unknown';
  const statusCode = resp.status;

  if (!resp.ok) {
    throw Object.assign(new Error(`HTTP ${resp.status} ${resp.statusText}`), { status: resp.status, response: { status: resp.status } });
  }

  let content;
  if (contentType.includes('application/json')) {
    const json = await resp.json();
    content = JSON.stringify(json, null, 2);
  } else {
    const text = await resp.text();
    if (format === 'text') {
      content = text
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '')
        .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '')
        .replace(/<header[^>]*>[\s\S]*?<\/header>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    } else {
      content = text;
    }
  }

  return { content, contentType, statusCode };
}

/**
 * 带 SSRF 护栏的重定向跟随（G6）。
 * 用 redirect:'manual' 拦截每一跳，对每个 Location 重新走 validateUrl，
 * 避免 redirect:'follow' 被诱导跳到内网 / 云元数据端点（原 web-fetch 的 SSRF 洞）。
 * 返回最终（非 3xx）Response。
 * @param {string} url
 * @param {object} netPolicy { blockInternal, denyHosts }
 * @param {number} depth 跟随深度，>5 终止防循环
 */
async function _followFetch(url, netPolicy, depth) {
  if (depth > 5) {
    throw Object.assign(new Error('重定向次数过多，已终止（SSRF 防护）'), { status: 403 });
  }
  const guard = validateUrl(url, netPolicy);
  if (!guard.valid) {
    throw Object.assign(
      new Error(guard.hardCore
        ? `云元数据/链路本地地址属不可卸安全底线，拒绝访问: ${url}`
        : `URL 被权限档位拒绝（SSRF 防护）: ${url}`),
      { status: 403 },
    );
  }
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(15000),
    redirect: 'manual',
  });
  if ([301, 302, 303, 307, 308].includes(resp.status)) {
    const loc = resp.headers.get('location');
    if (!loc) {
      throw Object.assign(new Error(`收到重定向但缺少 Location 头 (HTTP ${resp.status})`), { status: resp.status });
    }
    const next = new URL(loc, url).href;
    return _followFetch(next, netPolicy, depth + 1);
  }
  return resp;
}

/**
 * 使用 Playwright 渲染页面并提取文本。
 * 需要已安装 playwright npm 包。
 */
async function _fetchWithPlaywright(url, netPolicy) {
  // 初始 URL 已在 execute() 通过 SSRF 护栏；这里再防御一层（Playwright 自身重定向/JS 跳转不在本工具管控内）
  if (netPolicy) {
    const g = validateUrl(url, netPolicy);
    if (!g.valid) return null;
  }
  try {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      // M4 修复（Playwright SSRF）：拦截浏览器发出的每一个请求，仅放行 netPolicy 允许的
      // 地址；命中内网/链路本地/云元数据等地址一律 abort，彻底阻断「公网 URL 经 302/JS
      // 跳转到内网」的服务器端请求外泄（仅校验初始 URL 拦不住跳转后的请求）。
      if (netPolicy) {
        await page.route('**/*', (route) => {
          const target = route.request().url();
          const g = validateUrl(target, netPolicy);
          if (g.valid) return route.continue();
          return route.abort();
        });
      }
      await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
      const text = await page.evaluate(() => document.body.innerText);
      return text.replace(/\n{3,}/g, '\n\n').trim();
    } finally {
      await browser.close();
    }
  } catch {
    // Playwright 未安装或启动失败 / 跳转被拦截导致导航失败
    return null;
  }
}

module.exports = { register };
