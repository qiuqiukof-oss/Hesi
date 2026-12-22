/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// WebSocket + PTY Manager — per-client isolated terminal sessions
//
// Orchestrates terminal tabs, agent sessions, and workflow execution.
// Heavy lifting delegated to ws/ modules; message dispatch lives in
// ws/message-dispatch.js so this file stays focused on connection lifecycle.
// ============================================================
const { WebSocketServer, WebSocket } = require('ws');
const config = require('./lib/config');
const localAgentRegistry = require('./lib/local-agent-registry');
const { NON_LINEAR_PROGS } = require('./lib/shared-cli-bridge');

// ── WebSocket message rate limiter ──
// Per-IP fixed window: 500 messages / 30s window (loopback IPs are exempt).
// A fixed window (not a sliding window that refreshes on every hit) guarantees
// that a steady low-rate abuser is still throttled once the window fills.
const wsMessageCount = new Map();
function isLocalIP(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost' || ip === 'unknown';
}
function checkWSRateLimit(ip) {
  if (isLocalIP(ip)) return true;
  const now = Date.now();
  const WINDOW_MS = 30000;
  const MAX_MSGS = 500;
  const entry = wsMessageCount.get(ip);
  if (!entry || now - entry.windowStart > WINDOW_MS) {
    wsMessageCount.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  entry.count++;
  if (entry.count > MAX_MSGS) {
    return false;
  }
  return true;
}

// Periodic cleanup to prevent memory leak from stale IP entries
setInterval(() => {
  const now = Date.now();
  const WINDOW_MS = 30000;
  // 上界保护：攻击者可短时间注入大量不同 IP 条目，超限整体清空（限流窗口重建即可）
  if (wsMessageCount.size > 10000) {
    wsMessageCount.clear();
    return;
  }
  for (const [ip, entry] of wsMessageCount) {
    if (now - entry.windowStart > WINDOW_MS * 2) {
      wsMessageCount.delete(ip);
    }
  }
}, 60000).unref();

// node-pty is a native addon that may be missing in some environments.
// Guard the require so the WS server still starts; terminal/agent features
// degrade gracefully (createPTY returns a clear error instead of crashing).
let pty = null;
try {
  pty = require('node-pty');
} catch (e) {
  console.warn('[PTY] node-pty native addon not built — terminal/agent features disabled. Run `npm rebuild node-pty` and restart.');
}

const {  resolveCommand, resolveCliExecutable, isWin } = require('./cli-discovery');
const { createHeadlessPTY } = require('./ws/pty');
const { getAgentCommand, lookupCommand } = require('./ws/agent-utils');
const { createAgentSessionManager } = require('./ws/agent');
const { createOrchestrator } = require('./ws/orchestrator');
const { createContextStore } = require('./ws/context-store');
const { createPTYPolicy } = require('./ws/pty-policy');
const {  createDigitalEmployeeTeam } = require('./ws/digital-employee');
const { agentPool } = require('./routes/ai-tools/agent-pool');
const { filterSensitiveEnv } = require('./lib/env-filter');
const { resolveAgentCwd } = require('./lib/workspace');
const { buildAgentDenyConfig } = require('./lib/agent-sandbox');
const { wsAllowed } = require('./lib/access-auth');
const { dispatchWSMessage } = require('./ws/message-dispatch');
const session = require('./lib/auth/session');
const accounts = require('./lib/auth/accounts');
const rbac = require('./lib/auth/rbac');
const { getExposure, isLoopbackRequest } = require('./lib/exposure');
const channelPolicy = require('./lib/channel-policy');
const { MeshHub } = require('./lib/mesh/hub');

/**
 * Set up the WebSocket server with PTY management.
 *
 * @param {http.Server} server  — the HTTP server to attach to
 * @param {object}      [opts]
 * @param {number}      [opts.port]  — used for CLI_BRIDGE_URL env var (默认 4264，见 lib/port)
 * @returns {{ wss: WebSocketServer, activePTYs: Map, close: Function }}
 */
/**
 * Create the shared WebSocket/PTY manager. State only — not bound to any HTTP
 * server yet. Call `manager.attach(httpServer)` to wire it to one or more HTTP
 * servers (e.g. a dual loopback bind on 127.0.0.1 + ::1). Sharing one manager
 * across servers keeps terminal/agent/workflow state unified.
 *
 * @param {object} [opts]
 * @param {number} [opts.port]  — used for CLI_BRIDGE_URL env var (默认 4264，见 lib/port)
 * @returns {WSManager}
 */
function createWSManager({ port = require('./lib/port').getPort() } = {}) {
  // One or more WebSocketServer instances (one per bound HTTP server).
  /** @type {Array<import('ws').WebSocketServer>} */
  const wssList = [];
  /** @type {import('ws').WebSocketServer|null} */ let _wssMain = null;

  // ── WS 连接护栏（wave2 C3）：全局 + per-user 连接数，超阈值优雅拒绝（1013）──
  // 派生统计：liveConns 为全部存活连接；connsByUser 为已鉴权连接的 per-user 分桶。
  const liveConns = new Set();
  const connsByUser = new Map(); // userId -> Set<ws>

  // ── Terminal tab state (managed locally, tightly coupled to WS) ──
  /** Map<WebSocket, Map<tabId, { pty, cliId, name, outputBuffer, ws, timer, _orphaned }>> */
  const activePTYs = new Map();

  // ── Orphaned terminal tabs: client disconnected but PTY kept alive so the
  //    terminal can be re-attached on reconnect. Prevents a running interactive
  //    CLI (e.g. opencodecli) from vanishing on a transient WebSocket drop. ──
  /** Map<tabId, { pty, cliId, name, outputBuffer, ws, timer, _orphaned }> */
  const orphanedTabs = new Map();
  const TAB_RECONNECT_GRACE_MS = 60_000;

  // 注：原有的 `counters = { tabId: 0 }` 顺序计数器已随 P0-1 移除 ——
  // tabId 改用 crypto.randomUUID()，不可枚举，无需全局自增状态。

  // ── Shared Context Store (cross-agent memory) ──
  const contextStore = createContextStore();

  // ── PTY Policy (MCP policy engine bridge to WS layer) ──
  const ptyPolicy = createPTYPolicy();

  // ── Mesh 中继 Hub（去中心化通讯，P1：单实例内多浏览器端成网）──
  const meshHub = new MeshHub();
  meshHub.init().catch((e) => console.warn('[mesh] init failed:', e && e.message));

  // ── 工作区实时同步 Hub（P4）：仅中继 wsync: 类型，不触碰 agent/terminal 调度 ──
  const { WorkspaceHub } = require('./lib/workspace-sync');
  const workspaceHub = new WorkspaceHub();

  // ── Delegated sub-systems ──
  const agentManager = createAgentSessionManager({ createHeadlessPTY, resolveCommand, contextStore });
  const workflowEngine = createOrchestrator({ createHeadlessPTY, getAgentCommand, lookupCommand, contextStore });

  // ── Digital Employee Team ──
  // Wire the shared agentPool + broadcast so dispatched tasks actually execute
  // (roundtable real execution) and stream cleaned output to every client.
  // `broadcast` is a hoisted function declaration below, so referencing it here
  // (before its textual definition) is safe — we only capture the reference.
  const digitalEmployeeTeam = createDigitalEmployeeTeam({
    contextStore, agentManager, agentPool, broadcast, broadcastTo,
  });

  /**
   * Kill a specific tab's PTY for a client.
   */
  function killTab(ws, tabId) {
    const tabs = activePTYs.get(ws);
    if (!tabs) return;
    const tab = tabs.get(tabId);
    if (tab) {
      try { tab.pty.kill(); } catch (e) { /* PTY already dead — expected during cleanup; race between close events is harmless */ }
      tabs.delete(tabId);
      if (tabs.size === 0) activePTYs.delete(ws);
    }
  }

  /**
   * Kill all tabs for a client.
   */
  function killAllTabs(ws) {
    const tabs = activePTYs.get(ws);
    if (!tabs) return;
    for (const [, tab] of tabs) {
      try { tab.pty.kill(); } catch (e) { /* PTY already dead — non-critical best-effort cleanup; process may have exited already */ }
    }
    activePTYs.delete(ws);
  }

  /**
   * Move a terminal tab into the orphaned state: keep its PTY alive but detach
   * it from the (now-closed) WebSocket, and schedule a grace-period reaping.
   * If the client reconnects and re-launches the same tabId within the grace
   * window, the tab is re-attached to the live PTY instead of being killed.
   */
  function orphanTab(ws, tabId, tab) {
    tab.ws = null;
    tab._orphaned = true;
    // P0-1: 记录 owner，供重挂时校验（防跨用户劫持）
    tab.ownerId = ws._userId || null;
    tab.outputBuffer = ''; // restart gap buffer; only post-disconnect output is replayed
    tab.timer = setTimeout(() => {
      // Grace expired without a reconnect — reap the PTY
      try { tab.pty.kill(); } catch (e) { /* already dead — reaping is best-effort */ }
      orphanedTabs.delete(tabId);
    }, TAB_RECONNECT_GRACE_MS);
    orphanedTabs.set(tabId, tab);
  }

  /**
   * Create a PTY for the given registry entry and client.
   * Checks command policy before spawning.
   */
  function createPTY(cliEntry, ws, cols, rows, tabId, tab) {
    // ── Policy check ──
    const policyCheck = ptyPolicy.checkCLIEntry(cliEntry);
    if (!policyCheck.allowed) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'error',
          message: `Policy denied: ${policyCheck.reason}`,
        }));
      }
      return null;
    }

    // ── L2 破坏性命令（非 admin 交互终端）：与 agent:launch / workflow 通道同强度 ──
    // checkCLIEntry 走默认档（受 .cli-q-policy.json mode 影响，permissive 会放行）；
    // 这里对非 admin 强制 destructiveOnly 档，拦 rm -rf / systemctl / git push 等。
    if (ws && ws._role !== 'admin') {
      const fullCmd = [cliEntry.name, ...(cliEntry.args || [])].join(' ');
      const blockCheck = ptyPolicy.checkAgentCommand(fullCmd);
      if (!blockCheck.allowed) {
        try {
          require('./lib/audit').agentModifyAttempt({
            user: ws._user || ws._userId || 'anonymous', session: ws._sessionId || 'unknown',
            command: fullCmd, reason: blockCheck.reason, channel: 'createPTY',
          });
        } catch { /* audit must never break */ }
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', message: `Policy denied: ${blockCheck.reason}` }));
        }
        return null;
      }
    }

    // 非 admin 交互式终端：白名单模式（替换原 §5 A+ 全禁）。
    // 仅允许启动标记了 nonAdmin:true 的 CLI；其余护栏（checkCLIEntry 命令策略
    // + resolveAgentCwd 沙箱 + 审计）已在上方/下方生效。HESI_ALLOW_INTERACTIVE_TERMINAL
    // 仍可作全开覆盖（运维/本机场景）。ws 缺失时按非 admin 处理（fail-closed）。
    const _interactiveRole = (ws && ws._role) || 'guest';
    if (_interactiveRole !== 'admin' && !process.env.HESI_ALLOW_INTERACTIVE_TERMINAL) {
      if (!cliEntry || !cliEntry.nonAdmin) {
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'error',
            message: '该 CLI 不在对非管理员开放的白名单内（请联系管理员开放）',
          }));
        }
        return null;
      }
    }

    // ── Audit: record the command execution on the unified audit bus (A2) ──
    // Never let audit break the terminal — wrap in try/catch.
    try {
      const audit = require('./lib/audit');
      const cwd = typeof cliEntry.cwd === 'string'
        ? cliEntry.cwd
        : (process.env.HOME || process.env.USERPROFILE || '');
      audit.ptyCommand({
        user: (ws && ws._user) || 'anonymous',
        session: tabId || (ws && ws._sessionId) || 'unknown',
        cwd,
        cmd: [cliEntry.name, ...(cliEntry.args || [])].join(' '),
        policyResult: 'allowed',
      });
    } catch (e) { /* audit must never break the terminal */ }

    if (!pty) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'error',
          message: 'Terminal unavailable: node-pty native addon is not built. Run `npm rebuild node-pty` and restart the server.',
        }));
      }
      return null;
    }

    // Resolve to an absolute, runnable executable. Self-heals against stale
    // cached paths (e.g. registry copied from another machine) by falling
    // back to PATH resolution of the command name.
    const cmd = resolveCliExecutable(cliEntry);
    if (!cmd) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'error',
          message: `Cannot resolve command "${cliEntry.name}" — not found in PATH`,
        }));
      }
      return null;
    }
    const args = cliEntry.args || [];

    // Filter process.env to avoid leaking secrets
    const safeEnv = filterSensitiveEnv(process.env);

    const shellOpts = {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      // §3.1 cwd 收敛：非 admin 的交互式终端落本人沙箱（洞1 修复）；admin 保留全局工作区。
      // 收口到 lib/workspace#resolveAgentCwd（执行面收敛单一事实源）。
      cwd: resolveAgentCwd({ role: ws && ws._role, userId: ws && ws._userId }),
      env: {
        ...safeEnv,
        TERM: 'xterm-256color',
        TERMINAL_PROGRAM: 'Universal-CLI-Bridge',
        CLI_BRIDGE_URL: `http://localhost:${port}`,
      },
    };

    if (isWin) {
      shellOpts.useConpty = true;
    }

    // 启动即注入 deny 配置（非 admin）——补齐交互终端通道。
    // 原 §5 A+ 全禁时该通道对非 admin 不可达，无需注入；白名单闸放开后必须同步注入，
    // 否则 opencode 等 agent 无 deny 约束，其权限引擎可自由读写服务器全局。
    // opencode/claude/codex 从 cwd（本人沙箱）自动加载各自 deny 配置；
    // aider 等无原生适配返回 null，不影响启动（仍受 cwd 收敛 + checkCLIEntry 约束）。
    if (ws && ws._role !== 'admin' && ws._userId && ws._userId !== 'system' && ws._userId !== 'local') {
      const _denyTier = ws._isLoopbackOwner ? 'open' : undefined;
      try { buildAgentDenyConfig(cliEntry, ws._userId, shellOpts.cwd, _denyTier); } catch (e) { /* 注入失败不阻断启动 */ }
    }

    let p;
    try {
      p = pty.spawn(cmd, args, shellOpts);
    } catch (err) {
      if (isWin && shellOpts.useConpty !== false) {
        shellOpts.useConpty = false;
        try {
          p = pty.spawn(cmd, args, shellOpts);
        } catch (err2) {
          if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: 'error',
              message: `Failed to spawn "${cmd}": ${err2.message}`,
            }));
          }
          return null;
        }
      } else {
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'error',
            message: `Failed to spawn "${cmd}": ${err.message}`,
          }));
        }
        return null;
      }
    }

    if (p) {
      // ── Hesigit 黑匣子：记录终端命令执行（失败也不影响终端）──
      try {
        const _hg = require('./lib/hesigit/logger');
        p._hesigitCmdId = _hg.log('terminal.command', {
          cwd: shellOpts.cwd,
          cmd: [cmd, ...args].join(' '),
          name: cliEntry.name,
        }, { taskId: tabId, actor: 'user' });
      } catch (_e) { /* flight recorder must never break terminal */ }
    }

    const ptyStartTime = Date.now();

    p.onData((data) => {
      // 常驻环形缓冲：活跃与 orphan 态都累积（capped 200KB），供「邀请 AI 协作」
      // 的 session_collab 读取最近窗口（shared-cli-ai-collab.md）。原始逻辑仅
      // orphan 时缓冲以避免重放重复；现统一收集，活跃态也保留尾部，AI 只读尾部不读全量。
      const MAX_TAB_BUFFER = 200 * 1024;
      tab.outputBuffer = (tab.outputBuffer + data).slice(-MAX_TAB_BUFFER);
      if (tab.ws && tab.ws.readyState === 1) {
        tab.ws.send(JSON.stringify({ type: 'output', data, tabId }));
      }
    });

    p.onExit(({ exitCode, signal }) => {
      p.exitCode = exitCode;
      // Detach from whichever map holds this tab (active or orphaned)
      const tabs = activePTYs.get(tab.ws);
      if (tabs && tabs.get(tabId)) {
        tabs.delete(tabId);
        if (tabs.size === 0) activePTYs.delete(tab.ws);
      }
      const orphan = orphanedTabs.get(tabId);
      if (orphan) {
        if (orphan.timer) clearTimeout(orphan.timer);
        orphanedTabs.delete(tabId);
      }

      const duration = Date.now() - ptyStartTime;
      // ── Hesigit 黑匣子：记录终端退出（含异常退出标记）──
      try {
        const _hg = require('./lib/hesigit/logger');
        _hg.log('terminal.exit', {
          exitCode: exitCode == null ? null : exitCode,
          signal: signal || null,
          durationMs: duration,
          isError: exitCode !== 0 && exitCode !== null,
        }, { taskId: tabId, actor: 'user', parentId: (p && p._hesigitCmdId) || null });
      } catch (_e) { /* flight recorder must never break terminal */ }
      const commandDuration = Math.round(duration / 1000);

      if (tab.ws && tab.ws.readyState === 1) {
        tab.ws.send(JSON.stringify({
          type: 'exit',
          code: exitCode,
          signal,
          tabId,
          duration: commandDuration,
          cli: tab.cliId,
        }));

        const isLongRunning = commandDuration >= 5;
        const isErrorExit = exitCode !== 0 && exitCode !== null;
        if (isLongRunning || isErrorExit) {
          tab.ws.send(JSON.stringify({
            type: 'command:complete',
            tabId,
            exitCode,
            duration: commandDuration,
            cliName: tab.name,
            isLongRunning,
            isError: isErrorExit,
          }));
        }
      }
    });

    return p;
  }

  /**
   * Broadcast a message to all connected WebSocket clients.
   * @param {object|string} data — JSON-serializable object or string to send
   */
  function broadcast(data) {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    for (const wss of wssList) {
      wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      });
    }
  }

  /**
   * 定向广播：仅发给指定 userId 的客户端，以及所有 admin 客户端。
   * 用于数字员工任务事件（de:task-*）的按 owner 隔离，避免跨用户泄露任务输出。
   */
  function broadcastTo(userId, data) {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    for (const wss of wssList) {
      wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN &&
            (client._userId === userId || client._role === 'admin')) {
          client.send(payload);
        }
      });
    }
  }

  // ── Assemble shared state for message dispatch ──
  const dispatchCtx = {
    activePTYs,
    orphanedTabs,
    ptyPolicy,
    agentManager,
    workflowEngine,
    digitalEmployeeTeam,
    contextStore,
    broadcast,
    killTab,
    killAllTabs,
    createPTY,
    meshHub,
  };

  // ──────────────────────────────────────────────
  // Connection handler
  // ──────────────────────────────────────────────
  function handleConnection(ws, req) {
    // ── 连接护栏：先登记，便于后续统一回收（含被拒连接）──
    liveConns.add(ws);
    ws.on('close', () => {
      liveConns.delete(ws);
      const uid = ws._userId;
      if (uid) {
        const set = connsByUser.get(uid);
        if (set) {
          set.delete(ws);
          if (set.size === 0) connsByUser.delete(uid);
        }
      }
    });
    // 全局连接数护栏（防 fd/内存耗尽整服崩）
    if (liveConns.size > config.HESI_WS_MAX_CONNECTIONS) {
      try { ws.close(1013, 'too-many-connections'); } catch { /* ignore */ }
      return;
    }

    // ── Access token guard (no-op when QCLI_ACCESS_TOKEN is unset) ──
    if (!wsAllowed(req)) {
      try { ws.close(4401, 'Unauthorized'); } catch { /* ignore */ }
      return;
    }

    // 解析会话身份并附加到 ws，供 message-dispatch 做角色闸。
    // 关键：携带有效 token 但账号已停用/删除/查不到 → 必须拒绝握手，
    // 绝不能静默回退为 admin（否则 严重3 离职回收 / 高4 访客越权 在 WS 通道被击穿）。
    //
    // 注意：session.extractToken 面向 Express 请求（依赖 cookie-parser 的 req.cookies），
    // WS 握手 req 是原始 http.IncomingMessage，必须自己从 headers.cookie / url query 解析。
    function extractWSToken(r) {
      const auth = r.headers && r.headers.authorization;
      if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
      const url = r.url || '';
      const qm = url.match(/[?&]session=([^&]+)/);
      if (qm) return safeDecodeURIComponent(qm[1]);
      const cookieHdr = (r.headers && r.headers.cookie) || '';
      const cm = String(cookieHdr).match(/(?:^|;\s*)hesi_session=([^;]+)/);
      return cm ? safeDecodeURIComponent(cm[1]) : '';
    }

    // P0-1 修复：WS 握手 token 来自不可信输入（query/cookie），非法百分号编码
    // （如 %zz）会让 decodeURIComponent 抛 URIError。无 try/catch 时异常冒泡到
    // upgrade 回调 → uncaughtException → 整服崩溃（低权限员工可 DoS）。
    // 统一收口：解码失败按「无 token」处理，连接随后被 4401 拒绝。
    function safeDecodeURIComponent(s) {
      try { return decodeURIComponent(s); } catch { return ''; }
    }

    let wsUser = null;
    const tok = extractWSToken(req);
    if (tok) {
      const p = session.verifyToken(tok);
      if (p) {
        // 批次A-1（审查v4 #4）：device 令牌仅供 /ws/local-agent 握手。
        // HTTP 侧 session.js 已拒 device scope，WS 侧此前漏检——设备令牌（明文存于
        // 员工本机 ~/.hesi-local/config.json）一旦泄露可连主 WS 通道获全部能力。
        const isLocalAgentPath = String(req.url || '').startsWith('/ws/local-agent');
        if (p.scope === 'device' && !isLocalAgentPath) {
          try { ws.close(4401, 'device tokens are only allowed on /ws/local-agent'); } catch { /* ignore */ }
          return;
        }
        const live = accounts.getUserById(p.sub);
        // pwdChangedAt 晚于签发时间 → 该 token 已被改密吊销，同 HTTP 侧一致拒绝
        const revoked = live && live.pwdChangedAt && p.iat < live.pwdChangedAt;
        if (live && live.active && !revoked) {
          wsUser = { id: p.sub, username: live.username || p.username, role: live.role || p.role };
        }
      }
    }
    if (!wsUser) {
      // 仅「无 token + 本机来源 + local 模式」按机主 admin 处理（零摩擦）。
      // 用 isLoopbackRequest(req) 而不是 getExposure().level：后者判的是服务绑定地址，
      // `HOST=0.0.0.0` 会被判 public，导致机主本人在服务器前也被当成外人拒绝。
      const exp = getExposure();
      if (!tok && isLoopbackRequest(req) && exp.authMode !== 'enterprise') {
        wsUser = { id: 'local', username: 'local', role: 'admin' };
      } else {
        try { ws.close(4401, 'Unauthorized'); } catch { /* ignore */ }
        return;
      }
    }
    ws._user = wsUser.username;
    // Phase 2.5：来源感知信任分层 —— 非回环来源的 admin 在握手时即降级为 user。
    // ws._role 是唯一权威角色字段，所有消费点（message-dispatch 的 ctxOwnerVisible/
    // wsCan 快路径、broadcastTo 的 admin 广播等）自动生效。
    ws._channelSource = channelPolicy.sourceOf(req);
    ws._role = channelPolicy.effectiveRoleFor(req, wsUser.role);
    ws._userId = wsUser.id || null;
    // open 档判定：回环来源 + admin + 非企业模式 → local 模式机主（可走 open 档）
    ws._isLoopbackOwner = ws._channelSource === 'loopback' && ws._role === 'admin'
      && (getExposure().authMode || 'local') !== 'enterprise';

    // ── per-user 连接数护栏（同一用户异常/恶意狂开连接时优雅拒绝）──
    if (ws._userId) {
      let set = connsByUser.get(ws._userId);
      if (!set) { set = new Set(); connsByUser.set(ws._userId, set); }
      if (set.size >= config.HESI_WS_MAX_CONNECTIONS_PER_USER) {
        try { ws.close(1013, 'too-many-connections'); } catch { /* ignore */ }
        return;
      }
      set.add(ws);
    }

    // ── 本地代理通道（C 方案）：/ws/local-agent ──
    // 独立分支：不进入普通 PTY / mesh / 工作区派发，只服务员工机薄代理的
    // 工具调用路由（出站 wss、零入站端口、NAT/防火墙友好）。
    if ((req.url || '').split('?')[0] === '/ws/local-agent') {
      attachLocalAgent(ws, req, wsUser);
      return;
    }

    console.log('[WS] Client connected');
      agentManager.initSessionMap(ws);
    activePTYs.set(ws, new Map());
    // 通讯（mesh）：只有具备 comms:read 的角色才登记为 mesh 客户端。
    // registerClient 会把连接默认加入 '#mesh' 频道，之后所有频道信封与 presence
    // （全员公钥 + 昵称）都会扇出给它 —— 访客不该出现在这条链路上。
    // 未登记的连接在 MeshHub.handleMessage 里会因取不到 client 直接 return。
    if (rbac.can(ws._role || 'guest', 'comms:read')) {
      meshHub.registerClient(ws);
    }

    // 工作区实时同步：客户端断开时清掉它的频道订阅，避免悬挂引用
    ws.on('close', () => { try { workspaceHub.removeClient(ws); } catch { /* ignore */ } });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      // 直接在此处处理 pong 以重置本连接的心跳计数器（避免跨作用域传递回调）。
      // 批次A-5（审查v4）：心跳 pong 不计入 WS 消息配额（先于 rate limit 返回）。
      if (msg?.type === 'pong') {
        onServerPong?.();
        return;
      }

      // ── Rate limit: per-connection IP check ──
      const clientIp = ws._socket?.remoteAddress || 'unknown';
      if (!checkWSRateLimit(clientIp)) {
        ws.send(JSON.stringify({ type: 'error', message: 'Rate limit exceeded (max 500 msg/30s), please slow down' }));
        return;
      }

      // ── 工作区实时同步：wsync: 前缀的消息走独立 Hub，不进入 agent/terminal 调度 ──
      if (msg?.type && typeof msg.type === 'string' && msg.type.startsWith('wsync:')) {
        try { workspaceHub.handle(ws, msg); } catch (err) {
          console.error('[wsync] handle error:', err?.message);
        }
        return;
      }

      try {
        dispatchWSMessage(dispatchCtx, ws, msg);
      } catch (err) {
        // A single malformed/buggy message must NOT bubble up to
        // process.on('uncaughtException') and crash the whole server
        // (which would drop EVERY terminal at once). Log and notify instead.
        console.error('[WS] Error handling message type', msg.type, '—', err?.message);
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'error', message: `Internal error handling message: ${  err?.message || 'unknown'}` }));
          }
        } catch { /* ws already gone — ignore */ }
      }
    });

    // ── Server-side heartbeat ──
    // 发送 ping 后启动一个 8s 定时器等待客户端 pong 响应
    // 若定时器到期未收到 pong 则计为一次丢失，连续 5 次丢失判定客户端异常
    let serverHbInterval = null;
    let serverPongTimer = null;
    let consecutiveMissedPongs = 0;
    let lastServerPingTime = 0;
    
    const onServerPong = () => {
      if (serverPongTimer) {
        clearTimeout(serverPongTimer);
        serverPongTimer = null;
      }
      consecutiveMissedPongs = 0;
    };
    
    const startServerHeartbeat = () => {
      if (serverHbInterval) clearInterval(serverHbInterval);
      consecutiveMissedPongs = 0;
      
      serverHbInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          lastServerPingTime = Date.now();
          ws.send(JSON.stringify({ type: 'ping', server: true, t: lastServerPingTime }));
          
          // 15s 内未收到 pong 响应则计数（放宽：8s→15s——服务端执行同步任务时
          // 事件循环可能短暂冻结，8s 太紧会误断活跃连接）
          if (serverPongTimer) clearTimeout(serverPongTimer);
          serverPongTimer = setTimeout(() => {
            consecutiveMissedPongs++;
            console.warn('[WS] Pong not received from client (missed:', `${consecutiveMissedPongs  })`);
            
            if (consecutiveMissedPongs >= 5) {
              console.warn('[WS] Client unresponsive for 5 heartbeats — forcing close');
              consecutiveMissedPongs = 0;
              try { ws.close(); } catch (e) { /* already closed */ }
            }
          }, 15000);
        }
      }, 15000);
    };
    
    const stopServerHeartbeat = () => {
      if (serverHbInterval) {
        clearInterval(serverHbInterval);
        serverHbInterval = null;
      }
      if (serverPongTimer) {
        clearTimeout(serverPongTimer);
        serverPongTimer = null;
      }
    };
    
    // ── 连接时长追踪 ──
    let connectionStartTime = Date.now();

    ws.on('close', () => {
      const duration = Math.round((Date.now() - connectionStartTime) / 1000);
      console.log('[WS] Client disconnected after', `${duration  }s`);
      meshHub.removeClient(ws);

      stopServerHeartbeat();
      
      const agentCount = agentManager.agentSessions.get(ws)?.size || 0;
      if (agentCount > 0) {
        console.log('[AgentSrv] Cleaning up', agentCount, 'agent session(s) on disconnect');
      }
      // ── Terminal tabs: keep the PTY alive for a reconnect grace window
      //    instead of killing it. A transient WebSocket drop must NOT make a
      //    running interactive CLI (e.g. opencodecli) vanish. ──
      const tabs = activePTYs.get(ws);
      if (tabs) {
        for (const [tabId, tab] of tabs) {
          orphanTab(ws, tabId, tab);
        }
        activePTYs.delete(ws);
      }
      // Agent sessions: keep the headless PTY alive for a reconnect grace window
      // (re-attach on reconnect) instead of killing it — same principle as
      // terminal tabs. Only an explicit agent:kill (×/CTRL+C) should terminate.
      agentManager.orphanAllAgentSessions(ws);
      // Workflow runs are still torn down on disconnect (resuming a multi-step
      // DAG mid-flight is not yet supported); tracked as a separate follow-up.
      workflowEngine.cleanupWorkflows(ws);
      ptyPolicy.cleanup(ws);
    });

    // ── 启动服务端心跳 ──
    startServerHeartbeat();
    connectionStartTime = Date.now();

    ws.on('error', (err) => {
      console.error('[WS] Error:', err.message);
    });
  }

  /**
   * Gracefully shut down all PTY sessions and close the WebSocket server.
   */
  /**
   * Wire this manager to an HTTP server (idempotent — call once per server you
   * want to serve WebSocket traffic on). Safe to call multiple times for a
   * dual/multi bind.
   * @param {import('http').Server} httpServer
   * @returns {import('ws').WebSocketServer}
   */
  function attach(httpServer) {
    // ws 库不允许两个 WebSocketServer 共享同一 http server（即便 path 不同也会
    // 出现 handleUpgrade 重复调用）→ 全部用 noServer + 手动 upgrade 路由。
    if (httpServer._hesiWsAttached) return _wssMain;
    httpServer._hesiWsAttached = true;

    const wssMain = new WebSocketServer({ noServer: true, maxPayload: config.HESI_WS_MAX_PAYLOAD });
    wssList.push(wssMain);
    wssMain.on('connection', handleConnection);

    httpServer.on('upgrade', (req, socket, head) => {
      // /dsh-web 前缀与 /api/events.*（DSH 前端硬编码的 WebSocket 事件流）都是
      // DSH Web UI 的通道，由 server.js 的 dshWebProxy 转发到 DSH 端口，
      // 不参与 Hesi 的 WebSocket 路由。
      if (req.url === '/dsh-web' || req.url.startsWith('/dsh-web/') || req.url.startsWith('/api/events.')) return;
      wssMain.handleUpgrade(req, socket, head, (ws) => wssMain.emit('connection', ws, req));
    });
    return (_wssMain = wssMain);
  }

  function close() {
    for (const [, tabs] of activePTYs) {
      for (const [, tab] of tabs) {
        try { tab.pty.kill(); } catch (e) { /* PTY already dead — non-critical best-effort cleanup; process may have exited already */ }
      }
    }
    activePTYs.clear();
    // Reap orphaned (disconnected-but-alive) terminal tabs too on full shutdown
    for (const [, tab] of orphanedTabs) {
      if (tab.timer) clearTimeout(tab.timer);
      try { tab.pty.kill(); } catch (e) { /* already dead — best-effort */ }
    }
    orphanedTabs.clear();
    // Reap orphaned (disconnected-but-alive) agent PTYs too on full shutdown
    agentManager.close();
    for (const wss of wssList) {
      try { wss.close(); } catch (e) { /* WSS already closed — expected during double-shutdown sequence */ }
    }
  }

  return {
    activePTYs,
    close,
    broadcast,
    digitalEmployeeTeam,
    // 工作区/表格实时同步 Hub：路由层写操作后调用 publish 通知订阅端（协作硬需求）
    workspaceHub,
    attach,
    wssList,
    get wss() { return wssList[0]; },
    /**
     * 读取某 tab 的尾部输出（按行）。供「邀请 AI 协作」的 session_collab 用。
     * @param {string} tabId
     * @param {number} [lines=40]
     * @returns {string|null} 去尾部 N 行的文本，找不到 tab 返回 null
     */
    readTabOutput(tabId, lines = 40) {
      let tab = null;
      for (const [, tabs] of activePTYs) {
        const t = tabs && tabs.get(tabId);
        if (t) { tab = t; break; }
      }
      if (!tab) tab = orphanedTabs.get(tabId) || null;
      if (!tab) return null;
      const buf = tab.outputBuffer || '';
      const arr = buf.split('\n');
      return arr.slice(-lines).join('\n');
    },
    /**
     * 向某 tab 的 PTY 写入输入（执行命令）。供 session_collab 用。
     * @param {string} tabId
     * @param {string} input
     * @returns {boolean} 是否写入成功
     */
    writeTab(tabId, input) {
      let tab = null;
      for (const [, tabs] of activePTYs) {
        const t = tabs && tabs.get(tabId);
        if (t) { tab = t; break; }
      }
      if (!tab) tab = orphanedTabs.get(tabId) || null;
      if (!tab || !tab.pty) return false;
      try { tab.pty.write(`${input}\n`); return true; }
      catch { return false; }
    },
    /**
     * 找某用户「激活中」的 CLI tab（/cli 斜杠命令自动接管用）。
     * 激活定义：该用户最近一次输入（敲键，_lastActive 最大）且非非行式程序、且 pty 存活。
     * @param {string} userId
     * @returns {{ tabId: string, cliId: string }|null}
     */
    findActiveTabByUser(userId) {
      if (!userId) return null;
      let best = null;
      let bestAt = -1;
      for (const [ws, tabs] of activePTYs) {
        const ownerId = ws && ws._userId;
        if (ownerId !== userId) continue;
        for (const [tabId, tab] of tabs) {
          if (!tab || !tab.pty || tab._orphaned) continue;
          const at = tab._lastActive || 0;
          if (at > bestAt) { bestAt = at; best = { tabId, cliId: tab.cliId }; }
        }
      }
      return best;
    },
  };
}

