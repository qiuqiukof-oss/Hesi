/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Builtin Tool: web_search
//
// 搜索互联网（唯一路径：web-grounding 本机浏览器真实搜索，零 API key）。
// 历史：曾有 Bing/Tavily/DuckDuckGo API 链式回退（../providers），
// 因 API 渠道返回结果长期被污染（无关结果/过期缓存）已移除，
// 统一走 web-grounding。原 providers 目录保留备查，不再被引用。
// ============================================================

const { read: wgRead, status: wgStatus } = require('../../../plugins/web-grounding/lib');

/**
 * 在当前 registry 上注册 web_search 工具。
 * @param {import('../registry').ToolRegistry} registry
 * @param {object} deps
 * @param {import('../cache').LRUCache} deps.cache
 * @param {import('../rate-limit').TierTokenBucketMap} deps.rateLimiter
 */
function register(registry, deps) {
  const { cache, rateLimiter } = deps;

  registry.register({
    name: 'web_search',      description: '搜索互联网。通过 web-grounding（本机浏览器真实搜索，零 API key）返回结果列表（标题+链接+摘要）。中文：搜索网页',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词，支持中文',
        },
        count: {
          type: 'number',
          description: '返回结果数量，默认 8，最大 20',
          default: 8,
        },
      },
      required: ['query'],
    },
    execute: async (args, broadcastFn, requestId, sessionId, tierCfg) => {
      const query = (args.query || '').trim();
      const count = Math.min(args.count || 8, 20);
      if (!query) return 'Error: query is required';

      // 限流检查（G7 档位化）：按权限档位选择令牌桶，web_search 消耗 2 个 token（按 requestId 隔离）
      // 注意 TokenBucketMap.tryConsume(key, cost, tier) 的参数顺序：key 在前、cost 在后
      const _tierId = (tierCfg && tierCfg.tier) || 'default';
      if (!rateLimiter.tryConsume(requestId, 2, _tierId)) {
        return 'Error: 请求过于频繁，请稍后再试（已触发防失控安全阀，通常意味着短时间内调用了异常多次）';
      }

      // 缓存键（web-grounding 自带 60s 短缓存，这里 5 分钟结果缓存进一步去重）
      const cacheKey = `web_search:${query}:${count}`;
      const cached = cache.get(cacheKey);
      if (cached) {
        return cached;
      }

      try {
        const wgResult = await wgRead(query, {
          format: 'json',
          maxChars: 6000,
        });
        if (!wgResult || !wgResult.ok) {
          const st = wgStatus();
          const hint = st && !st.ready ? `（${st.note || 'web-grounding 未就绪'}）` : '';
          return `Search error: ${(wgResult && wgResult.error) || 'web-grounding 无响应'}${hint}`;
        }
        const results = (wgResult.results || []).slice(0, count);
        if (results.length === 0) {
          return `(无结果，引擎：${wgResult.engineSource || 'unknown'})`;
        }
        let output = `Web Search Results for "${query}" (web-grounding, 约 ${results.length} 条结果):\n\n`;
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          output += `[${i + 1}] ${r.title}\n    URL: ${r.url}${r.snippet ? '\n    ' + r.snippet : ''}\n\n`;
        }
        cache.set(cacheKey, output);
        return output;
      } catch (err) {
        return `Search error: ${err.message}`;
      }
    },
  });
}

module.exports = { register };