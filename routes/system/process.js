/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// System Route — process inspection & control
//
// GET  /api/system/process-stats   — CPU/MEM per running PTY process
// GET  /api/system/process-detail  — on-demand detail for a single PID
// POST /api/system/kill-process     — terminate a PID (SIGTERM/SIGKILL or taskkill)
//
// Shared state/helpers come from ./monitoring (imported by reference so
// mutations stay visible across modules).
// ============================================================
const express = require('express');
const { exec } = require('child_process');
const { promisify } = require('util');
const { can } = require('../../lib/auth/rbac');
const execAsync = promisify(exec);
// Phase8 (P2 卫生)：错误详情脱敏落日志、响应泛化（保持 success:false 结构）
const { redactSensitive } = require('../../lib/auth/session');
const {
  isWin,
  _procStatsCache,
  _cpuState,
} = require('./monitoring');

/**
 * Create the process-inspection sub-router.
 * @param {Map<WebSocket, Map<string, {pty: object, cliId: string, name: string}>>} activePTYs
 * @returns {import('express').Router}
 */
function createProcessRouter(activePTYs) {
  const router = express.Router();

  // ── GET /api/system/process-stats ──────────────────────
  // Optimized: single async exec per platform (batch query all PIDs)
  router.get('/system/process-stats', async (req, res) => {
    // ── Cache check: return cached response if within 500ms ──
    const now = Date.now();
    if (_procStatsCache.response && (now - _procStatsCache.ts) < _procStatsCache.TTL) {
      // Return cached response with fresh timestamp (don't mutate cached object)
      return res.json(Object.assign({}, _procStatsCache.response, { ts: now }));
    }

    // ── Step 1: Collect all PIDs and their tab metadata ──
    /** @type {Array<{tabId: string, cliId: string, name: string, pid: number}>} */
    const pids = [];
    for (const [, tabs] of activePTYs) {
      for (const [tabId, tab] of tabs) {
        const pty = tab.pty;
        if (!pty || typeof pty.pid !== 'number') continue;
        pids.push({
          tabId,
          cliId: tab.cliId || '',
          name: tab.name || tab.cliId || 'Unknown',
          pid: pty.pid,
        });
      }
    }

    if (pids.length === 0) {
      return res.json({ success: true, processes: [], total: 0, ts: Date.now() });
    }

    // ── Step 2: Batch query all PIDs in a single async exec ──
    /** @type {Map<number, {cpu: number, memKB: number}>} */
    const statsMap = new Map();

    // Track the set of PIDs we found for history cleanup
    const foundPids = new Set();

    try {
      if (isWin) {
        // Windows: single tasklist returns ALL processes, filter by PID locally
        try {
          const { stdout } = await execAsync('tasklist /FO CSV /NH', { timeout: 2000, windowsHide: true });
          const lines = stdout.trim().split(/\r?\n/);
          const pidSet = new Set(pids.map(p => p.pid));
          for (let i = 0; i < lines.length; i++) {
            const parts = lines[i].split('","');
            if (parts.length >= 5) {
              const pid = parseInt(parts[1].replace(/"/g, ''), 10);
              if (pidSet.has(pid)) {
                const memStr = parts[4].replace(/[,"\r\n\s"]/g, '');
                const memKB = parseInt(memStr, 10) || 0;
                statsMap.set(pid, { cpu: 0, memKB });
                foundPids.add(pid);
                pidSet.delete(pid);
              }
            }
          }          } catch (_e) {
            console.warn('[System] tasklist query failed:', _e.message);
          }
      } else {
        // Linux/Mac: ps accepts comma-separated PIDs in a single call
        const pidList = pids.map(p => p.pid).join(',');
        try {
          const { stdout } = await execAsync(
            `ps -p ${pidList} -o pid,%cpu,rss --no-headers 2>/dev/null`,
            { timeout: 2000 }
          );
          const lines = stdout.trim().split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed) continue;
            const parts = trimmed.split(/\s+/);
            if (parts.length >= 3) {
              const pid = parseInt(parts[0], 10);
              const cpu = parseFloat(parts[1]) || 0;
              const memKB = parseInt(parts[2], 10) || 0;
              statsMap.set(pid, { cpu, memKB });
              foundPids.add(pid);
            }
          }          } catch (_e) {
            console.warn('[System] ps query failed:', _e.message);
          }
      }
    } catch (e) {
      console.warn('[System] Batch process query failed:', e.message);
    }

    // ── Step 2b: Clean up stale CPU history entries ──
    // Remove history for PIDs no longer in the active set to prevent memory leak
    for (const pid of _cpuState._history.keys()) {
      if (!foundPids.has(pid)) {
        _cpuState._history.delete(pid);
      }
    }

    // ── Step 3: Build response ──
    const processes = pids.map(p => {
      const stat = statsMap.get(p.pid);
      const alive = !!stat;
      const cpu = stat ? stat.cpu : 0;
      const memKB = stat ? stat.memKB : 0;
      return {
        tabId: p.tabId,
        cliId: p.cliId,
        name: p.name,
        pid: p.pid,
        cpu: parseFloat(cpu.toFixed(1)),
        memKB,
        memMB: Math.round(memKB / 1024),
        alive,
      };
    });

    const response = {
      success: true,
      processes,
      total: processes.length,
      ts: now,
    };

    // Cache the response
    _procStatsCache.response = response;
    _procStatsCache.ts = now;

    res.json(response);
  });

  // ── GET /api/system/process-detail?pid=NNNN ───────────-
  // On-demand detail for a single process (threads, handles, CPU time)
  router.get('/system/process-detail', async (req, res) => {
    const pid = parseInt(req.query.pid, 10);
    if (!pid || isNaN(pid)) {
      return res.json({ success: false, error: 'Missing or invalid pid' });
    }

    // 2026-08-14 安全修复：与 kill-process 的 M5 修复对齐——process-detail 返回
    // `ps -p <pid> -o args`（任意进程命令行，可能含密钥/敏感参数），此前任何持
    // metrics:read 的角色（viewer 也有）都能探测任意 PID。仅允许查询调用者本人
    // PTY 会话的 pid；admin / 内部调用不受限。
    const callerId = req.user && req.user.id;
    // S3-1：metrics:read-all（admin/leader）才可查任意 PID；viewer/user 仅本人 PTY
    const allowAll = can((req.user && req.user.role) || 'guest', 'metrics:read-all') || callerId === 'internal';
    if (!allowAll) {
      let owned = false;
      for (const [ws, tabs] of activePTYs) {
        const owner = ws && ws._userId;
        if (owner !== callerId) continue;
        for (const [, tab] of tabs) {
          if (tab && tab.pty && tab.pty.pid === pid) { owned = true; break; }
        }
        if (owned) break;
      }
      if (!owned) {
        return res.json({ success: false, error: '无权查看该进程：仅可查看本人创建的 PTY 进程' });
      }
    }

    const detail = { pid, threads: 0, handles: 0, cpuTime: '', cmdLine: '' };

    try {
      if (isWin) {
        // Windows: use tasklist for basic info, skip wmic (the per-poll path is async)
        // CPU time from tasklist
        try {
          const { stdout: taskOut } = await execAsync(
            `tasklist /FI "PID eq ${pid}" /FO CSV /NH`,
            { timeout: 1500, windowsHide: true }
          );
          const parts = taskOut.trim().split('","');
          if (parts.length >= 5) {
            detail.imageName = parts[0].replace(/"/g, '').trim();
            detail.cpuTime = 'N/A'; // tasklist without /v doesn't include CPU time
          }
        } catch (e) {
          console.warn('[System] Tasklist process detail query failed:', e.message);
        }
      } else {
        // Linux/Mac: detailed ps output
        const { stdout: out } = await execAsync(
          `ps -p ${pid} -o pid,%cpu,rss,time,nlwp,args 2>/dev/null`,
          { timeout: 2000 }
        );
        const lines = out.trim().split(/\r?\n/);
        // Skip header row
        for (let i = 1; i < lines.length; i++) {
          const trimmed = lines[i].trim();
          if (!trimmed) continue;
          const parts = trimmed.split(/\s+/);
          if (parts.length >= 6) {
            detail.cpu = parseFloat(parts[1]) || 0;
            detail.rss = parseInt(parts[2], 10) || 0;
            detail.cpuTime = parts[3] || '';
            detail.threads = parseInt(parts[4], 10) || 0;
            detail.cmdLine = parts.slice(5).join(' ');
          }
        }
        // Handle count: On Linux, read from /proc/PID/status
        try {
          const { stdout: statusOut } = await execAsync(
            `grep -E "^(Threads|FDSize):" /proc/${pid}/status 2>/dev/null | cut -d: -f2`,
            { timeout: 1000 }
          );
          const lines = statusOut.trim().split(/\r?\n/);
          if (lines.length >= 1) {
            detail.handles = parseInt(lines[1] || lines[0], 10) || 0;
          }
        } catch (e) {
          console.warn('[System] /proc status read failed:', e.message);
        }
      }
    } catch (e) {
      console.error(`[error] GET ${redactSensitive(req.originalUrl || '')} → 500: ${redactSensitive(String(e && e.message))}`);
      return res.json({ success: false, error: 'Internal server error' });
    }

    res.json({ success: true, detail });
  });

  // ── POST /api/system/kill-process ──────────────────────
  // Send SIGTERM (Linux/Mac) or taskkill (Windows) to a PID
  router.post('/system/kill-process', async (req, res) => {
    const pid = parseInt(req.body?.pid, 10);
    if (!pid || isNaN(pid)) {
      return res.json({ success: false, message: 'Missing or invalid pid' });
    }

    // M5 修复（kill-process 任意 PID）：仅允许终止调用者本人创建的 PTY 进程，
    // admin（含本进程内部调用，id='internal'）不受限。防止任意登录用户杀掉系统
    // 进程或他人的 PTY 会话。PTY 进程映射记录在 activePTYs（Map<ws, Map<tabId, tab>>），
    // 每个 ws 的 _userId 即其所有者。
    const callerId = req.user && req.user.id;
    // S3-1：metrics:read-all（admin/leader）才可查任意 PID；viewer/user 仅本人 PTY
    const allowAll = can((req.user && req.user.role) || 'guest', 'metrics:read-all') || callerId === 'internal';
    if (!allowAll) {
      const allowedPids = new Set();
      for (const [ws, tabs] of activePTYs) {
        const owner = ws && ws._userId;
        if (owner !== callerId) continue;
        for (const [, tab] of tabs) {
          if (tab && tab.pty && typeof tab.pty.pid === 'number') allowedPids.add(tab.pty.pid);
        }
      }
      if (!allowedPids.has(pid)) {
        return res.json({ success: false, message: '无权终止该进程：仅可终止本人创建的 PTY 进程' });
      }
    }

    try {
      if (isWin) {
        // Windows: taskkill /F sends forceful termination (SIGTERM analog)
        await execAsync(`taskkill /PID ${pid} /T /F`, { timeout: 2000, windowsHide: true });
        res.json({ success: true, message: `进程 ${pid} 已终止`, signal: 'taskkill /F' });
      } else {
        // Linux/Mac: send SIGTERM first, then verify the process is actually gone.
        // NOTE: `kill -15` returns 0 as soon as the signal is *delivered*, not when the
        // process has *exited*. SIGTERM is async, so we must re-check liveness before
        // reporting success — otherwise a hung/ignoring process would be reported as killed.
        try {
          await execAsync(`kill -15 ${pid} 2>/dev/null`, { timeout: 1000 });
        } catch (e) {
          // kill -15 failed (e.g. permission / no such process) — fall through to the
          // liveness check below; if already dead it'll be caught there.
        }
        // Give the process a moment to exit, then probe liveness with `kill -0`.
        const alive = async (p) => {
          try {
            await execAsync(`kill -0 ${p} 2>/dev/null`, { timeout: 1000 });
            return true; // still exists
          } catch (e) {
            return false; // gone (or no permission — treat as gone)
          }
        };
        let dead = !(await alive(pid));
        if (!dead) {
          // Graceful shot missed — escalate to SIGKILL and re-verify.
          try { await execAsync(`kill -9 ${pid} 2>/dev/null`, { timeout: 1000 }); } catch (e) { /* ignore */ }
          dead = !(await alive(pid));
        }
        if (dead) {
          res.json({ success: true, message: `进程 ${pid} 已终止`, signal: 'SIGTERM/SIGKILL' });
        } else {
          res.json({ success: false, message: `进程 ${pid} 仍存活，终止失败（可能权限不足或受保护）`, signal: null });
        }
      }
    } catch (e) {
      // Various exit codes & messages indicate process not found / already dead:
      //   Linux kill:   code=1, stderr="No such process"
      //   Windows taskkill: code=128, stderr="not found" / "没有找到"
      // execAsync (promisify exec) rejects with `code`/`signal`/`stderr`; we also
      // accept execSync's `status` for backward compatibility.
      const code = e && (e.code ?? e.status);
      const stderr = (e && (e.stderr || '')) || '';
      const msg = (e && e.message) || '';
      const isNotFound = code === 1 || code === 128
        || msg.includes('not found') || msg.includes('No such process') || msg.includes('没有找到')
        || stderr.includes('not found') || stderr.includes('No such process') || stderr.includes('没有找到');
      res.json({
        success: isNotFound ? true : false,  // "already dead" is still success
        message: isNotFound ? `进程 ${pid} 已不存在` : `终止失败: ${msg}`,
        signal: null,
      });
    }
  });

  return router;
}

module.exports = { createProcessRouter };
