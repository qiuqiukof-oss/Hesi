/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Account Store (A1)
//
// JSON-file backed user directory for enterprise (multi-user) mode.
// Passwords are hashed with scrypt + per-user salt. A simple promise-chain
// mutex serializes writes so concurrent requests can't corrupt the file.
// Falls back gracefully when the file is missing or unreadable.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ACCOUNTS_FILE, BOOTSTRAP_ADMIN_USER, BOOTSTRAP_ADMIN_PASS } = require('../config');

let _cache = null;
let _mutex = Promise.resolve();
let _setupToken = null;
let _setupTokenConsumed = false;
// 「本进程是否见过账号」——用于区分"首启还没建号"与"建过又被删光"，见 resetSetupIfNoUsers。
let _hadUsers = false;

function read() {
  if (_cache) return _cache;
  try {
    if (fs.existsSync(ACCOUNTS_FILE)) {
      _cache = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf-8'));
    } else {
      _cache = { users: [], workspaces: [] };
    }
  } catch {
    _cache = { users: [], workspaces: [] };
  }
  if (!Array.isArray(_cache.users)) _cache.users = [];
  if (!Array.isArray(_cache.workspaces)) _cache.workspaces = [];
  return _cache;
}

function persist() {
  _mutex = _mutex.then(() => new Promise((resolve) => {
    try {
      const dir = path.dirname(ACCOUNTS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const write = (attempt) => {
        fs.writeFile(ACCOUNTS_FILE, JSON.stringify(_cache, null, 2), 'utf-8', (err) => {
          if (err && attempt < 1) { // 批次A-6（审查v4）：写失败重试 1 次，避免静默吞掉
            console.warn(`[auth] persist failed (attempt ${attempt + 1}), retrying:`, err.message);
            return write(attempt + 1);
          }
          if (err) console.error('[auth] persist failed after retry:', err.message);
          resolve();
        });
      };
      write(0);
    } catch (e) {
      console.error('[auth] persist failed:', e.message);
      resolve();
    }
  }));
  return _mutex;
}

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(hash, 'hex'));
  } catch {
    return false;
  }
}

function sanitize(u) {
  return {
    id: u.id, username: u.username, role: u.role,
    createdAt: u.createdAt, active: u.active,
    pwdChangedAt: u.pwdChangedAt || 0,
    hidePageEntries: !!u.hidePageEntries,
  };
}

// Create the first admin from env (headless bootstrap) if no users exist.
function ensureBootstrap() {
  const db = read();
  if (db.users.length === 0) {
    if (BOOTSTRAP_ADMIN_USER && BOOTSTRAP_ADMIN_PASS) {
      const { salt, hash } = hashPassword(BOOTSTRAP_ADMIN_PASS);
      db.users.push({
        id: crypto.randomUUID(),
        username: BOOTSTRAP_ADMIN_USER,
        salt, hash, role: 'admin',
        createdAt: new Date().toISOString(), active: true,
      });
      persist();
      _setupTokenConsumed = true;
      clearSetupTokenFile();
      console.log(`[auth] Bootstrapped admin account '${BOOTSTRAP_ADMIN_USER}'`);
    } else {
      // 无环境变量首启：生成一次性设置令牌并打印到控制台，防止 LAN/公网首启被抢先注册。
      const tok = getSetupToken();
      console.warn('[auth] 无账号，首次管理员设置需要控制台设置令牌。');
      console.warn(`[auth] 设置令牌：${tok}`);
      console.warn('[auth] 在浏览器登录页输入此令牌完成首次设置；或设置 HESI_BOOTSTRAP_ADMIN_USER/PASS 跳过。');
    }
  }
  return db;
}

/**
 * 账号数归零时重新开放「首次设置」。
 *
 * 为什么必须有：_setupTokenConsumed 是进程内内存标志，一旦首个 admin 建成就永久为
 * true。若管理员随后把账号全删了（或 accounts.json 被清空/损坏），bootstrap 会因
 * 令牌已消费而永远 403，getSetupToken() 又返回 null 导致前端拿不到令牌 —— 系统被
 * 锁死，只能重启进程才能自救。这里以「库里还有没有人」为准重置状态。
 */
