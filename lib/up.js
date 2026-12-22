/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// hesi up — 统一启动入口（Phase 1「便利」）
//
// 痛点：主服务（server.js，4264）和知识库桥（kb-bridge/bin/kb-server.js，8900）
// 是两个独立进程。此前用户必须开两个终端、按正确顺序手动起，起漏了就只看到
// 一个空白页面。`hesi up` 把它们合成一条命令：
//   - 一次拉起、日志带前缀汇聚到同一个终端
//   - Ctrl+C 一次全部干净退出
//   - 任一子进程异常退出，另一个也随之收敛，不留孤儿
//
// 纯 Node 内置模块，无依赖。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { ensureKbBridgeToken } = require('./kb-bridge-token');

const ROOT = path.join(__dirname, '..');

/** 端口是否空闲：true=空闲，false=已被占用。 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(1000);
    sock.on('connect', () => { sock.destroy(); resolve(false); });
    sock.on('error', () => resolve(true));
    sock.on('timeout', () => { sock.destroy(); resolve(true); });
    sock.connect(port, '127.0.0.1');
  });
}

/** kb-bridge 是否装了至少一个知识包（决定"值不值得起"）。 */
function countKbPacks() {
  const packsDir = path.join(ROOT, 'kb-bridge', 'packs');
  try {
    return fs.readdirSync(packsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(packsDir, d.name, 'pack.json')))
      .length;
  } catch {
    return 0;
  }
}

/** 逐行加前缀转发，避免两个子进程的输出互相撕碎。 */
function pipePrefixed(stream, prefix, out) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) out.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => { if (buf) out.write(`${prefix} ${buf}\n`); });
}

function launch(name, prefix, scriptPath, env) {
  const child = spawn(process.execPath, [scriptPath], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  pipePrefixed(child.stdout, prefix, process.stdout);
  pipePrefixed(child.stderr, prefix, process.stderr);
  child._hesiName = name;
  return child;
}

/**
 * 启动 Hesi（+ 可选知识库桥）。
 * @param {{ kb?: boolean, args?: string[] }} [opts]
 * @returns {{ children: object[], shutdown: (code?: number) => void }}
 */
function up(opts = {}) {
  const wantKb = opts.kb !== false; // 默认随主服务一起拉起；仅 opts.kb===false（--no-kb）时跳过
  // 知识库桥鉴权 token：与 tray 共享同一份（首启生成落盘），保证服务端校验与
  // 内置 kb_search 工具带的是同一个 token（见审计 N1）。
  const token = wantKb ? ensureKbBridgeToken() : '';
  const baseEnv = token ? { KB_BRIDGE_TOKEN: token } : {};
  const children = [];
  let shuttingDown = false;

  const onChildExit = (c) => (code, signal) => {
    if (shuttingDown) return;
    process.stdout.write(`[hesi] 子进程 ${c._hesiName} 退出（code=${code}, signal=${signal || '-'}），正在收敛其余进程…\n`);
    shutdown(code === null ? 1 : code);
  };

  const shutdown = (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const c of children) {
      try { if (c.exitCode === null && c.signalCode === null) c.kill('SIGTERM'); }
      catch { /* 已经死了就算了 */ }
    }
    // 给子进程 3 秒优雅退出的时间，超时强杀，避免终端挂住。
    const t = setTimeout(() => {
      for (const c of children) { try { c.kill('SIGKILL'); } catch { /* ignore */ } }
      process.exit(typeof code === 'number' ? code : 0);
    }, 3000);
    t.unref();
    if (typeof code === 'number') process.exitCode = code;
  };

  const server = launch('server', '[hesi]', path.join(ROOT, 'server.js'), baseEnv);
  server.on('exit', onChildExit(server));
  children.push(server);

  if (wantKb) {
    const kbScript = path.join(ROOT, 'kb-bridge', 'bin', 'kb-server.js');
    if (fs.existsSync(kbScript)) {
      // 探测 8900：已被占用（可能已在运行，或 tray 已拉起）时跳过，避免双路径冲突与静默失败。
      isPortFree(8900).then((free) => {
        if (!free) {
          process.stdout.write('[hesi] 端口 8900 已被占用，跳过知识库桥（可能已在运行）\n');
          return;
        }
        const kb = launch('kb-bridge', '[kb]  ', kbScript, baseEnv);
        kb.on('exit', onChildExit(kb));
        children.push(kb);
        process.stdout.write('[hesi] 知识库桥已启动：http://127.0.0.1:8900（已启用随机 token 鉴权）\n');
      });
    } else {
      process.stdout.write('[hesi] 未找到 kb-bridge/bin/kb-server.js，跳过知识库桥\n');
    }
  } else if (countKbPacks() > 0) {
    process.stdout.write(
      `[hesi] 已用 --no-kb 跳过知识库桥（检测到 ${countKbPacks()} 个知识包）\n`,
    );
  }

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => shutdown(0));
  }
  // Windows 上 TerminateProcess 不会走信号处理器；'exit' 是最后一道防线，
  // 尽力避免父进程没了、server/kb 变成孤儿进程继续占着端口。
  process.on('exit', () => {
    for (const c of children) { try { c.kill(); } catch { /* ignore */ } }
  });

  return { children, shutdown };
}

module.exports = { up, countKbPacks };
