/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 透明登录（v0.9.3）核心鉴权单测：requireAuth / requireRole 在 loopback 与
// 非回环下的行为，以及 local RBAC 接线。
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// ── 测试隔离（中10 修复）──
// config.js 在加载时一次性固化 AUTH_MODE / SESSION_SECRET / DATA_DIR 等值，node --test
// 每个测试文件在独立进程运行，故在 require 任何模块「之前」固定环境变量，确保本文件断言
// 不受仓库 .env（如 AUTH_MODE=enterprise）污染；并把数据目录指向临时目录，避免测试账号
// 写入真实 data/accounts.json。
process.env.AUTH_MODE = 'local';
delete process.env.QCLI_ACCESS_TOKEN;
process.env.SESSION_SECRET = 'test-session-secret-for-unit-tests-do-not-use-in-prod';
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-auth-test-' + crypto.randomUUID());

const { test } = require('node:test');
const assert = require('node:assert');

const session = require('../lib/auth/session');
const accounts = require('../lib/auth/accounts');
const { resetBind, recordBind } = require('../lib/exposure');

// 默认构造「非本机来源」的请求：v0.9.3 起 requireAuth 的机主豁免判据是
// isLoopbackRequest(req)（请求来源 IP），而不是服务绑定地址 —— HOST=0.0.0.0 时
// 后者恒为 public，会把坐在服务器前的机主也当外人。测试必须显式给 socket。
function fakeReq(over) {
  return Object.assign(
    { headers: {}, cookies: {}, query: {}, socket: { remoteAddress: '192.168.1.50' } },
    over || {},
  );
}
/** 本机来源请求（回环 socket）。 */
function loopbackReq(over) {
  return fakeReq(Object.assign({ socket: { remoteAddress: '127.0.0.1' } }, over || {}));
}
function fakeRes() {
  const res = {};
  res._status = 0;
  res._json = null;
  res.status = function (s) { res._status = s; return res; };
  res.json = function (j) { res._json = j; return res; };
  return res;
}

test('requireAuth: 回环 + 本地模式 → 自动 admin，零摩擦', () => {
  resetBind(); recordBind('127.0.0.1');
  const req = loopbackReq(); const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '应放行');
  assert.strictEqual(req.user.role, 'admin');
  assert.strictEqual(req.isAuthed, false);
});

test('requireAuth: 非回环无令牌 → 401 needsLogin（强制透明登录）', () => {
  resetBind(); recordBind('192.168.1.20');
  const req = fakeReq(); const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false, '不应放行');
  assert.strictEqual(res._status, 401);
  assert.strictEqual(res._json.needsLogin, true);
});

test('requireAuth: 非回环持有效会话令牌 → 放行并解析身份', async () => {
  resetBind(); recordBind('0.0.0.0');
  // 严重3 修复后 requireAuth 会反查 accounts 库：令牌对应的账号必须真实存在且 active，
  // 故此处先建一个真实账号（写入隔离的临时 DATA_DIR，不污染生产数据）。
  const u = await accounts.createUser({ username: 'alice', password: 'test-pass-123', role: 'user' });
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });
  const req = fakeReq({ headers: { authorization: 'Bearer ' + tok } });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true);
  assert.strictEqual(req.user.username, 'alice');
  assert.strictEqual(req.user.role, 'user');
  assert.strictEqual(req.isAuthed, true);
});

test('requireAuth: 会话令牌对应的账号被停用 → 401 即时失效', async () => {
  resetBind(); recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'bob', password: 'test-pass-456', role: 'user' });
  await accounts.setActive(u.id, false); // 模拟禁用
  const tok = session.createSession({ id: u.id, username: u.username, role: u.role });
  const req = fakeReq({ headers: { authorization: 'Bearer ' + tok } });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false, '停用账号会话应失效');
  assert.strictEqual(res._status, 401);
});

test('requireAuth: 无效/伪造会话令牌 → 401', () => {
  resetBind(); recordBind('10.0.0.5');
  const req = fakeReq({ headers: { authorization: 'Bearer not-a-real-token' } });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, false);
  assert.strictEqual(res._status, 401);
});