function resetSetupIfNoUsers() {
  const db = read();
  if (db.users.length > 0) { _hadUsers = true; return false; }
  // 只有「曾经有过账号、现在归零」才重开。
  // 不能只判断 users.length === 0：consumeSetupToken() 与 createUser() 之间账号数
  // 本来就是 0，若那时就重开，令牌会被无限换发 —— 一次性防抢注保护等于自废。
  if (_hadUsers && _setupTokenConsumed) {
    _setupTokenConsumed = false;
    _setupToken = null;
  }
  _hadUsers = false;
  return true;
}

/**
 * 设置令牌的落盘位置（与 accounts.json 同目录，随 HESI_DATA_DIR 走，不硬编码路径）。
 *
 * 为什么必须落盘：控制台 WARN 在 tray.bat 双击 / 后台服务 / nohup 启动时**根本看不见**，
 * 而令牌又是懒生成的 —— 服务启动时若账号还在就不会打印，等管理员在页面里把账号删光，
 * 那行 WARN 早已滚过或压根没有窗口承载。此时页面拿不到、控制台没有、端点 403，系统死锁。
 * 写成文件后，机主随时能打开看，是最后一道兜底。
 */
function setupTokenFile() {
  return path.join(path.dirname(ACCOUNTS_FILE), 'setup-token.txt');
}

