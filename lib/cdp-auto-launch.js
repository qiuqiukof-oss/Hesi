/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// CDP 浏览器自动拉起（企业版：员工网内远程连接默认 CDP 模式）
//
// 职责：
//   - 探测 127.0.0.1:9222 是否已有浏览器监听（复用已存在实例，不重复拉起）
//   - 未监听 → 静默 spawn 一个 headless Edge/Chrome（独立 user-data-dir，
//     登录态/Cookie/设置持久化保留，启动前只清会话恢复状态）
//   - 记录子进程 PID，供服务退出时优雅关闭（防孤儿进程）
//
// 安全边界：
//   - CDP 端口仅监听回环（--remote-debugging-port 默认绑 127.0.0.1）
//   - 浏览器工具本身仍受 /api/browser/* 的 mountGuard + RBAC 保护
//   - headless 模式：服务器桌面零窗口
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync, execSync } = require('child_process');
const net = require('net');

const ROOT = path.join(__dirname, '..');
const CDP_PORT = Number(process.env.HESI_CDP_PORT) || 9222;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
// 独立 profile：与托盘 CDP 模式共用，避免干扰用户日常浏览器配置。
const PROFILE_DIR = process.env.HESI_CDP_PROFILE_DIR || path.join(ROOT, 'data', 'cdp-profile');
// 启动后等待端口就绪的最长时间（毫秒）
const READY_TIMEOUT_MS = Number(process.env.HESI_CDP_READY_TIMEOUT_MS) || 15000;

/** @type {import('child_process').ChildProcess | null} */
let cdpProc = null;

/** 探测 9222 端口是否已有 CDP 服务在监听（含 HTTP /json/version 应答校验） */
function probePort(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port, timeout: 1200 });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => { sock.destroy(); resolve(false); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
  });
}

