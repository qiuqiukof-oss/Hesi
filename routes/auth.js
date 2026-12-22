/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Auth API (A1) — login / logout / me / user admin / SSO bootstrap
// Mounted at /api/auth
// ============================================================
const express = require('express');
const accounts = require('../lib/auth/accounts');
const session = require('../lib/auth/session');
const { ROLES } = require('../lib/auth/rbac');
const audit = require('../lib/audit');
const telemetry = require('../lib/telemetry');
const idp = require('../lib/auth/idp');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../lib/http-error');
const { AUTH_MODE } = require('../lib/config');
const { getExposure, isLoopbackRequest } = require('../lib/exposure');
const { createRateLimiter } = require('../rate-limiter');

// 认证端点专用限流：login/bootstrap 暴力破解/抢先注册防护。
// 独立于全局 apiLimiter，确保 /api/auth/* 也被覆盖。
const authLimiter = createRateLimiter({
  windowMs: 60000, max: 10, name: 'auth',
  message: 'Too many auth attempts, please slow down',
});

function createRouter() {
  const router = express.Router();
  accounts.ensureBootstrap();

  // POST /api/auth/login
  router.post('/login', authLimiter, (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'username and password required' });
    const user = accounts.authenticate(username, password);
    if (!user) {
      audit.log({ type: 'auth', action: 'login_failed', user: username });
      return res.status(401).json({ error: 'invalid credentials' });
    }
    const token = session.createSession(user);
    audit.login(user.username);
    telemetry.track('login', { user: user.id, feature: 'auth' });
    // 下发会话 cookie（httpOnly），浏览器同源 fetch 自动携带 → 前端免手动带 token。
    // P2-2：maxAge / 属性由 session 模块统一给出，滑动续期重下发时用的是同一份配置。
    res.cookie(session.SESSION_COOKIE, token, session.sessionCookieOptions());
    res.json({ token, user });
  });

  // POST /api/auth/logout
  router.post('/logout', session.requireAuth, (req, res) => {
    audit.logout(req.user.username);
    res.clearCookie('hesi_session', { path: '/' });
    res.json({ ok: true });
  });

  // GET /api/auth/me
  // 附带 exposure：控制台 WARN 在 tray.bat 双击启动时看不到，前端横幅是用户
  // 唯一能感知"服务已暴露且无访问控制"的通道（见 lib/exposure.js）。
  router.get('/me', session.requireAuth, (req, res) => {
    // version 供前端「账号信息/关于」展示（与部署版本对齐，单来源 package.json）
    res.json({ user: req.user, mode: AUTH_MODE, exposure: getExposure(), version: require('../package.json').version });
  });

  // POST /api/auth/password — 员工自助修改自己的密码（不再依赖管理员重设）。
  // 校验旧密码后更新；setPassword 会推进 pwdChangedAt → 改后所有旧会话（含当前）
  // 立即失效，前端提示重新登录。
  router.post('/password', session.requireAuth, async (req, res) => {
    try {
      const { oldPassword, password } = req.body || {};
      if (typeof oldPassword !== 'string' || !oldPassword || typeof password !== 'string' || !password) {
        return res.status(400).json({ error: '当前密码与新密码均不能为空' });
      }
      if (password.length < 8) return res.status(400).json({ error: '新密码至少 8 位' });
      const current = accounts.getUserById(req.user.id);
      if (!current) return res.status(404).json({ error: 'user not found' });
      if (!accounts.authenticate(current.username, oldPassword)) {
        return res.status(403).json({ error: '当前密码不正确' });
      }
      await accounts.setPassword(current.id, password);
      const audit = require('../lib/audit');
      audit.log({ type: 'auth', action: 'change_own_password', user: req.user.username });
      res.json({ ok: true, needsLogin: true });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  // GET /api/auth/status — 公开（无需鉴权）。供前端决定呈现登录页 / 首次设置 / 直接进入。
  router.get('/status', (req, res) => {
    const exp = getExposure();
    const token = session.extractToken(req);
    const p = token ? session.verifyToken(token) : null;
    const authed = !!p;
    const hasUsers = accounts.listUsers().length > 0;
    // 无账号时一律进首次设置流程 —— 回环也要能建号，否则本机管理员删光账号后
    // 「本机自动 admin」虽然还能进主控台，却永远没有可登录的账号可发给同事。
    const needsSetup = !hasUsers;
    const setupToken = needsSetup ? accounts.getSetupToken() : null;
    res.json({
      mode: AUTH_MODE,
      exposure: { level: exp.level, bind: exp.bind },
      hasUsers,
      authed,
      user: authed ? { id: p.sub, username: p.username, role: p.role } : null,
      needsLogin: !authed && exp.level !== 'loopback',
      needsSetup,
      setupTokenRequired: needsSetup && !!setupToken,
      // 判「请求来源是不是本机」，而不是「服务绑定到哪」：企业部署 HOST=0.0.0.0 时
      // exposure.level 恒为 public，用绑定地址判会把坐在本机的机主也当外人，令牌永远
      // 发不出去 —— 账号删光后系统就此锁死。来源 IP 回环才是「机主本人」的真实语义，
      // 且远程访客的 remoteAddress 是其真实 IP，拿不到令牌。
      setupToken: (needsSetup && isLoopbackRequest(req)) ? setupToken : undefined,
    });
  });

  // GET /api/auth/setup-token — 仅本机来源可读，用于"控制台输出没看到"时找回设置令牌。
  router.get('/setup-token', (req, res) => {
    if (!isLoopbackRequest(req)) return res.status(403).json({ error: '仅本机可查看设置令牌' });
    if (accounts.listUsers().length > 0) return res.status(409).json({ error: '已有账号，无需设置令牌' });
    res.json({ setupToken: accounts.getSetupToken() });
  });

  // POST /api/auth/bootstrap — create the first admin (needs one-time setup token unless env bootstrap)
  router.post('/bootstrap', authLimiter, (req, res) => {
    if (accounts.listUsers().length > 0) return res.status(409).json({ error: 'accounts already exist' });
    const { username, password, setupToken } = req.body || {};
    // 批次A-2（审查v4 #5）：先校验参数与密码强度（不消费令牌），createUser 成功后再消费——
    // 原实现「先消费后校验」，400/弱密码失败会让 _setupTokenConsumed 永久为 true（首启死锁）。
    if (!username || !password) return res.status(400).json({ error: 'username and password required' });
    try {
      accounts.assertPasswordStrength(password);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    if (!accounts.verifySetupToken(setupToken)) {
      // 令牌在三个地方可取：落盘文件（最可靠，控制台看不到也在）、服务端控制台、本机打开登录页自动填充。
      let file = '';
      try { file = accounts.setupTokenFile(); } catch { /* 取不到路径不影响报错 */ }
      return res.status(403).json({
        error: '设置令牌无效或缺失。',
        hint: file
          ? `请打开服务端文件 ${file} 复制令牌；或在服务端控制台查找「首次设置令牌：」；或直接在本机浏览器打开登录页（会自动填充）。`
          : '请在服务端控制台查找「首次设置令牌：」那一行，或在本机浏览器打开登录页自动填充。',
        tokenFile: file || undefined,
      });
    }
    accounts.createUser({ username, password, role: 'admin' })
      .then((user) => {
        try { accounts.consumeSetupToken(setupToken); } catch (e) { console.error('[auth] consume setup token failed:', e.message); }
        const token = session.createSession(user);
        audit.log({ type: 'auth', action: 'bootstrap', user: username });
        res.cookie(session.SESSION_COOKIE, token, session.sessionCookieOptions());
        res.json({ token, user });
      })
      .catch((e) => res.status(400).json({ error: e.message }));
  });

  // Admin: list users（读访问审计"谁看了成员列表"；仅企业模式记录）
  router.get('/users', session.requireAuth, session.requireRole('users:read'), (req, res) => {
    audit.read(req.user.username, 'accounts', 'list');
    res.json({ users: accounts.listUsers() });
  });

  // 创建成员：admin 与 leader（部门领导）均可；非 admin 不能创建 admin/leader（防自我提权）。
  router.post('/users', session.requireAuth, session.requireRole('users:create'), (req, res) => {
    const { username, password, role } = req.body || {};
    const callerRole = (req.user && req.user.role) || 'guest';
    // 非 admin 不能创建管理员或部门领导账号（提权为 admin/leader 仅老板本人可操作）
    const targetRole = ROLES.includes(role) ? role : 'user';
    if (callerRole !== 'admin' && (targetRole === 'admin' || targetRole === 'leader')) {
      return res.status(403).json({ error: '无权创建管理员或部门领导账号（仅老板可授权）' });
    }
    accounts.createUser({ username, password, role: targetRole })
      .then((u) => {
        audit.log({ type: 'config_change', action: 'create_user', user: req.user.username, meta: { target: username, role: u.role } });
        res.json({ user: u });
      })
      .catch((e) => res.status(400).json({ error: e.message }));
  });

  // Admin: set role
  router.post('/users/:id/role', session.requireAuth, session.requireRole('users:write'), (req, res) => {
    try {
      const role = ROLES.includes(req.body.role) ? req.body.role : 'viewer';
      const u = accounts.updateRole(req.params.id, role);
      if (!u) return res.status(404).json({ error: 'not found' });
      audit.log({ type: 'config_change', action: 'set_role', user: req.user.username, meta: { target: u.username, role: u.role } });
      res.json({ user: u });
    } catch (e) {
      // 补充修复：降级唯一活跃 admin 被 store 层拦截 → 400 可读文案
      res.status(400).json({ error: e.message });
    }
  });

  // Admin: offboard (离职回收) — disable account, keep data intact
  router.post('/users/:id/disable', session.requireAuth, session.requireRole('users:write'), (req, res) => {
    const target = accounts.getUserById(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    // 防锁死：不能停用最后一个在用管理员（否则没人能再进"用户管理"）
    if (target.role === 'admin' && target.active !== false && accounts.countActiveAdmins() <= 1) {
      return res.status(400).json({ error: '不能停用最后一个管理员账号' });
    }
    const u = accounts.setActive(req.params.id, false);
    if (!u) return res.status(404).json({ error: 'not found' });
    audit.log({ type: 'config_change', action: 'offboard_user', user: req.user.username, meta: { target: u.username } });
    res.json({ user: u });
  });

  // Admin: re-enable a previously disabled/offboarded account
  router.post('/users/:id/enable', session.requireAuth, session.requireRole('users:write'), (req, res) => {
    const u = accounts.setActive(req.params.id, true);
    if (!u) return res.status(404).json({ error: 'not found' });
    audit.log({ type: 'config_change', action: 'reenable_user', user: req.user.username, meta: { target: u.username } });
    res.json({ user: u });
  });

  // Admin: 单页入口可见性开关（2026-08-14）——控制该成员前端单页应用入口是否显示。
  // body: { hidePageEntries: boolean }；true=隐藏（成员登录后 sidebar 单页入口不显示）
  router.post('/users/:id/visibility', session.requireAuth, session.requireRole('users:write'), (req, res) => {
    try {
      const hidePageEntries = !!(req.body && req.body.hidePageEntries);
      const u = accounts.setPageEntries(req.params.id, hidePageEntries);
      if (!u) return res.status(404).json({ error: 'not found' });
      audit.log({ type: 'config_change', action: 'set_page_entries_visibility', user: req.user.username, meta: { target: u.username, hidePageEntries } });
      res.json({ user: u });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Admin: hard offboard — 彻底删除账号。
  // 回应"离职回收只能删 .session-secret 把全员踢下线"的缺口：停用留痕、删除硬回收。
  router.delete('/users/:id', session.requireAuth, session.requireRole('users:write'), async (req, res) => {
    try {
      const target = accounts.getUserById(req.params.id);
      if (!target) return res.status(404).json({ error: 'not found' });
      if (req.user.id === req.params.id) return res.status(400).json({ error: '不能删除当前登录的账号' });
      if (target.role === 'admin' && target.active !== false && accounts.countActiveAdmins() <= 1) {
        return res.status(400).json({ error: '不能删除最后一个管理员账号' });
      }
      const ok = await accounts.deleteUser(req.params.id);
      if (!ok) return res.status(404).json({ error: 'not found' });
      // 清理该账号的个人设置（防孤儿：账号重建后旧 uid 配置错位）
      try {
        const fs = require('fs');
        const path = require('path');
        const { DATA_DIR } = require('../lib/config');
        // 2026-08-14（path-safe 收口）：req.params.id 拼路径前经 safeSegment 净化，
        // 纵深防御——即使前置 deleteUser 校验未来变化，这里也不会发生路径穿越。
        const { safeSegment } = require('../lib/path-safe');
        const sf = path.join(DATA_DIR, 'settings', `${safeSegment(req.params.id, 'user id')}.json`);
        if (fs.existsSync(sf)) fs.rmSync(sf, { force: true });
        if (fs.existsSync(`${sf}.bak`)) fs.rmSync(`${sf}.bak`, { force: true });
      } catch (cleanupErr) { /* 清理失败不阻断删除 */ }
      audit.log({ type: 'config_change', action: 'delete_user', user: req.user.username, meta: { target: target.username } });
      res.json({ ok: true });
    } catch (e) {
      respondInternalError(req, res, e);
    }
  });

  // Admin: 重设他人密码。写入 pwdChangedAt → 目标用户手里的旧会话立即失效。
  router.post('/users/:id/password', session.requireAuth, session.requireRole('users:write'), async (req, res) => {
    try {
      const u = await accounts.setPassword(req.params.id, req.body && req.body.password);
      audit.log({ type: 'config_change', action: 'reset_password', user: req.user.username, meta: { target: u.username } });
      res.json({ user: u });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // 自助改密：任何已登录用户改自己的密码，必须校验旧密码。
  // 改完当前会话也会失效（iat < pwdChangedAt），前端需重新登录。
  router.post('/me/password', authLimiter, session.requireAuth, async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body || {};
      if (req.user.id === 'local') return res.status(400).json({ error: '本机免登录身份没有密码可改' });
      const me = accounts.getUserById(req.user.id);
      if (!me) return res.status(404).json({ error: 'not found' });
      if (!accounts.authenticate(me.username, currentPassword || '')) {
        audit.log({ type: 'auth', action: 'change_password_failed', user: me.username });
        return res.status(401).json({ error: '当前密码不正确' });
      }
      await accounts.setPassword(req.user.id, newPassword);
      audit.log({ type: 'auth', action: 'change_password', user: me.username });
      res.clearCookie('hesi_session', { path: '/' });
      res.json({ ok: true, needsLogin: true });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // SSO: list providers / begin / callback
  router.get('/sso/providers', (req, res) => res.json({ providers: idp.listProviders() }));
  router.get('/sso/:provider/begin', (req, res) => {
    try { res.json(idp.beginAuth(req.params.provider, req.query.redirect_uri || '')); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  router.post('/sso/:provider/callback', async (req, res) => {
    try { res.json(await idp.handleCallback(req.params.provider, req.body.code)); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });

  return router;
}

module.exports = { createRouter };
