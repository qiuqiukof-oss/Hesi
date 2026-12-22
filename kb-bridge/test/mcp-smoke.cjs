'use strict';
// KB-Bridge MCP(SSE) 冒烟测试（密封版）。
// 关键修复（2026-08-09 P0-2）：本测试**自启一个临时端口的 kb-server**，
// 跑完即销毁，不再依赖外部托管的、可能陈旧的 8911 服务（那会导致 kb_sync
// 命中旧进程、返回空 result 而误报失败）。这样无论环境里有无常驻服务都稳定。
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SMOKE_TIMEOUT = 20000; // 子服务就绪/冒烟整体上限

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function post(base, sessionUrl, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      `${base}${sessionUrl}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); },
    );
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('POST timeout')));
    req.write(data);
    req.end();
  });
}

// 持久 SSE 收消息；onMessage 收到每条完整 SSE 消息（已 JSON.parse 的 data 字段）；onEndpoint 收到握手地址
function openSse(base, onMessage, onEndpoint) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${base}/mcp`, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`SSE status ${res.statusCode}`));
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString();
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evLine = raw.split('\n').find((l) => l.startsWith('event:'));
          const dataLine = raw.split('\n').find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          const data = dataLine.slice('data:'.length).trim();
          if (evLine && evLine.includes('endpoint')) {
            if (onEndpoint) onEndpoint(data);
            continue;
          }
          try { onMessage(JSON.parse(data)); } catch {}
        }
      });
      res.on('error', reject);
      resolve(req);
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy());
  });
}

const inbox = [];
let sessionUrl = null;
const pending = {};

function handle(msg) {
  inbox.push(msg);
  if (msg.id !== undefined && pending[msg.id]) { pending[msg.id](msg); delete pending[msg.id]; }
}

function waitFor(id, ms = 5000) {
  return new Promise((resolve, reject) => {
    const hit = inbox.find((m) => m.id === id);
    if (hit) return resolve(hit);
    pending[id] = resolve;
    setTimeout(() => reject(new Error(`timeout waiting id=${id}`)), ms);
  });
}

function waitForServer(base, ms = 15000) {
  const deadline = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(`${base}/mcp`, (res) => { res.resume(); resolve(); });
      req.on('error', () => {
        if (Date.now() > deadline) return reject(new Error('kb-server 未在时限内就绪'));
        setTimeout(tick, 200);
      });
    };
    tick();
  });
}

(async () => {
  const PORT = await freePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  console.log(`[mcp-smoke] 启动临时 kb-server on ${BASE}`);

  const child = spawn(process.execPath, ['bin/kb-server.js'], {
    cwd: ROOT,
    env: { ...process.env, KB_BRIDGE_PORT: String(PORT), KB_BRIDGE_HOST: '127.0.0.1', KB_BRIDGE_SYNC_MS: '60000' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let killed = false;
  const stop = () => {
    if (killed) return;
    killed = true;
    try { child.kill('SIGKILL'); } catch {}
  };
  process.on('exit', stop);

  const fail = (e) => { console.error('MCP SSE 冒烟失败:', e.message); stop(); process.exit(1); };

  try {
    await waitForServer(BASE, 15000);
    const sseReq = await openSse(BASE, handle, (ep) => { sessionUrl = ep; });

    const ep = await new Promise((resolve, reject) => {
      const t = setInterval(() => {
        if (sessionUrl) { clearInterval(t); resolve(sessionUrl); }
      }, 50);
      setTimeout(() => { clearInterval(t); reject(new Error('no endpoint event')); }, 4000);
    });
    console.log('✓ SSE endpoint 握手 OK:', ep);

    await post(BASE, ep, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
    const init = await waitFor(1);
    if (!init.result || !init.result.protocolVersion) throw new Error('initialize 无 result');
    console.log('✓ initialize OK, protocolVersion =', init.result.protocolVersion);

    await post(BASE, ep, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tl = await waitFor(2);
    const tools = (tl.result && tl.result.tools) || [];
    console.log('✓ tools/list:', tools.map((t) => t.name).join(', '));
    if (!tools.some((t) => t.name === 'kb_search')) throw new Error('kb_search 缺失');

    await post(BASE, ep, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'kb_search', arguments: { query: '小规模纳税人报税', topK: 2 } } });
    const call = await waitFor(3);
    if (!call.result || call.result.isError) throw new Error('tools/call 失败: ' + JSON.stringify(call));
    const txt = call.result.content && call.result.content[0] && call.result.content[0].text;
    console.log('✓ tools/call kb_search OK，返回片段：');
    console.log('   ' + String(txt).replace(/\n/g, ' ').slice(0, 180));

    await post(BASE, ep, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'kb_sync', arguments: {} } });
    const sync = await waitFor(4);
    if (!sync.result || sync.result.isError) throw new Error('kb_sync 失败: ' + JSON.stringify(sync));
    const syncTxt = (sync.result.content && sync.result.content[0] && sync.result.content[0].text) || '';
    if (!syncTxt.includes('total')) throw new Error('kb_sync 返回空（修复未生效）: ' + JSON.stringify(sync));
    console.log('✓ tools/call kb_sync OK，返回：' + syncTxt.replace(/\n/g, ' ').slice(0, 120));

    sseReq.destroy();
    console.log('\n=== MCP SSE 冒烟全部通过（密封）===');
    stop();
    process.exit(0);
  } catch (e) {
    fail(e);
  }
})();
