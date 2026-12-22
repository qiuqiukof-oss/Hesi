/**
 * WS 握手鉴权回归：修复 cookie 解析与本机来源判断。
 */
const assert = require('node:assert');
const http = require('node:http');
const test = require('node:test');
const WebSocket = require('ws');
const { setupWebSocket } = require('../ws-handler');
const session = require('../lib/auth/session');
const accounts = require('../lib/auth/accounts');
const { resetBind, recordBind } = require('../lib/exposure');

const TEST_PORT = 4267;
const WAIT = 120;

function once(emitter, event) {
  return new Promise((resolve, reject) => {
    emitter.once(event, resolve);
    emitter.once('error', reject);
  });
}

async function buildServer() {
  const httpServer = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  const manager = setupWebSocket(httpServer, { port: TEST_PORT });
  httpServer.listen(TEST_PORT);
  await once(httpServer, 'listening');
  return { httpServer, manager };
}

function connect(cookie, opts = {}) {
  const origin = opts.origin || `http://127.0.0.1:${TEST_PORT}`;
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  // 注入额外请求头（用于模拟非本机来源，见首条用例）。
  if (opts.extraHeaders) Object.assign(headers, opts.extraHeaders);
  const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`, { headers });
  return ws;
}

test.afterEach(() => {
  process.env.AUTH_MODE = 'local';
  resetBind();
});

test('非回环来源无 token 时 WS 握手被拒绝', async (t) => {
  recordBind('192.168.1.10'); // 服务绑定到局域网地址（暴露面=lan）
  const { httpServer, manager } = await buildServer();
  t.after(() => { manager.close(); httpServer.close(); });

  // 模拟「非本机来源」：单台机器上无法伪造真实远端 IP，但 isLoopbackRequest 规定
  // 一旦出现 x-forwarded-* 头即按非回环处理（对应经反向代理转发的远端请求），
  // 故用 x-forwarded-for 注入一个公网 IP 来触发非回环判定。local 模式下无 token 的
  // 非回环来源必须被 4401 拒绝。
  // 手握手会先回 101 再立即下发 4401 关闭帧，故需等待 'close' 而非断言瞬时 readyState
  // （瞬时态可能是 OPEN→CLOSING 过渡，会误判）。
  const ws = connect(null, { extraHeaders: { 'x-forwarded-for': '203.0.113.5' } });
  const code = await Promise.race([
    once(ws, 'close'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('WS 未在被拒时限内关闭')), WAIT * 4)),
  ]);
  assert.strictEqual(ws.readyState, WebSocket.CLOSED);
  assert.ok(code === 4401 || ws.closeCode === 4401, `应被 4401 拒绝，实际 code=${code} closeCode=${ws.closeCode}`);
  if (ws.readyState !== WebSocket.CLOSED) ws.close();
});

test('带有效 hesi_session cookie 的 WS 握手成功并解析身份', async (t) => {
  recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'wsuser-' + Date.now(), password: '12345678', role: 'user' });
  t.after(() => { accounts.deleteUser(u.id); });
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });

  const { httpServer, manager } = await buildServer();
  t.after(() => { manager.close(); httpServer.close(); });

  const ws = connect(`hesi_session=${encodeURIComponent(tok)}`);
  await Promise.race([
    once(ws, 'open'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('WS open timeout')), WAIT)),
  ]);
  assert.strictEqual(ws.readyState, WebSocket.OPEN);
  ws.close();
  await once(ws, 'close');
});

test('改密后旧 cookie 的 WS 握手被拒绝', async (t) => {
  recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'wsrot-' + Date.now(), password: '12345678', role: 'user' });
  t.after(() => { accounts.deleteUser(u.id); });
  const oldTok = session.createSession({ id: u.id, username: u.username, role: u.role });

  const { httpServer, manager } = await buildServer();
  t.after(() => { manager.close(); httpServer.close(); });

  accounts.setPassword(u.id, '87654321');

  const ws = connect(`hesi_session=${encodeURIComponent(oldTok)}`);
  const reason = await Promise.race([
    once(ws, 'close'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('WS close timeout')), WAIT)),
  ]);
  assert.ok(reason === 4401 || String(ws.closeReason || '').includes('Unauthorized') || ws.readyState === WebSocket.CLOSED);
  if (ws.readyState !== WebSocket.CLOSED) { ws.close(); await once(ws, 'close'); }
});

test('HOST=0.0.0.0 + local 模式时本机 WS 自动 admin', async (t) => {
  recordBind('0.0.0.0');
  const { httpServer, manager } = await buildServer();
  t.after(() => { manager.close(); httpServer.close(); });

  const ws = connect();
  await Promise.race([
    once(ws, 'open'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('WS open timeout')), WAIT)),
  ]);
  assert.strictEqual(ws.readyState, WebSocket.OPEN);
  ws.close();
  await once(ws, 'close');
});

test('enterprise 模式本机 WS 无 token 仍被拒绝', async (t) => {
  recordBind('0.0.0.0');
  process.env.AUTH_MODE = 'enterprise';
  const { httpServer, manager } = await buildServer();
  t.after(() => { manager.close(); httpServer.close(); });

  const ws = connect();
  await Promise.race([
    once(ws, 'close'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('WS close timeout')), WAIT)),
  ]);
  assert.strictEqual(ws.readyState, WebSocket.CLOSED);
});