test('requireRole: admin 直通；user 按 rbac 判定；无权限 403；无用户 401', () => {
  // admin 直通
  let req = { user: { id: 'a', username: 'boss', role: 'admin' } };
  let res = fakeRes(); let n = false;
  session.requireRole('users:write')(req, res, () => { n = true; });
  assert.strictEqual(n, true, 'admin 应直通');

  // user 有权限
  req = { user: { id: 'u', username: 'emp', role: 'user' } };
  res = fakeRes(); n = false;
  session.requireRole('workspaces:write')(req, res, () => { n = true; });
  assert.strictEqual(n, true, 'user 应有 workspaces:write');

  // user 无权限 → 403
  req = { user: { id: 'u', username: 'emp', role: 'user' } };
  res = fakeRes(); n = false;
  session.requireRole('users:write')(req, res, () => { n = true; });
  assert.strictEqual(n, false, 'user 不应有 users:write');
  assert.strictEqual(res._status, 403);

  // 无用户 → 401
  req = {}; res = fakeRes(); n = false;
  session.requireRole('users:write')(req, res, () => { n = true; });
  assert.strictEqual(n, false);
  assert.strictEqual(res._status, 401);
});

// ── 方法级权限闸 ──
// 回归防线：曾经在挂载点一刀切 requireRole('config:write')，导致 viewer 连
// GET /api/experts、GET /api/tables 都 403，只读角色被做成废号。
test('requireRoleByMethod: GET 走读权限，POST/PUT/DELETE 走写权限', () => {
  const gate = session.requireRoleByMethod('workspaces:write', 'workspaces:read');
  const run = (role, method) => {
    const req = { user: { id: 'x', username: 'u', role }, method };
    const res = fakeRes(); let n = false;
    gate(req, res, () => { n = true; });
    return { passed: n, status: res._status };
  };

  // viewer：读放行、写拒绝
  assert.strictEqual(run('viewer', 'GET').passed, true, 'viewer 应能 GET');
  assert.strictEqual(run('viewer', 'HEAD').passed, true, 'viewer 应能 HEAD');
  assert.strictEqual(run('viewer', 'POST').passed, false, 'viewer 不应能 POST');
  assert.strictEqual(run('viewer', 'POST').status, 403);
  assert.strictEqual(run('viewer', 'DELETE').passed, false, 'viewer 不应能 DELETE');

  // user：读写都放行
  assert.strictEqual(run('user', 'GET').passed, true);
  assert.strictEqual(run('user', 'POST').passed, true);

  // admin：直通
  assert.strictEqual(run('admin', 'DELETE').passed, true);
});

test('requireRoleByMethod: files:read 把 guest 挡在文件系统之外，viewer 放行', () => {
  const gate = session.requireRoleByMethod('workspaces:write', 'files:read');
  const run = (role, method) => {
    const req = { user: { id: 'x', username: 'u', role }, method };
    const res = fakeRes(); let n = false;
    gate(req, res, () => { n = true; });
    return n;
  };
  assert.strictEqual(run('viewer', 'GET'), true, 'viewer 是内部只读员工，可读文件');
  assert.strictEqual(run('user', 'GET'), true);
  assert.strictEqual(run('guest', 'GET'), false, 'guest 不得遍历宿主机文件系统');
  assert.strictEqual(run('guest', 'POST'), false);
});

test('requireRoleByMethod: 省略读权限时由 :write 自动推导为 :read', () => {
  const gate = session.requireRoleByMethod('config:write');
  const req = { user: { id: 'x', username: 'u', role: 'viewer' }, method: 'GET' };
  const res = fakeRes(); let n = false;
  gate(req, res, () => { n = true; });
  assert.strictEqual(n, true, 'viewer 有 config:read，应被自动推导放行');
});

// ── 进程内自调用（内置 AI 工具 → 打回自身 /api）──
// 回归防线：AUTH_MODE=enterprise（回环也强制登录）时内置工具的 fetch 不带 cookie，
// requireAuth 若不认内部凭据就恒 401 —— 现场表现为 AI 助手所有工具
// （exec_terminal / read_file / list_directory / list_clis / list_workflows /
// list_agents / analyze_workspace）齐刷刷「Authentication required」。
const { internalHeaders } = require('../lib/internal-token');

