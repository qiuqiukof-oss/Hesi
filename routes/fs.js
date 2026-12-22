/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Filesystem browse route — lists immediate subdirectories of an
// absolute path so the frontend can present a folder picker that
// yields a REAL absolute path (browsers' <input webkitdirectory>
// and showDirectoryPicker do NOT expose the full path).
// Loopback-only + requireToken off-loopback (same posture as the terminal).
// ============================================================
const express = require('express');
const fs = require('fs');
const path = require('path');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志（fs 泄漏路径敏感）
const { respondInternalError } = require('../lib/http-error');
// A/B 文件工具沙箱：个人沙箱根（data/user-workspaces/<uid>），用于只读浏览器默认锁个人目录
// 2026-08-15 权限平衡方案阶段二 A：getSharedRoots（HESI_SHARED_ROOTS）追加团队共享区
const { getUserWorkspace, getSharedRoots } = require('../lib/workspace');
// 数据目录（可被 HESI_DATA_DIR 覆盖）；isDeniedPath 的 deny / 放行判定必须基于它，
// 不能硬编码 cwd/data（否则 HESI_DATA_DIR 覆盖后真实数据目录脱离 deny 保护）。
const { DATA_DIR } = require('../lib/config');
// 个人沙箱整树（DATA_DIR/user-workspaces/**）：各账号被 isWithinRoots 限在自己的 <uid> 目录，
// 这里整体放行浏览面，避免默认配置下非 admin（及 admin）打开沙箱恒 403（BUG-2）。
const USER_WS_ROOT = path.join(DATA_DIR, 'user-workspaces');
// H1 符号链接逃逸：所有文件边界校验收口到 path-guard（统一 realpath + 前缀复判）。
const { withinRoots: pgWithinRoots } = require('../lib/path-guard');

const IS_WIN = process.platform === 'win32';
// Sentinel path that means "list the machine's drive roots" (Windows only).
const DRIVES_SENTINEL = '::drives';

/**
 * Enumerate existing drive roots on Windows (C: … Z:). A/B are skipped to
 * avoid ancient floppy-probe quirks; removable media are normally C+.
 * @returns {{name:string,path:string}[]}
 */
function listDrives() {
  const out = [];
  for (let code = 67 /* C */; code <= 90 /* Z */; code++) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root)) out.push({ name: root, path: root });
    } catch { /* unreadable drive → skip */ }
  }
  return out;
}

/** True when `dir` is a Windows drive root like "C:\" or "C:". */
function isWinDriveRoot(dir) {
  return IS_WIN && /^[A-Za-z]:\\?$/.test(dir);
}

// ── Markdown drawer (Obsidian-style note browser) ──
// Allowed roots are derived from the server cwd (never hard-coded) and can be
// overridden via HESI_MD_ROOTS (comma-separated absolute paths). All reads must
// stay inside these roots — fail-closed (403) otherwise.
const MD_NOISE_DIRS = new Set(['node_modules', '.git']);

function getMdRoots() {
  const cwd = process.cwd();
  const env = process.env.HESI_MD_ROOTS;
  if (env && env.trim()) {
    return env
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((p) => {
        const abs = path.resolve(p);
        return { id: abs, name: path.basename(abs) || abs, path: abs };
      });
  }
  return [
    { id: 'workspace', name: '工作区', path: path.resolve(cwd) },
    { id: 'workbuddy', name: '.workbuddy', path: path.resolve(cwd, '.workbuddy') },
    { id: 'memory', name: '运行日志', path: path.resolve(cwd, 'data', 'memory') },
  ];
}

// M1 笔记抽屉未按个人沙箱隔离：非 admin 的 md 根收敛到个人沙箱，
// data/memory 仅 admin 可读（与「非 admin → 沙箱」模型一致）。
// 自定义 HESI_MD_ROOTS 为运维显式指定，对所有角色生效（早期返回）。
// @param {{role?:string,id?:string}} [user]
function getMdRootsFor(user) {
  const env = process.env.HESI_MD_ROOTS;
  if (env && env.trim()) {
    return getMdRoots();
  }
  const isAdmin = user && user.role === 'admin';
  if (!isAdmin && user && user.id) {
    const roots = [{ id: 'sandbox', name: '我的沙箱', path: path.resolve(getUserWorkspace(user.id)) }];
    for (const s of getSharedRoots()) {
      roots.push({ id: s, name: path.basename(s) || s, path: s });
    }
    return roots;
  }
  return getMdRoots();
}

