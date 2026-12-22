/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Hesi Doctor — 启动前环境自检（Phase 1「便利」）
//
// 动机：v0.8.8 实测踩坑 —— 便携发行包解压后双击 tray.bat 直接崩
//   `Cannot find module '<root>\node\node_modules\npm\bin\npm-cli.js'`
// 根因是随仓便携 Node 少了自带的 npm/corepack。这类"少一个文件就崩、
// 报错还看不懂"的问题必须在启动前被检出并给出可执行的修复建议。
//
// 设计约束：
// - 纯 Node 内置模块，零依赖，可在 npm install 之前运行（此时 node_modules 还没有）。
// - 检查逻辑只产出结构化 report，不打印；打印交给 bin/hesi.js，便于被测试消费。
// - --fix 只做「安全的自愈」（装依赖、建目录），绝不删文件。
// ============================================================
'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

/** 单条检查结果。level: ok | warn | error | info */
function item(id, level, title, detail, fix) {
  return { id, level, title, detail: detail || '', fix: fix || '' };
}

// ── 1. 平台 / 架构可移植感知 ─────────────────────────────
// 便携发行包只打包了 win32-x64 的 node.exe。跑在别的平台上不是"不能用"，
// 而是"必须用系统 Node"——明确说清楚，别让用户对着 exec format error 猜。
function checkPlatform() {
  const tag = `${process.platform}-${process.arch}`;
  const portableNode = path.join(ROOT, 'node', 'node.exe');
  const hasPortable = fs.existsSync(portableNode);

  if (process.platform === 'win32' && process.arch === 'x64') {
    return item('platform', 'ok', `平台 ${tag}`, '便携 Node 发行包的目标平台');
  }
  if (hasPortable) {
    return item('platform', 'warn', `平台 ${tag}`,
      '仓库内的便携 Node 是 win32-x64 构建，在当前平台无法执行',
      '请改用系统已安装的 Node.js（>= 20）直接运行 `node server.js`，不要走 tray.bat');
  }
  return item('platform', 'info', `平台 ${tag}`, '未附带便携 Node，将使用系统 Node');
}

// ── 2. Node 版本 ────────────────────────────────────────
function checkNodeVersion() {
  const major = parseInt(process.versions.node.split('.')[0], 10);
  if (major >= 20) {
    return item('node-version', 'ok', `Node ${process.version}`, '');
  }
  return item('node-version', 'error', `Node ${process.version} 过低`,
    'Hesi 需要 Node.js >= 20（使用了 node:test、structuredClone 等特性）',
    '升级 Node.js，或使用发行包自带的 node/node.exe');
}

// ── 3. 便携 Node 完整性（v0.8.8 事故的直接对策）───────────
function checkPortableNode() {
  const nodeDir = path.join(ROOT, 'node');
  if (!fs.existsSync(path.join(nodeDir, 'node.exe'))) {
    return item('portable-node', 'info', '未附带便携 Node', '将使用系统 PATH 中的 node');
  }
  const missing = [];
  // npm.cmd 存在却缺 npm-cli.js —— 就是 v0.8.8 的崩溃组合
  if (fs.existsSync(path.join(nodeDir, 'npm.cmd'))
      && !fs.existsSync(path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'))) {
    missing.push('node/node_modules/npm');
  }
  if (fs.existsSync(path.join(nodeDir, 'corepack.cmd'))
      && !fs.existsSync(path.join(nodeDir, 'node_modules', 'corepack'))) {
    missing.push('node/node_modules/corepack');
  }
  if (missing.length === 0) {
    return item('portable-node', 'ok', '便携 Node 完整', 'node.exe + npm + corepack 齐全');
  }
  return item('portable-node', 'error', '便携 Node 不完整', `缺失：${missing.join('、')}`,
    '发行包被裁剪或解压不完整。请重新下载完整发行包（v0.8.8 起已包含 npm/corepack）；'
    + '临时绕过：用系统 npm 执行 `npm install` 后直接 `node server.js`');
}

// ── 4. 项目依赖 ─────────────────────────────────────────
function checkDeps() {
  const nm = path.join(ROOT, 'node_modules');
  if (!fs.existsSync(nm)) {
    return item('deps', 'error', '主目录依赖未安装', '缺少 node_modules',
      '运行 `hesi doctor --fix`，或手动 `npm install`');
  }
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')); }
  catch { /* 读不到就只做目录存在性判断 */ }
  const names = Object.keys(pkg.dependencies || {});
  const absent = names.filter((n) => !fs.existsSync(path.join(nm, ...n.split('/'))));
  if (absent.length > 0) {
    return item('deps', 'error', '主目录依赖不完整',
      `缺失 ${absent.length} 个：${absent.slice(0, 5).join('、')}${absent.length > 5 ? ' …' : ''}`,
      '运行 `hesi doctor --fix`，或手动 `npm install`');
  }
  return item('deps', 'ok', `主目录依赖完整（${names.length} 个）`, '');
}

function checkTrayDeps() {
  const trayDir = path.join(ROOT, 'tray');
  if (!fs.existsSync(path.join(trayDir, 'package.json'))) {
    return item('tray-deps', 'info', '无托盘模块', '');
  }
  if (!fs.existsSync(path.join(trayDir, 'node_modules', 'systray2'))) {
    return item('tray-deps', 'warn', '托盘依赖未安装', '缺少 tray/node_modules/systray2',
      '仅影响系统托盘图标，Web 控制台不受影响。修复：`hesi doctor --fix`');
  }
  return item('tray-deps', 'ok', '托盘依赖完整', '');
}

// ── 5. 端口可用性 ───────────────────────────────────────
function probePort(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (e) => resolve(e.code || 'EADDRINUSE'));
    srv.once('listening', () => srv.close(() => resolve(null)));
    srv.listen(port, host);
  });
}