/** 令牌落盘（0600，尽力而为；失败不影响主流程，控制台仍有输出）。 */
function writeSetupTokenFile(token) {
  try {
    const file = setupTokenFile();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${token}\n`, { encoding: 'utf-8', mode: 0o600 });
    return file;
  } catch (e) {
    console.error('[auth] 设置令牌落盘失败：', e.message);
    return null;
  }
}

/** 令牌作废时清理落盘文件，避免过期令牌长期躺在磁盘上。 */
function clearSetupTokenFile() {
  try {
    const file = setupTokenFile();
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch { /* 清理失败不影响主流程 */ }
}

/** 返回当前一次性设置令牌；首次生成时打印到控制台并落盘。无账号时会自动重新开放。 */
function getSetupToken() {
  resetSetupIfNoUsers();
  if (_setupTokenConsumed) return null;
  if (BOOTSTRAP_ADMIN_USER && BOOTSTRAP_ADMIN_PASS) return null;
  if (!_setupToken) {
    _setupToken = crypto.randomBytes(24).toString('hex');
    const file = writeSetupTokenFile(_setupToken);
    console.warn('');
    console.warn('  ==========================================================');
    console.warn('   [auth] 首次设置令牌：');
    console.warn(`   ${_setupToken}`);
    if (file) console.warn(`   已写入：${file}`);
    console.warn('   在登录页「设置令牌」栏填入即可创建管理员（本机打开会自动填充）。');
    console.warn('  ==========================================================');
    console.warn('');
  }
  return _setupToken;
}

/** 消费设置令牌；成功返回 true（创建首个 admin 后令牌失效）。 */
function consumeSetupToken(token) {
  resetSetupIfNoUsers();
  if (_setupTokenConsumed) return false;
  // 若已通过环境变量完成首启，无需令牌
  if (BOOTSTRAP_ADMIN_USER && BOOTSTRAP_ADMIN_PASS) return true;
  const current = getSetupToken();
  if (current && token === current) {
    _setupToken = null;
    _setupTokenConsumed = true;
    clearSetupTokenFile();
    return true;
  }
  return false;
}

/** 验证设置令牌是否有效（不消费）——批次A-2（审查v4 #5）：bootstrap 先验证后消费，失败不锁死。 */
function verifySetupToken(token) {
  resetSetupIfNoUsers();
  if (_setupTokenConsumed) return false;
  if (BOOTSTRAP_ADMIN_USER && BOOTSTRAP_ADMIN_PASS) return true;
  const current = getSetupToken();
  return !!current && token === current;
}

function findUser(username) {
  return read().users.find((u) => u.username === username) || null;
}

/** 口令强度下限（创建与改密共用，避免两处标准不一致）。 */
function assertPasswordStrength(password) {
  if (!password || typeof password !== 'string' || password.length < 8) {
    throw new Error('密码长度至少 8 位');
  }
}

async function createUser({ username, password, role = 'user' }) {
  if (!username || !password) throw new Error('username and password are required');
  assertPasswordStrength(password);
  const db = read();
  if (db.users.find((u) => u.username === username)) throw new Error('User already exists');
  const { salt, hash } = hashPassword(password);
  const user = {
    id: crypto.randomUUID(), username, salt, hash,
    role, createdAt: new Date().toISOString(), active: true,
  };
  db.users.push(user);
  await persist();
  return sanitize(user);
}

function authenticate(username, password) {
  const u = findUser(username);
  if (!u || !u.active) return null;
  if (!verifyPassword(password, u.salt, u.hash)) return null;
  return sanitize(u);
}

function listUsers() { return read().users.map(sanitize); }
function getUserById(id) { const u = read().users.find((x) => x.id === id); return u ? sanitize(u) : null; }
function getRawById(id) { return read().users.find((x) => x.id === id) || null; }
function updateRole(id, role) {
  const u = read().users.find((x) => x.id === id);
  if (!u) return null;
  // 补充修复：不能降级最后一个活跃 admin（与 disable/delete 的防锁死护栏对齐——
  // 否则把唯一 admin 降成 viewer 后没人能再进用户管理，系统锁死）。
  if (u.role === 'admin' && u.active !== false && role !== 'admin' && countActiveAdmins() <= 1) {
    throw new Error('不能降级最后一个管理员账号（至少保留一个活跃 admin）');
  }
  u.role = role;
  persist();
  return sanitize(u);
}
function setActive(id, active) {
  const u = read().users.find((x) => x.id === id);
  if (!u) return null;
  u.active = !!active;
  persist();
  return sanitize(u);
}

/**
 * 单页入口可见性（2026-08-14）：管理员控制该成员前端单页应用入口是否显示。
 * hidePageEntries=true → 该用户登录后 sidebar 的单页入口（进销存/专家/表格等）隐藏。
 * @param {string} id
 * @param {boolean} hidePageEntries
 * @returns {object|null} sanitize 后的用户，未找到返回 null
 */
function setPageEntries(id, hidePageEntries) {
  const u = read().users.find((x) => x.id === id);
  if (!u) return null;
  u.hidePageEntries = !!hidePageEntries;
  persist();
  return sanitize(u);
}

/** 当前仍启用的 admin 数量——用于防止把最后一个管理员删掉/停用导致锁死。 */
function countActiveAdmins() {
  return read().users.filter((u) => u.role === 'admin' && u.active !== false).length;
}

/** 删除账号（硬回收）。返回是否删除成功。 */
async function deleteUser(id) {
  const db = read();
  const idx = db.users.findIndex((x) => x.id === id);
  if (idx === -1) return false;
  db.users.splice(idx, 1);
  await persist();
  // 删到一个不剩：立刻重新开放首次设置并打印新令牌，避免"删完账号进不去也重设不了"。
  if (db.users.length === 0) {
    _setupTokenConsumed = false;
    _setupToken = null;
    const tok = getSetupToken();
    if (tok) console.warn('[auth] 账号已全部删除，首次设置重新开放。设置令牌见上一行。');
  }
  return true;
}

/**
 * 重设密码（服务端强度校验，回应"无密码强度校验"缺口）。
 * 同时写入 pwdChangedAt：会话是无状态 HMAC 令牌，改密后必须让旧令牌失效，
 * 否则被盗号者手里的旧 token 依旧能用（requireAuth 会比对 iat < pwdChangedAt）。
 */
async function setPassword(id, newPassword) {
  assertPasswordStrength(newPassword);
  const u = getRawById(id);
  if (!u) throw new Error('User not found');
  const { salt, hash } = hashPassword(newPassword);
  u.salt = salt;
  u.hash = hash;
  u.pwdChangedAt = Date.now();
  await persist();
  return sanitize(u);
}

module.exports = {
  ensureBootstrap, findUser, createUser, authenticate,
  listUsers, getUserById, getRawById, updateRole, setActive,
  setPageEntries,
  deleteUser, setPassword, sanitize, countActiveAdmins,
  getSetupToken, consumeSetupToken, verifySetupToken, assertPasswordStrength, resetSetupIfNoUsers,
  setupTokenFile,
};