function mdRootPaths() {
  return getMdRoots().map((r) => r.path);
}

/**
 * Resolve a path's REAL location (follows symlinks / Windows junctions).
 * Returns the original path if it does not exist / cannot be resolved.
 * @param {string} abs
 * @returns {string}
 */
function realpathSafe(abs) {
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return abs;
  }
}

/**
 * H1 符号链接逃逸：对真实（symlink 解析后）路径复判 roots + deny，
 * 链接可能指向 roots 外或落入 deny 区。返回 { ok, code }。
 * @param {string} abs
 * @param {string[]} roots
 */
function assertWithinAllowed(abs, roots) {
  const real = realpathSafe(abs);
  if (!isWithinRoots(roots, real)) return { ok: false, code: 'outside-roots' };
  if (isDeniedPath(real)) return { ok: false, code: 'denied-path' };
  return { ok: true, real };
}

// ── General filesystem browser (fs/dirs) roots ──
// The generic picker defaults to the workspace + uploads dirs only.
// Override via HESI_FS_ROOTS (comma-separated absolute paths) for LAN deployments
// that must expose additional locations. Fail-closed: any path outside these roots
// is rejected with 403 (see the /fs/dirs handler below).
function getFsRoots() {
  const cwd = process.cwd();
  const env = process.env.HESI_FS_ROOTS;
  if (env && env.trim()) {
    return env
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((p) => {
        const abs = path.resolve(p);
        return { id: abs, name: path.basename(abs) || abs, path: abs };
      });
  }
  // P2-1：不再把 data/ 列为浏览根（它存放账号、令牌、LLM 凭据、审计日志）。
  // ⚠️ 仅从这里删掉 data 条目**并不足够**——'工作区' 根就是 cwd，data/ 天然
  // 在其之下仍可被 isWithinRoots 放行。真正的收敛靠下面的 isDeniedPath()。
  return [
    { id: 'workspace', name: '工作区', path: path.resolve(cwd) },
    { id: 'uploads', name: 'uploads', path: path.resolve(cwd, 'uploads') },
  ];
}

function fsRootPaths() {
  return getFsRoots().map((r) => r.path);
}

function isWithinRoots(roots, target) {
  // 委托给 path-guard（H1：单一 realpath 收口实现，避免与 tools.js 各写一份导致漂移）
  return pgWithinRoots(roots, target);
}

