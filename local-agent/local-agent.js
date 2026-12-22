#!/usr/bin/env node
/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Hesi 本地代理（C 方案 · 员工机薄代理）
//
// 设计原则（避免重蹈本机桥覆辙）：
//   - 出站 wss 连接服务端，零入站端口，NAT/防火墙友好
//   - 仅依赖 `ws` + Node 内置模块；不打包整包 Hesi、不依赖 node-pty
//   - 权限以「员工自己机器」为边界：三档模式 + 禁区清单 + 工作区目录
//     全部由本机配置文件决定，服务端只能在 userId 维度路由，不能越权放宽
//   - 工具面覆盖本地 terminal / 文件读写 / 列目录 / 搜索（员工操作自己电脑）
//
// 启动：
//   node local-agent/local-agent.js
// 配置（~/.hesi-local/config.json 或环境变量）：
//   server   服务端 wss 地址（默认 ws://127.0.0.1:4264，局域网填 http://<服务器IP>:4264 的 wss）
//   token    设备令牌（登录后在 Hesi 设置页「本地代理」处取得）
//   workspace 本地工作区根目录（默认 ~/HesiLocal，可改）
//   permissions.mode        default | deny | open（默认 default）
//   permissions.denyList    { paths:[], commands:[] }（deny 档生效）
// ============================================================
'use strict';

const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const scope = require('./lib/scope-policy');

const CONFIG_DIR = path.join(os.homedir(), '.hesi-local');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
}

function ensureConfig() {
  if (!fs.existsSync(CONFIG_DIR)) {
    try { fs.mkdirSync(CONFIG_DIR, { recursive: true }); } catch { /* ignore */ }
  }
  if (!fs.existsSync(CONFIG_PATH)) {
    const def = {
      server: process.env.HESI_LOCAL_AGENT_SERVER || 'ws://127.0.0.1:4264',
      token: '',
      workspace: path.join(os.homedir(), 'HesiLocal'),
      permissions: { mode: 'default', denyList: { paths: [], commands: [] } },
    };
    try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(def, null, 2)); } catch { /* ignore */ }
    return def;
  }
  return loadConfig();
}

let cfg = ensureConfig();
if (!fs.existsSync(cfg.workspace)) {
  try { fs.mkdirSync(cfg.workspace, { recursive: true }); } catch { /* ignore */ }
}

const SERVER = (process.env.HESI_LOCAL_AGENT_SERVER || cfg.server || 'ws://127.0.0.1:4264').replace(/^http/, 'ws');
const TOKEN = process.env.HESI_LOCAL_AGENT_TOKEN || cfg.token || '';
const WS_PATH = '/ws/local-agent';

if (!TOKEN) {
  console.error('[LocalAgent] 缺少设备令牌：请在 Hesi 设置页「本地代理」生成，写入 ~/.hesi-local/config.json 的 token 字段或设 HESI_LOCAL_AGENT_TOKEN 环境变量。');
  process.exit(1);
}

function localPermissions() {
  const p = cfg.permissions || {};
  return {
    mode: scope.normalizeTier(p.mode),
    workspace: cfg.workspace,
    denyPaths: (p.denyList && p.denyList.paths) || [],
    denyCommands: (p.denyList && p.denyList.commands) || [],
  };
}

// ── 工具实现 ──

function execTerminal(args) {
  return new Promise((resolve) => {
    const cmd = String(args && args.command || '');
    const perms = localPermissions();
    const decision = scope.execScopeDecision(perms, { command: cmd, cwd: args && args.cwd });
    if (!decision.allowed) {
      return resolve({ error: decision.reason });
    }
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const shellArgs = process.platform === 'win32' ? ['/c', cmd] : ['-c', cmd];
    const timeoutMs = Math.min(Number(args && args.timeout) || 30000, 60000);
    let out = '';
    let done = false;
    const child = spawn(shell, shellArgs, { cwd: decision.resolvedCwd, env: process.env });
    const finish = (extra) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ result: out + (extra || '') });
    };
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('error', (err) => finish(`\n[spawn error] ${err.message}`));
    child.on('close', (code) => finish(code ? `\n(exit ${code})` : ''));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish('\n[timeout killed]'); }, timeoutMs);
  });
}

function readFile(args) {
  const perms = localPermissions();
  const dec = scope.fileScopeDecision(perms, args && args.path);
  if (!dec.allowed) return Promise.resolve({ error: dec.reason });
  try {
    const enc = (args && args.encoding) || 'utf8';
    const content = fs.readFileSync(dec.absPath, enc);
    return Promise.resolve({ result: typeof content === 'string' ? content : content.toString() });
  } catch (err) {
    return Promise.resolve({ error: `读取失败：${err.message}` });
  }
}