async function checkPort() {
  const { getPort } = require('./port');
  const port = getPort();
  const code = await probePort(port, '127.0.0.1');
  if (!code) return item('port', 'ok', `端口 ${port} 可用`, '');
  if (code === 'EADDRINUSE') {
    return item('port', 'warn', `端口 ${port} 已被占用`,
      '可能是 Hesi 已经在运行（这种情况直接打开控制台即可）',
      `如需另起一份：设置环境变量 PORT=<其它端口>；或先结束占用进程`);
  }
  return item('port', 'warn', `端口 ${port} 探测失败（${code}）`, '', '');
}

// ── 6. 可写目录 ─────────────────────────────────────────
function checkDataDir(fix) {
  const dir = path.join(ROOT, 'data');
  try {
    if (!fs.existsSync(dir)) {
      if (!fix) {
        return item('data-dir', 'warn', 'data/ 目录不存在', '首次启动会自动创建',
          '如担心权限问题，运行 `hesi doctor --fix`');
      }
      fs.mkdirSync(dir, { recursive: true });
    }
    // 只验证「能写」，不把清理失败算作检查失败 —— 某些环境（回收站代理、
    // 只读挂载的 tmp 清理策略）会让 unlink 抛错，那不代表 data/ 不可用。
    const probe = path.join(dir, `.doctor-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    try { fs.unlinkSync(probe); } catch { /* 残留一个 0 字节探针文件，无害 */ }
    return item('data-dir', 'ok', 'data/ 可读写', '');
  } catch (e) {
    return item('data-dir', 'error', 'data/ 不可写', String(e.message || e),
      '换一个有写权限的目录解压，或以管理员身份运行');
  }
}

// ── 7. 知识库桥（可选子系统）─────────────────────────────
function checkKbBridge() {
  const packsDir = path.join(ROOT, 'kb-bridge', 'packs');
  if (!fs.existsSync(packsDir)) {
    return item('kb-bridge', 'info', '未安装知识库桥', '');
  }
  let packs = [];
  try {
    packs = fs.readdirSync(packsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(packsDir, d.name, 'pack.json')))
      .map((d) => d.name);
  } catch { /* ignore */ }
  if (packs.length === 0) {
    return item('kb-bridge', 'info', '知识库桥已安装但无知识包', '');
  }
  return item('kb-bridge', 'info', `知识库桥可用（${packs.length} 个知识包）`,
    packs.join('、'),
    '已默认随主服务一起拉起（如需关闭：用 `hesi up --no-kb`）（默认端口 8900）');
}

// ── 自愈 ────────────────────────────────────────────────
function npmBin() {
  const portable = path.join(ROOT, 'node', process.platform === 'win32' ? 'npm.cmd' : 'npm');
  if (fs.existsSync(portable)) return portable;
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function npmInstall(cwd) {
  const bin = npmBin();
  const r = spawnSync(bin, ['install'], { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

/**
 * 跑一遍全部检查。
 * @param {{ fix?: boolean, onProgress?: (msg: string) => void }} [opts]
 * @returns {Promise<{ items: object[], errors: number, warnings: number, ok: boolean }>}
 */
async function runDoctor(opts = {}) {
  const fix = opts.fix === true;
  const say = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const items = [];

  items.push(checkPlatform());
  items.push(checkNodeVersion());
  items.push(checkPortableNode());

  let deps = checkDeps();
  if (fix && deps.level === 'error' && items[2].level !== 'error') {
    say('正在安装主目录依赖（npm install）…');
    if (npmInstall(ROOT)) deps = checkDeps();
  }
  items.push(deps);

  let tray = checkTrayDeps();
  if (fix && tray.level === 'warn' && items[2].level !== 'error') {
    say('正在安装托盘依赖（tray/npm install）…');
    if (npmInstall(path.join(ROOT, 'tray'))) tray = checkTrayDeps();
  }
  items.push(tray);

  items.push(await checkPort());
  items.push(checkDataDir(fix));
  items.push(checkKbBridge());

  const errors = items.filter((i) => i.level === 'error').length;
  const warnings = items.filter((i) => i.level === 'warn').length;
  return { items, errors, warnings, ok: errors === 0 };
}

const ICONS = { ok: '✔', warn: '!', error: '✖', info: '·' };

/** 把 report 渲染成可直接打印的多行文本。 */
function formatReport(report) {
  const lines = ['', `Hesi 环境自检  (${os.platform()}-${os.arch()}, Node ${process.version})`, ''];
  for (const i of report.items) {
    lines.push(`  ${ICONS[i.level] || '·'} ${i.title}`);
    if (i.detail) lines.push(`      ${i.detail}`);
    if (i.fix && i.level !== 'ok') lines.push(`      → ${i.fix}`);
  }
  lines.push('');
  if (report.errors > 0) {
    lines.push(`  ${report.errors} 项阻断性问题、${report.warnings} 项提醒。修复后再启动。`);
    lines.push('  多数依赖类问题可用 `hesi doctor --fix` 自动修复。');
  } else if (report.warnings > 0) {
    lines.push(`  没有阻断性问题，${report.warnings} 项提醒（不影响启动）。`);
  } else {
    lines.push('  一切正常，可以启动。');
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = { runDoctor, formatReport, ROOT };