/**
 * Convenience wrapper: create a manager and attach it to a single HTTP server.
 * Preserved for backward compatibility (tests, single-bind callers).
 * @param {import('http').Server} server
 * @param {object} [opts]
 * @returns {ReturnType<typeof createWSManager>}
 */
function setupWebSocket(server, opts) {
  const manager = createWSManager(opts);
  manager.attach(server);
  return manager;
}

module.exports = { createWSManager, setupWebSocket, NODE_PTY_AVAILABLE: !!pty };

// ──────────────────────────────────────────────
// 本地代理通道（C 方案）连接处理
//
// 代理出站连到 /ws/local-agent，携带员工登录会话令牌（query `?session=` 或
// Authorization Bearer）。鉴权已在 handleConnection 完成（wsUser 已解析）。
// 这里只负责：登记到 registry、转发代理回传的 tool:chunk/tool:result 到
// 关联 Promise、心跳、断线反注册。不进入任何 PTY/mesh/工作区派发。
// ──────────────────────────────────────────────
function attachLocalAgent(ws, req, wsUser) {
  const uid = wsUser.id || wsUser.username;
  const deviceId = (() => {
    try {
      const u = new URL(req.url, 'http://localhost');
      return u.searchParams.get('deviceId') || null;
    } catch { return null; }
  })();
  localAgentRegistry.register(uid, ws, { deviceId });
  console.log(`[LocalAgent] device online: user=${uid} device=${deviceId || '(none)'}`);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg && msg.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong', t: Date.now() })); } catch { /* ignore */ }
      localAgentRegistry.touch(uid);
      return;
    }
    if (msg && (msg.type === 'tool:result' || msg.type === 'tool:chunk')) {
      localAgentRegistry.handleAgentMessage(uid, msg);
    }
  });

  ws.on('close', () => {
    localAgentRegistry.unregister(uid, ws);
    console.log(`[LocalAgent] device offline: user=${uid}`);
  });

  // 连接建立后即时告知代理其身份（便于代理侧日志/校验）
  try { ws.send(JSON.stringify({ type: 'agent:welcome', userId: uid })); } catch { /* ignore */ }
}