// ── P2-1：敏感路径拒绝清单（deny list，优先级高于 roots 白名单）──
// 白名单根 '工作区' = cwd = Hesi 安装目录，data/、.git/ 全在其下，靠删 root
// 挡不住。这里做显式 deny：无论命中哪个 root，只要落进敏感区一律 403 / 不列出。
//   - data/**  ：accounts.json（账号+口令哈希）、kb-bridge.token、
//                llm-providers.json（API Key）、mcp-clients.json、audit.jsonl。
//                例外放行 data/memory —— 「运行日志」抽屉刻意暴露的目录。
//   - .git/**  ：远端 URL 可能内嵌 PAT，config/logs 都是凭据泄露面。
//   - node_modules/**：无浏览价值，且会把目录树撑爆。
//   - .env*    ：环境变量文件本身。
// 可通过 HESI_FS_ALLOW_DATA=1 放行 data/（仅建议在纯单机自用时开）。
function isDeniedPath(target) {
  const t = path.resolve(target);
  // Windows 大小写不敏感：deny 比较也须大小写不敏感，否则 H:\Hesi-Main\Data\accounts.json
  // 可绕过 deny list（Windows FS 本身大小写不敏感仍可读）。
  const ci = process.platform === 'win32';
  const eq = (a, b) => (ci ? a.toLowerCase() === b.toLowerCase() : a === b);
  const starts = (a, b) => (ci ? a.toLowerCase().startsWith(b.toLowerCase() + path.sep) : a.startsWith(b + path.sep));
  const under = (base) => eq(t, base) || starts(t, base);

  // ① 个人沙箱整树放行浏览：必须排在 data/ deny 之前（BUG-2）。
  //    原实现先判 data/ deny（under(DATA_DIR) && !under(memory) → true）直接 return，
  //    导致下方「个人沙箱 return false」成为永不可达的死代码 —— 默认配置下非 admin
  //    打开自己的沙箱恒 403。账号间隔离由 isWithinRoots（限 <uid>）收口，此处整体放行安全。
  if (under(USER_WS_ROOT)) return false;
  // ② data/ 保护基于 DATA_DIR（而非 cwd/data）：HESI_DATA_DIR 覆盖后真实数据目录仍在保护内。
  //    例外放行 data/memory（运行日志抽屉刻意暴露）；其余 data/**（accounts/凭证/审计）一律 403。
  if (process.env.HESI_FS_ALLOW_DATA !== '1') {
    const memoryDir = path.join(DATA_DIR, 'memory');
    if (under(DATA_DIR) && !under(memoryDir)) return true;
  }
  const segments = t.split(path.sep).map((s) => (ci ? s.toLowerCase() : s));
  if (segments.includes('.git') || segments.includes('node_modules')) return true;
  const baseName = ci ? path.basename(t).toLowerCase() : path.basename(t);
  if (/^\.env(\..+)?$/.test(baseName)) return true;
  // L4 安全策略文件：含 AI 执行档位/审批等敏感策略，files:read 角色不得读取
  if (baseName === '.cli-q-policy.json') return true;
  return false;
}

/**
 * Create an Express router for filesystem browse endpoints.
 * @returns {express.Router}
 */
// 在三个 md-* 端点（md-roots / md-list / md-read）共享的用户文案。
// 写在一个 helper 里，避免散在各处难统一、也便于将来挂 i18n。
function mdError(code, key, extra) {
  const base = {
    'outside-roots': '路径不在白名单范围内',
    'dir-required': '请填写目录路径',
    'path-required': '请填写文件路径',
    'not-found': '路径不存在',
    'not-dir': '不是目录',
    'not-file': '不是文件',
    'only-md': '只能读取 .md 文件',
    'too-large': '文件过大（最大 4MB）',
    'absolute-required': '请填写绝对路径',
  };
  const msg = base[key] || key;
  if (key === 'outside-roots') {
    // 把白名单根列出来，让用户立刻知道能填什么
    const roots = mdRootPaths();
    return { error: `${msg}。允许的根目录：${roots.join('、')}`, code, allowed: roots };
  }
  return { error: extra ? `${msg}：${extra}` : msg, code };
}