/** 通过 CDP /json/version 确认是真正的调试端点（而非其它占用 9222 的服务） */
async function isRealCdpEndpoint(port) {
  try {
    const { fetch } = await import('node:fetch').catch(() => ({}));
    const useFetch = typeof fetch === 'function';
    if (useFetch) {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return false;
      const body = await res.json();
      return !!(body && (body['Browser'] || body.webSocketDebuggerUrl));
    }
  } catch { /* fallthrough */ }
  // Node 18 无全局 fetch：用原生 http 探测
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1500 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try { const body = JSON.parse(data); resolve(!!(body && (body['Browser'] || body.webSocketDebuggerUrl))); }
        catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

/** 跨平台查找 Chrome/Edge 可执行文件（与 tray 同逻辑） */
function findBrowser() {
  if (process.platform === 'win32') {
    const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const cands = bases.flatMap((base) => [
      path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
    for (const c of cands) if (fs.existsSync(c)) return c;
    for (const cmd of ['chrome', 'msedge']) {
      try {
        const p = execFileSync('where', [cmd], { stdio: 'pipe' }).toString().split(/\r?\n/)[0];
        if (p) return p.trim();
      } catch (e) { /* not on PATH */ }
    }
    return null;
  }
  if (process.platform === 'darwin') {
    const cands = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
    for (const c of cands) if (fs.existsSync(c)) return c;
  }
  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser', 'google-chrome-stable', 'microsoft-edge']) {
    try { const p = execSync('command -v ' + cmd, { stdio: 'pipe' }).toString().trim(); if (p) return p; }
    catch (e) { /* not found */ }
  }
  return null;
}

const { prepareProfileForLaunch } = require('./cdp-profile');

/**
 * 准备 profile：保留登录态/设置/缓存，只清会话恢复状态（避免强制关闭后恢复出双页）。
 * 注意：绝不整目录删除，否则 Cookie / Login Data / Preferences / Cache 全部丢失。
 */
function prepareProfile() {
  try { prepareProfileForLaunch(PROFILE_DIR); } catch (e) { /* ignore */ }
}

/**
 * 确保有一个可用的 CDP 浏览器。
 * @returns {Promise<{ ok: boolean, reason?: string, reused?: boolean, browser?: string }>}
 */
async function ensureBrowserLaunched() {
  // 已在运行：直接复用
  if (cdpProc && cdpProc.exitCode == null) return { ok: true, reused: true };

  // 端口已被监听：确认是真 CDP 端点后直接复用（可能是托盘启动的，或残留实例）
  if (await probePort(CDP_PORT)) {
    if (await isRealCdpEndpoint(CDP_PORT)) {
      return { ok: true, reused: true, reason: 'port-already-listening' };
    }
    // 端口被非浏览器占用：尝试杀掉占用者后重新拉起（保守：只提示不强制杀，避免误杀）
    console.warn(`[cdp] 9222 被非浏览器服务占用，跳过自动拉起（可用 HESI_CDP_PORT 换端口）`);
    return { ok: false, reason: 'port-busy-by-other-service' };
  }

  const browser = findBrowser();
  if (!browser) {
    console.warn('[cdp] 未找到 Chrome/Edge，浏览器自动化不可用（AI 将返回 browser_connect 失败提示）');
    return { ok: false, reason: 'no-browser-found' };
  }

  prepareProfile();
  // headless：服务器桌面零窗口；--remote-debugging-port 默认仅绑 127.0.0.1
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    '--disable-background-mode',
    '--disable-backgrounding-occluded-windows',
    '--disable-gpu',
    '--mute-audio',
    '--new-window',
    'about:blank',
  ];
  try {
    cdpProc = spawn(browser, args, { detached: process.platform !== 'win32', stdio: 'ignore' });
    cdpProc.on('exit', () => { cdpProc = null; });
    cdpProc.on('error', (e) => { console.warn('[cdp] 浏览器启动失败:', e && e.message); cdpProc = null; });
  } catch (e) {
    console.warn('[cdp] 浏览器启动异常:', e && e.message);
    return { ok: false, reason: 'spawn-failed' };
  }

  // 等待端口就绪
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await probePort(CDP_PORT)) {
      if (await isRealCdpEndpoint(CDP_PORT)) {
        return { ok: true, browser };
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  console.warn(`[cdp] 浏览器 ${READY_TIMEOUT_MS}ms 内未就绪`);
  return { ok: false, reason: 'ready-timeout' };
}

// ── 优雅关闭 ──────────────────────────────────────────────
// 直接 taskkill /F 会丢未落盘的 Cookie / localStorage（登录态）。先通过 CDP
// Browser.close 让浏览器自己正常退出（刷新 profile），超时再强制结束。

function getWebSocketImpl() {
  if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
  try { return require('ws'); } catch (e) { return null; }
}

function isPidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 通过 CDP WebSocket 发送 Browser.close（让浏览器自行 flush 并退出） */
function sendBrowserClose(port) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const http = require('http');
    const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1200 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let wsUrl = null;
        try { wsUrl = JSON.parse(data).webSocketDebuggerUrl; } catch (e) { /* ignore */ }
        const WS = wsUrl && getWebSocketImpl();
        if (!WS) return done();
        let ws;
        try { ws = new WS(wsUrl); } catch (e) { return done(); }
        // ws 包支持 onopen；WHATWG WebSocket 支持 onopen 属性，两者此处写法一致
        ws.onopen = () => { try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch (e) { /* ignore */ } };
        ws.onmessage = done;
        ws.onerror = done;
        ws.onclose = done;
        // Browser.close 可能不返回响应就直接断开：给一个兜底超时
        setTimeout(() => { try { ws.close(); } catch (e) { /* ignore */ } done(); }, 1500);
      });
    });
    req.on('error', () => done());
    req.on('timeout', () => { req.destroy(); done(); });
  });
}

function forceKillPid(pid) {
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* already gone */ }
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already gone */ }
  }
}

/**
 * 优雅关闭以 pid 标识的 CDP 浏览器：CDP Browser.close → 等退出 → 兜底强杀。
 * @param {number} pid
 * @param {number} [port]
 */
async function closeBrowserGracefully(pid, port = CDP_PORT) {
  if (!pid) return false;
  if (!isPidAlive(pid)) return true;
  await sendBrowserClose(port);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(150);
  }
  if (!isPidAlive(pid)) return true;
  forceKillPid(pid);
  return false;
}

/** 停止本模块拉起的浏览器（服务退出时调用，防孤儿进程） */
async function stopBrowser() {
  const proc = cdpProc;
  cdpProc = null;
  if (!proc || !proc.pid || proc.exitCode != null) return;
  await closeBrowserGracefully(proc.pid, CDP_PORT).catch(() => {
    // 极端情况下兜底：仍按旧逻辑强杀
    try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); else proc.kill('SIGKILL'); } catch (e) { /* already gone */ }
  });
}

module.exports = {
  ensureBrowserLaunched, stopBrowser, closeBrowserGracefully, findBrowser,
  probePort, isRealCdpEndpoint, CDP_URL, CDP_PORT, PROFILE_DIR,
};