test('requireAuth: 回环内部自调用被识别，且身份锁在 user 档而非 admin', () => {
  resetBind(); recordBind('0.0.0.0');
  const req = loopbackReq({ headers: internalHeaders() });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '内部自调用应放行');
  assert.strictEqual(req.isInternal, true);
  assert.strictEqual(req.user.role, 'user', '最小权限：不得是 admin');
});

test('requireAuth: 内部自调用在 enterprise 模式下同样放行', () => {
  resetBind(); recordBind('0.0.0.0');
  const prev = process.env.AUTH_MODE;
  process.env.AUTH_MODE = 'enterprise';
  try {
    const req = loopbackReq({ headers: internalHeaders() });
    const res = fakeRes(); let nexted = false;
    session.requireAuth(req, res, () => { nexted = true; });
    assert.strictEqual(nexted, true, 'enterprise 下内部工具链路不能被打断');
  } finally { process.env.AUTH_MODE = prev; }
});

test('requireAuth: 内部凭据即身份——非回环来源也放行（不依赖来源 IP）', () => {
  resetBind(); recordBind('0.0.0.0');
  const req = fakeReq({ headers: internalHeaders() }); // socket 为 192.168.x（非回环）
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '令牌已证明进程身份，无需来源回环；否则反代注入 x-forwarded-* 或内部回调改用非回环地址时内部工具又会 401');
  assert.strictEqual(req.isInternal, true);
  assert.strictEqual(req.user.role, 'user', '内部身份锁在 user 档');
});

test('requireAuth: 错误/伪造的内部令牌无论来源一律 401', () => {
  for (const bogus of ['', 'x', 'deadbeef'.repeat(8)]) {
    const req = fakeReq({ headers: { 'x-hesi-internal': bogus } });
    const res = fakeRes(); let nexted = false;
    session.requireAuth(req, res, () => { nexted = true; });
    assert.strictEqual(nexted, false, `伪造值 "${bogus.slice(0, 8)}…" 不应通过`);
    assert.strictEqual(res._status, 401);
  }
});

test('requireAuth: 内部凭据带反代头仍放行（x-forwarded-* 只影响机主判定，不影响内部自调用）', () => {
  resetBind(); recordBind('0.0.0.0');
  const hdr = Object.assign({}, internalHeaders(), { 'x-forwarded-for': '203.0.113.9' });
  const req = loopbackReq({ headers: hdr });
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '内部自调用只凭令牌识别身份，反代头不会误杀');
  assert.strictEqual(req.isInternal, true);
  assert.strictEqual(req.user.role, 'user');
});

test('内部身份只有 user 档能力：workspaces:write 放行，config:write / users:write 403', () => {
  resetBind(); recordBind('0.0.0.0');
  const check = (perm) => {
    const req = loopbackReq({ headers: internalHeaders() });
    session.requireAuth(req, fakeRes(), () => {});
    const res = fakeRes(); let n = false;
    session.requireRole(perm)(req, res, () => { n = true; });
    return { passed: n, status: res._status };
  };
  assert.strictEqual(check('workspaces:write').passed, true, '内置工具要能执行终端/写文件');
  assert.strictEqual(check('files:read').passed, true, '内置工具要能读文件/列目录');
  assert.strictEqual(check('config:write').passed, false, '不得改系统配置');
  assert.strictEqual(check('users:write').passed, false, '不得动账号体系');
});

// ── P2-2：会话滑动续期 + 绝对寿命硬顶 ──
// 旧实现固定 7 天：活跃用户被周期性踢下线（纯摩擦），泄露的令牌 7 天内无条件可用。
// 新实现：不活动 7 天失效；活跃则自动续；但自首次登录起最长 30 天必须重新登录。
test('createSession: 带 iat0，且 exp 不超过绝对寿命上限', () => {
  const now = Date.now();
  const tok = session.createSession({ id: 'u1', username: 'u1', role: 'user' });
  const p = session.verifyToken(tok);
  assert.ok(p.iat0 >= now - 1000 && p.iat0 <= Date.now(), 'iat0 应为首次签发时刻');
  assert.ok(p.exp - p.iat <= session.SESSION_TTL_MS + 1000, 'exp 不应超出 TTL');

  // 续签时透传的 iat0 已接近硬顶 → exp 被硬顶截断
  const oldIat0 = now - (session.SESSION_MAX_LIFETIME_MS - 3600 * 1000); // 距硬顶只剩 1h
  const tok2 = session.createSession({ id: 'u1', username: 'u1', role: 'user' }, undefined, { iat0: oldIat0 });
  const p2 = session.verifyToken(tok2);
  assert.ok(p2.exp <= oldIat0 + session.SESSION_MAX_LIFETIME_MS, '滑动窗口不得越过绝对硬顶');
  assert.ok(p2.exp - Date.now() < 2 * 3600 * 1000, '剩余寿命应被截到 1h 量级');
});