function createRouter() {
  const router = express.Router();

  // GET /api/fs/dirs?dir=<absolute path>
  // Returns { dir, parent, dirs: [{ name, path }] }
  router.get('/fs/dirs', (req, res) => {
    // 个人沙箱：非 admin（user/viewer/guest/leader）的只读浏览器默认锁到自己的
    // data/user-workspaces/<uid>/，与「非 admin → 沙箱」模型一致；admin 仍用全局白名单。
    const _u = req.user;
    const _isAdmin = _u && _u.role === 'admin';
    const _personalRoot = (!_isAdmin && _u && _u.id) ? getUserWorkspace(_u.id) : null;
    let dir = req.query.dir || (_personalRoot || process.cwd());
    if (typeof dir !== 'string' || dir.trim().length === 0) {
      dir = process.cwd();
    }

    // Drive-list view (Windows): return the machine's drive roots so the
    // picker can hop across disks (C: → D: → H:). Must be handled BEFORE
    // path.resolve, which would mangle the sentinel.
    if (dir === DRIVES_SENTINEL) {
      // GAP-3：盘符列表（C:~Z: 存在性）对非 admin 收敛为空，避免泄露宿主机磁盘布局；
      // 非 admin 默认根已是自己的个人沙箱，本就不应跨盘浏览。admin 仍可见全量盘符。
      return res.json({
        dir: DRIVES_SENTINEL,
        parent: '',
        dirs: _personalRoot ? [] : (IS_WIN ? listDrives() : []),
        isDrives: true,
      });
    }

    dir = path.resolve(dir);

    // Fail-closed whitelist: only allow browsing within HESI_FS_ROOTS (default
    // workspace + data + uploads). Without this, an exposed (non-loopback) instance
    // with no token would let anyone enumerate the whole filesystem.
    // 个人沙箱：非 admin 的可浏览根收窄到自己的 <uid> 目录 + 团队共享区，无法越界到全局。
    const fsRoots = _personalRoot ? [_personalRoot, ...getSharedRoots()] : fsRootPaths();
    if (!isWithinRoots(fsRoots, dir)) {
      return res.status(403).json({
        error: `路径不在白名单范围内。允许的根目录：${fsRoots.join('、')}`,
        code: 'outside-roots',
        allowed: fsRoots,
      });
    }
    // P2-1：deny list 优先于 roots 白名单（data/、.git/、node_modules/、.env）
    if (isDeniedPath(dir)) {
      return res.status(403).json({
        error: '该目录属于受保护区域（凭据 / 版本库 / 依赖），不允许浏览',
        code: 'denied-path',
      });
    }
    // H1：对真实（symlink 解析后）目录复判 roots + deny，防止符号链接逃逸
    const chk = assertWithinAllowed(dir, fsRoots);
    if (!chk.ok) {
      return res.status(403).json({
        error: chk.code === 'denied-path'
          ? '该目录属于受保护区域（凭据 / 版本库 / 依赖），不允许浏览'
          : `路径不在白名单范围内。允许的根目录：${fsRoots.join('、')}`,
        code: chk.code,
        allowed: fsRoots,
      });
    }

    let stat;
    try {
      stat = fs.statSync(dir);
    } catch (e) {
      return res.status(404).json({ error: `directory not found: ${  dir}` });
    }
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: `not a directory: ${  dir}` });
    }

    let entries = [];
    try {
      entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
        // P2-1 + H1：受保护目录 / 逃逸到 roots 外的符号链接不出现在选择器里
        .filter((e) => {
          const real = realpathSafe(e.path);
          if (!isWithinRoots(fsRoots, real)) return false;
          if (isDeniedPath(real)) return false;
          return true;
        });
    } catch (e) {
      return respondInternalError(req, res, e);
    }

    // At a Windows drive root, path.dirname("C:\") returns "C:\" (itself), so
    // the client can't offer an "up" step. Point "parent" at the drives
    // sentinel instead, giving the picker a disk-selection layer above roots.
    const rawParent = path.dirname(dir);
    // 个人沙箱/共享区内：不允许导航越出允许根集合（parent 夹紧到 personalRoot）
    const parent = _personalRoot
      ? (isWithinRoots([_personalRoot, ...getSharedRoots()], rawParent) ? rawParent : _personalRoot)
      : (isWinDriveRoot(dir) ? DRIVES_SENTINEL : rawParent);

    return res.json({
      dir,
      parent,
      dirs: entries,
    });
  });

  // ── Markdown drawer endpoints ──
  // GET /api/fs/md-roots → allowed roots for the drawer chips
  // M1：按登录身份返回（非 admin 收敛到个人沙箱，data/memory 仅 admin 可见）
  router.get('/fs/md-roots', (req, res) => {
    res.json({ roots: getMdRootsFor(req.user) });
  });

  // GET /api/fs/md-list?dir=<abs> → { dir, parent, dirs:[{name,path}], files:[{name,path}] }
  router.get('/fs/md-list', (req, res) => {
    const roots = getMdRootsFor(req.user).map((r) => r.path);
    const dir = req.query.dir;
    if (typeof dir !== 'string' || !dir.trim()) {
      return res.status(400).json(mdError('md_list_dir_required', 'dir-required'));
    }
    const abs = path.resolve(dir);
    if (!isWithinRoots(roots, abs)) {
      return res.status(403).json(mdError('md_list_outside_roots', 'outside-roots'));
    }
    // P2-1：受保护区域（data/ 非 memory 部分、.git、node_modules）不可列
    if (isDeniedPath(abs)) {
      return res.status(403).json(mdError('md_list_denied', 'outside-roots'));
    }
    // H1：真实路径复判，防止经符号链接逃逸到 roots 外 / deny 内
    const chk = assertWithinAllowed(abs, roots);
    if (!chk.ok) {
      return res.status(403).json(mdError(chk.code === 'denied-path' ? 'md_list_denied' : 'md_list_outside_roots', 'outside-roots'));
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      return res.status(404).json(mdError('md_list_not_found', 'not-found', abs));
    }
    if (!stat.isDirectory()) {
      return res.status(400).json(mdError('md_list_not_dir', 'not-dir', abs));
    }
    const inNoteRoot = roots.some((r) => abs === r); // show dotfile subdirs inside note roots
    let entries = [];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch (e) {
      return respondInternalError(req, res, e);
    }
    const dirs = [];
    const files = [];
    for (const e of entries) {
      if (MD_NOISE_DIRS.has(e.name)) continue;
      const full = path.join(abs, e.name);
      // P2-1 + H1：受保护路径 / 逃逸到 roots 外的符号链接不出现在笔记抽屉里
      const real = realpathSafe(full);
      if (!isWithinRoots(roots, real)) continue;
      if (isDeniedPath(real)) continue;
      if (e.isDirectory()) {
        if (!inNoteRoot && e.name.startsWith('.')) continue;
        dirs.push({ name: e.name, path: full });
      } else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        files.push({ name: e.name, path: full });
      }
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => a.name.localeCompare(b.name));
    const parent = path.dirname(abs);
    res.json({
      dir: abs,
      parent: isWithinRoots(roots, parent) ? parent : '',
      dirs,
      files,
    });
  });

  // GET /api/fs/md-read?path=<abs> → { path, name, content, size }
  const MAX_MD_BYTES = 4 * 1024 * 1024;
  router.get('/fs/md-read', (req, res) => {
    const roots = getMdRootsFor(req.user).map((r) => r.path);
    const p = req.query.path;
    if (typeof p !== 'string' || !p.trim()) {
      return res.status(400).json(mdError('md_read_path_required', 'path-required'));
    }
    const abs = path.resolve(p);
    if (!/\.(md|markdown)$/i.test(abs)) {
      return res.status(400).json(mdError('md_read_only_md', 'only-md'));
    }
    if (!isWithinRoots(roots, abs)) {
      return res.status(403).json(mdError('md_read_outside_roots', 'outside-roots'));
    }
    // P2-1：受保护区域内的 .md 也不给读（纵深防御）
    if (isDeniedPath(abs)) {
      return res.status(403).json(mdError('md_read_denied', 'outside-roots'));
    }
    // H1：对真实（symlink 解析后）路径复判 roots + deny；
    // 链接名 .md 可骗过上面的扩展名校验，真实文件也须是 .md 且在白名单内。
    const chk = assertWithinAllowed(abs, roots);
    if (!chk.ok) {
      return res.status(403).json(mdError(chk.code === 'denied-path' ? 'md_read_denied' : 'md_read_outside_roots', 'outside-roots'));
    }
    if (!/\.(md|markdown)$/i.test(chk.real)) {
      return res.status(400).json(mdError('md_read_only_md', 'only-md'));
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      return res.status(404).json(mdError('md_read_not_found', 'not-found', abs));
    }
    if (!stat.isFile()) {
      return res.status(400).json(mdError('md_read_not_file', 'not-file', abs));
    }
    if (stat.size > MAX_MD_BYTES) {
      return res.status(413).json(mdError('md_read_too_large', 'too-large'));
    }
    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch (e) {
      return respondInternalError(req, res, e);
    }
    res.json({ path: abs, name: path.basename(abs), content, size: stat.size });
  });

  return router;
}

module.exports = { createRouter, getFsRoots, fsRootPaths, isWithinRoots, isDeniedPath };
