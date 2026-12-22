/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Builtin Tool: kb_search
//
// 让 Hesi AI 助手能检索 KB-Bridge（行业私有化知识库桥）中的行业知识包与
// 本地文档。KB-Bridge 默认运行在 http://127.0.0.1:8900（可用环境变量
// HESI_KB_BRIDGE_URL 覆盖）。若 KB-Bridge 未启动，工具会明确提示，
// 不阻断对话。
//
// 这是"AI 感知 KB-Bridge"的可靠通道：不依赖 MCP 连接器是否启用，
// 直接走 KB-Bridge 的 HTTP /api/search。同时 KB-Bridge 也以 SSE 形态
// 注册为 Hesi 的 MCP 连接器（vendor/connectors/kb_bridge），供其它
// MCP 客户端使用。
// ============================================================

// 与服务端、拉起方共享同一份 KB-Bridge 鉴权 token（首启生成落盘
// data/kb-bridge.token）。拉起方（tray / hesi up）会把 token 注入本进程
// 的 KB_BRIDGE_TOKEN 环境变量；若缺失则回退读文件，确保请求带 Bearer。
const { readKbBridgeToken } = require('../../../lib/kb-bridge-token');

function kbBridgeBase() {
  return (process.env.HESI_KB_BRIDGE_URL || 'http://127.0.0.1:8900').replace(/\/+$/, '');
}

function kbHeaders() {
  const h = { 'Content-Type': 'application/json' };
  const token = process.env.KB_BRIDGE_TOKEN || readKbBridgeToken();
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

async function searchKb(query, { topK = 5, pack = null, scale = null } = {}) {
  const base = kbBridgeBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers: kbHeaders(),
      body: JSON.stringify({ query, topK, pack, scale }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data.hits || [];
  } finally {
    clearTimeout(timer);
  }
}

function register(registry) {
  registry.register({
    name: 'kb_search',
    noTruncate: true,
    description:
      '检索 KB-Bridge 行业知识库（财税代账、餐饮连锁等私有化知识包 + 本地文档），返回带出处的命中片段。' +
      '当用户问题涉及企业制度、财税、行业 SOP、加盟、食安、会员营销等垂直知识时使用。' +
      '返回结果含 source 出处，引用时请标注来源。中文：知识库检索',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '自然语言查询，如「小规模纳税人怎么报税」「门店开店前检查什么」' },
        topK: { type: 'number', description: '返回条数，默认 5', default: 5 },
        pack: { type: 'string', description: '限定知识包 id（如 tax-agency / restaurant），可选' },
        scale: { type: 'string', description: '限定企业规模：micro/small/medium/large/all，可选' },
      },
      required: ['query'],
    },
    execute: async (args) => {
      const query = (args.query || '').trim();
      if (!query) return 'Error: query is required';
      try {
        const hits = await searchKb(query, {
          topK: Number(args.topK) || 5,
          pack: args.pack || null,
          scale: args.scale || null,
        });
        if (!hits.length) return `KB-Bridge 未检索到与「${query}」相关的内容（可能知识包未加载，或 KB-Bridge 服务未启动）。`;
        const text = hits
          .map((h, i) => {
            const src = h.source && h.source.path ? h.source.path : h.ref;
            return `[${i + 1}] 【${h.packName || h.packId || '知识库'}】${h.title}\n出处: ${src}\n${h.text}`;
          })
          .join('\n\n---\n\n');
        return `KB-Bridge 检索结果（${hits.length} 条）：\n\n${text}`;
      } catch (err) {
        if (err.name === 'AbortError') {
          return 'Error: KB-Bridge 请求超时（服务可能未启动或响应慢）。请确认 http://127.0.0.1:8900 是否可达。';
        }
        return `Error: 无法连接 KB-Bridge（${err.message}）。请确认 KB-Bridge 服务已启动（默认 http://127.0.0.1:8900）。`;
      }
    },
  });
}

module.exports = { register };