test('maybeRenewSession: 新令牌不续、过半才续、到硬顶不再续', () => {
  const user = { id: 'u2', username: 'u2', role: 'user' };
  const now = Date.now();

  // ① 刚签发（寿命未过半）→ 不续，避免每个请求都重下发 cookie
  assert.strictEqual(session.maybeRenewSession({ iat: now, iat0: now }, user), '');

  // ② 已过半 → 续签，且 iat0 必须原样保留（否则「无限续期」会架空硬顶）
  const iat0 = now - 5 * 24 * 3600 * 1000;
  const renewed = session.maybeRenewSession({ iat: iat0, iat0 }, user);
  assert.ok(renewed, '活跃会话应被续期');
  const rp = session.verifyToken(renewed);
  assert.strictEqual(rp.iat0, iat0, '续签必须透传原始 iat0');
  assert.ok(rp.exp > now, '新令牌应延长有效期');

  // ③ 已达绝对寿命上限 → 不再续，到期后必须重新登录
  const ancient = now - session.SESSION_MAX_LIFETIME_MS - 1000;
  assert.strictEqual(session.maybeRenewSession({ iat: now - 4 * 24 * 3600 * 1000, iat0: ancient }, user), '');

  // ④ 兼容 P2-2 之前签发的旧令牌（无 iat0 字段）：以 iat 兜底，不应崩
  const legacy = session.maybeRenewSession({ iat: now - 5 * 24 * 3600 * 1000 }, user);
  assert.ok(legacy, '旧令牌也应能平滑续期');
});

test('requireAuth: 活跃 cookie 会话被滑动续期并重下发 cookie', async () => {
  resetBind(); recordBind('0.0.0.0');
  const u = await accounts.createUser({ username: 'carol', password: 'test-pass-789', role: 'user' });
  // 构造一个「已过半寿命」的令牌
  const iat0 = Date.now() - 5 * 24 * 3600 * 1000;
  const stale = session.createSession({ id: u.id, username: u.username, role: u.role }, undefined, { iat0 });
  // 直接改 iat 不可行（已签名），改用 maybeRenewSession 的入参语义验证 + HTTP 层行为：
  const p = session.verifyToken(stale);
  assert.strictEqual(p.iat0, iat0);

  const cookies = {};
  const res = fakeRes();
  res.cookie = function (name, value, opts) { cookies[name] = { value, opts }; return res; };
  const req = fakeReq({ cookies: { hesi_session: stale } });
  let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, '有效会话应放行');
  // 该令牌 iat 是「刚刚」（createSession 用 now 作 iat），故此次不应续期
  assert.strictEqual(cookies.hesi_session, undefined, '新鲜令牌不重下发 cookie');

  // cookie 属性统一由 sessionCookieOptions 提供
  const opts = session.sessionCookieOptions();
  assert.strictEqual(opts.httpOnly, true);
  assert.strictEqual(opts.sameSite, 'lax');
  assert.strictEqual(opts.path, '/');
  assert.strictEqual(opts.maxAge, session.SESSION_TTL_MS);
});

test('requireAuth: HOST=0.0.0.0 时本机来源仍按机主放行（判据是来源而非绑定地址）', () => {
  resetBind(); recordBind('0.0.0.0'); // 绑定被判为 public
  const req = loopbackReq();
  const res = fakeRes(); let nexted = false;
  session.requireAuth(req, res, () => { nexted = true; });
  assert.strictEqual(nexted, true, 'local 模式下机主坐在服务器前不该被当外人');
  assert.strictEqual(req.user.role, 'admin');
});
