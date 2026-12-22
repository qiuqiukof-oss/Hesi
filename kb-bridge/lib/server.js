/**
 * KB-Bridge HTTP 服务（零依赖）。
 *
 * 路由：
 *   GET  /                  → 白标 Web UI（webui/index.html）
 *   GET  /brand.json        → 品牌配置（换肤）
 *   GET  /src/*  /assets/*  → 静态资源（原生 ESM，无需构建）
 *   POST /api/search        → BM25 检索，返回 hits[]
 *   POST /api/qna           → 服务端生成（默认关；启用时由 BM25+模板合成，非真 LLM）
 *   GET  /api/status        → 运行状态
 *   GET  /mcp               → MCP SSE 流
 *   POST /mcp?sessionId=    → MCP JSON-RPC
 *
 * 鉴权：设 token 后，非回环请求须带 Authorization: Bearer <token> 或 x-api-key。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createMcpServer } = require('./mcp-server');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 5 * 1024 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(s);
}

function createServer({ engine, license, config }) {
  const mcp = createMcpServer({ engine, license, config });
  const webuiDir = config.webuiDir;

  function checkAuth(req) {
    if (!config.token) return true;
    const ip = req.socket.remoteAddress || '';
    if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return true;
    const auth = req.headers['authorization'] || '';
    const key = req.headers['x-api-key'] || '';
    return auth === `Bearer ${config.token}` || key === config.token;
  }

  async function serveStatic(req, res, urlPath) {
    const rel = urlPath === '/' ? '/index.html' : urlPath;
    if (rel === '/brand.json') {
      const bp = path.join(webuiDir, 'brand.json');
      if (fs.existsSync(bp)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(fs.readFileSync(bp, 'utf8'));
        return;
      }
    }
    const filePath = path.normalize(path.join(webuiDir, rel));
    // 目录边界校验：必须正好是 webuiDir 本身或它的子路径（避免 /../ 逃逸）
    if (filePath !== webuiDir && !filePath.startsWith(webuiDir + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = u.pathname;

    if (!checkAuth(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    try {
      // MCP SSE / POST
      if (p === '/mcp') {
        if (req.method === 'GET') return mcp.handleSse(req, res);
        if (req.method === 'POST') return mcp.handlePost(req, res);
        res.writeHead(405).end();
        return;
      }

      // API
      if (p === '/api/search' && req.method === 'POST') {
        const body = await readBody(req);
        const hits = engine.search(body.query, {
          topK: Number(body.topK) || 5,
          packId: body.pack || null,
          scale: body.scale || null,
        });
        return sendJson(res, 200, { query: body.query, hits });
      }
      if (p === '/api/qna' && req.method === 'POST') {
        if (!config.qna) return sendJson(res, 403, { error: 'qna disabled (set KB_BRIDGE_QNA=1 to enable)' });
        const body = await readBody(req);
        const hits = engine.search(body.query, { topK: 3 });
        const ctx = hits.map((h) => `【${h.title}】\n${h.text}`).join('\n\n');
        const answer = `根据知识库（${hits.length} 条相关）：\n\n${ctx}\n\n免责声明：本回答由 AI 基于知识库合成，仅供参考，具体以官方文件/人工确认为准。`;
        return sendJson(res, 200, { query: body.query, answer, sources: hits.map((h) => ({ ref: h.ref, title: h.title, source: h.source })) });
      }
      if (p === '/api/status' && req.method === 'GET') {
        return sendJson(res, 200, { ...engine.status(), license: license ? license.status() : null });
      }

      // 静态 / SPA
      return serveStatic(req, res, p);
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
  });

  return server;
}

module.exports = { createServer };