function writeFile(args) {
  const perms = localPermissions();
  const dec = scope.fileScopeDecision(perms, args && args.path);
  if (!dec.allowed) return Promise.resolve({ error: dec.reason });
  try {
    fs.mkdirSync(path.dirname(dec.absPath), { recursive: true });
    fs.writeFileSync(dec.absPath, String(args && args.content != null ? args.content : ''), (args && args.encoding) || 'utf8');
    return Promise.resolve({ result: `已写入 ${dec.absPath}` });
  } catch (err) {
    return Promise.resolve({ error: `写入失败：${err.message}` });
  }
}

function listFiles(args) {
  const perms = localPermissions();
  const dec = scope.fileScopeDecision(perms, args && args.path);
  if (!dec.allowed) return Promise.resolve({ error: dec.reason });
  try {
    const entries = fs.readdirSync(dec.absPath, { withFileTypes: true });
    const lines = entries.map((e) => `${e.isDirectory() ? 'd' : '-'} ${e.name}`);
    return Promise.resolve({ result: lines.join('\n') || '(empty)' });
  } catch (err) {
    return Promise.resolve({ error: `列目录失败：${err.message}` });
  }
}

function searchFiles(args) {
  const perms = localPermissions();
  const start = (() => {
    const dec = scope.fileScopeDecision(perms, (args && args.path) || perms.workspace);
    return dec.allowed ? dec.absPath : perms.workspace;
  })();
  const pattern = String(args && args.pattern || '');
  const maxResults = 200;
  const results = [];
  function walk(dir, depth) {
    if (depth > 12 || results.length >= maxResults) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (results.length >= maxResults) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (pattern && e.name.toLowerCase().includes(pattern.toLowerCase())) results.push(full);
        walk(full, depth + 1);
      } else if (pattern && e.name.toLowerCase().includes(pattern.toLowerCase())) {
        results.push(full);
      }
    }
  }
  walk(start, 0);
  return Promise.resolve({ result: results.join('\n') || '(no match)' });
}

const TOOL_IMPL = {
  local_terminal: execTerminal,
  local_read_file: readFile,
  local_write_file: writeFile,
  local_list_files: listFiles,
  local_search_files: searchFiles,
};

// ── WebSocket 连接（带自动重连）──

let ws = null;
let reconnectDelay = 1000;
const MAX_RECONNECT = 15000;

function buildUrl() {
  const u = new URL(WS_PATH, SERVER);
  u.searchParams.set('session', TOKEN);
  u.searchParams.set('deviceId', os.hostname());
  return u.toString();
}

function connect() {
  ws = new WebSocket(buildUrl());
  ws.on('open', () => {
    reconnectDelay = 1000;
    console.log(`[LocalAgent] 已连接服务端 ${SERVER}（用户 ${os.userInfo ? os.userInfo().username : 'local'} / 档位 ${localPermissions().mode} / 工作区 ${cfg.workspace}）`);
    ws.send(JSON.stringify({ type: 'agent:hello', deviceId: os.hostname(), mode: localPermissions().mode, workspace: cfg.workspace }));
  });
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'ping') { try { ws.send(JSON.stringify({ type: 'pong' })); } catch { /* ignore */ } return; }
    if (msg.type === 'tool:exec') {
      const impl = TOOL_IMPL[msg.name];
      if (!impl) {
        safeSend({ type: 'tool:result', id: msg.id, error: `未知本地工具：${msg.name}` });
        return;
      }
      try {
        const r = await impl(msg.args || {});
        safeSend({ type: 'tool:result', id: msg.id, result: r.result, error: r.error });
      } catch (err) {
        safeSend({ type: 'tool:result', id: msg.id, error: `代理执行异常：${err.message}` });
      }
    }
  });
  ws.on('close', () => {
    console.log('[LocalAgent] 连接断开，' + (reconnectDelay / 1000) + 's 后重连…');
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT);
  });
  ws.on('error', (err) => {
    console.error('[LocalAgent] 连接错误：', err.message);
  });
}

function safeSend(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
  }
}

// 心跳
setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN) safeSend({ type: 'ping' });
}, 30000);

connect();

process.on('SIGINT', () => { try { ws && ws.close(); } catch { /* ignore */ } process.exit(0); });
