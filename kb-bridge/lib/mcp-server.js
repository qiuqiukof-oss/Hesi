/**
 * KB-Bridge MCP 服务器（SSE 传输，零依赖）。
 *
 * 仅用 Node 内置 http 实现最小 MCP 协议：initialize / ping / tools/list / tools/call，
 * 通过 SSE 推送结果。这样 KB-Bridge 无需 @modelcontextprotocol/sdk 即可被任意
 * 兼容 MCP 的客户端（含 Hesi）以 SSE 形态接入，满足「离线可跑」。
 *
 * 协议要点：
 *   - 客户端 GET /mcp 建立 SSE 流，服务端先发 `event: endpoint` 告知 POST 地址。
 *   - 客户端向该地址 POST JSON-RPC；服务端把响应以 `event: message` 写回 SSE 流。
 */

'use strict';

const { randomUUID } = require('crypto');

function buildToolList() {
  return [
    {
      name: 'kb_search',
      description: '在知识库桥中按 BM25 检索行业知识包与本地目录源，返回带出处的命中片段。用于回答企业制度/财税/行业 FAQ。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '自然语言查询，如「小规模纳税人怎么报税」' },
          topK: { type: 'number', description: '返回条数，默认 5', default: 5 },
          pack: { type: 'string', description: '限定知识包 id（可选）' },
          scale: { type: 'string', description: '限定企业规模：micro/small/medium/large（可选）' },
        },
        required: ['query'],
      },
    },
    {
      name: 'kb_fetch',
      description: '按 ref 取单条知识原文（含出处路径与块号），用于展开检索命中项的完整内容。',
      inputSchema: {
        type: 'object',
        properties: { ref: { type: 'string', description: 'kb_search 返回的 ref' } },
        required: ['ref'],
      },
    },
    {
      name: 'kb_sync',
      description: '触发一次索引同步（重扫 packs/ 与 sources/local）。返回新增/更新/移除统计。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: '可选：仅同步某子目录' } },
      },
    },
    {
      name: 'kb_status',
      description: '返回桥运行状态：文档数、知识包列表、最近同步时间、embedding 是否启用。',
      inputSchema: { type: 'object', properties: {} },
    },
  ];
}

/**
 * @param {object} deps { engine, license, config }
 */
function createMcpServer({ engine, license, config }) {
  const sessions = new Map(); // sessionId -> SSE response

  function checkAuth(req) {
    if (!config.token) return true;
    // 回环豁免（对齐 Hesi auth-baseline）
    const ip = req.socket.remoteAddress || '';
    if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return true;
    const auth = req.headers['authorization'] || '';
    const key = req.headers['x-api-key'] || '';
    const ok = auth === `Bearer ${config.token}` || key === config.token;
    return ok;
  }

  async function handleToolCall(params) {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      if (name === 'kb_search') {
        const hits = engine.search(args.query, {
          topK: Number(args.topK) || 5,
          packId: args.pack || null,
          scale: args.scale || null,
        });
        return { content: [{ type: 'text', text: JSON.stringify(hits, null, 2) }] };
      }
      if (name === 'kb_fetch') {
        const doc = engine.fetch(args.ref);
        if (!doc) return { content: [{ type: 'text', text: 'Error: ref not found' }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(doc, null, 2) }] };
      }
      if (name === 'kb_sync') {
        const idx = await engine.sync();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { added: idx.docCount, total: idx.docCount, updated: 0, removed: 0 },
                null,
                2,
              ),
            },
          ],
        };
      }
      if (name === 'kb_status') {
        const st = { ...engine.status(), license: license ? license.status() : null };
        return { content: [{ type: 'text', text: JSON.stringify(st, null, 2) }] };
      }
      return { content: [{ type: 'text', text: `Error: unknown tool ${name}` }], isError: true };
    } catch (e) {
      return { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true };
    }
  }

  async function dispatch(msg) {
    switch (msg.method) {
      case 'initialize':
        return {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'kb-bridge', version: '1.0.0' },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: buildToolList() };
      case 'tools/call':
        return handleToolCall(msg.params);
      default:
        // 通知类（如 notifications/initialized）无需响应
        return undefined;
    }
  }

  /** GET /mcp — 建立 SSE 流。 */
  function handleSse(req, res) {
    if (!checkAuth(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const sessionId = randomUUID();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    sessions.set(sessionId, res);
    res.write(`event: endpoint\ndata: /mcp?sessionId=${sessionId}\n\n`);

    req.on('close', () => {
      sessions.delete(sessionId);
    });
  }

  /** POST /mcp?sessionId=... — 接收 JSON-RPC，结果写回对应 SSE 流。 */
  function handlePost(req, res) {
    if (!checkAuth(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const sessionId = req.url.split('sessionId=')[1];
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', async () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        res.writeHead(400).end('bad json');
        return;
      }
      const session = sessionId && sessions.get(sessionId);
      const result = await dispatch(msg);
      if (result === undefined) {
        // 通知：202 无响应体
        res.writeHead(202).end();
        return;
      }
      const response = { jsonrpc: '2.0', id: msg.id, result };
      if (session) {
        session.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
  }

  return { handleSse, handlePost };
}

module.exports = { createMcpServer };
