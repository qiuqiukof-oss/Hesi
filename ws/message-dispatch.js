/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// WebSocket message dispatch — delegates each `msg.type` to a handler.
//
// Phase 2 (M2): 消息注册表化。原 `switch (msg.type)`（30 case + default）重构为
// 注册表 `handlers` Map + `registerWSHandler(type, handler, opts)`：
//   - 每个 case 体原样搬进同名 handler 函数（仅 `break` → `return`），行为零变化；
//   - 插件可通过 registerWSHandler 注册新消息类型，或覆盖内置类型（Phase 3 接入 Cordis）；
//   - dispatchWSMessage 签名不变：ws-handler.js 仍以 dispatchWSMessage(ctx, ws, msg) 调用。
//
// 兼容性保证：
//   - mesh:* 消息仍在 dispatchWSMessage 内先行中继（不注册表化）；
//   - Phase 1 事件总线 ws:before-dispatch 仍在注册表分发前广播；
//   - 未知消息类型保持静默忽略（等价原 switch 的 default: break）；
//   - opts.permission / opts.tier 为元数据，dispatch 不强制——内置 handler 保留
//     原有的逐 case 角色闸与拒绝类型，插件可自行决定是否使用 wsCan/通道策略。
// ============================================================
const path = require('path');
const { loadRegistry, resolveCommand } = require('../cli-discovery');
const { createDigitalEmployee } = require('./digital-employee');
const rbac = require('../lib/auth/rbac');
const crypto = require('crypto');
const accounts = require('../lib/auth/accounts');
const channelPolicy = require('../lib/channel-policy');
// 执行面白名单 + 启动即注入 deny 配置（SANDBOX_CONVERGENCE 方案 A + 白名单 + 强制注入）
const { isAgentAllowed, getAgentAllowlist, buildAgentDenyConfig } = require('../lib/agent-sandbox');
const audit = require('../lib/audit');
// 批次A-3（审查v4 #8）：agent:launch 日志脱敏（args 可能内嵌 --token/--password）
const { redactSensitive } = require('../lib/auth/session');
const { getUserWorkspace } = require('../lib/workspace');
// Phase 1:事件总线 —— 每条 WS 消息分发前广播（只 emit 不拦截）
const bus = require('../lib/event-bus');
// 共享终端桥：用户真实键盘输入时标记 typing 信号，供 AI 协作写入前避让
const { sharedCliBridge } = require('../lib/shared-cli-bridge');

/** WS 通用角色闸：admin 直通，其余按 rbac 判 permission。
 *  已建立连接：每次判定重查实时账号（accounts.json 的 active/role），
 *  确保被停用/降级后即时失效，关闭"禁用瞬间旧 WS 连接仍持旧角色"的窗口。 */
function wsCan(ws, permission) {
  const role = ws && ws._role;
  if (role === 'admin') return true;
  if (ws && ws._userId) {
    const live = accounts.getUserById(ws._userId);
    if (!live || !live.active) return false;
    // Phase 2.5：局域网 admin 连接在握手时已被降级（ws._role=user），但实时账号
    // 重查会拿到 live.role=admin——若直接用 live.role 判权会绕过来源降级。
    // 解法：live 角色再过一次来源策略（effectiveRoleForSource），既保留
    // 「账号停用/降级即时失效」的实时语义，又封死来源降级的绕过窗口。
    const effective = channelPolicy.effectiveRoleForSource(ws._channelSource, live.role || role || 'guest');
    return rbac.can(effective, permission);
  }
  return rbac.can(role || 'guest', permission);
}

/** WS 写操作统一角色闸（workspaces:write 档）。 */
function wsCanWrite(ws) {
  return wsCan(ws, 'workspaces:write');
}

/** WS 读操作统一角色闸（workspaces:read 档）。
 *  Phase2 (P1-3)：context 读/写分离 —— 读类操作（get/query/snapshot/stats）
 *  降为 workspaces:read（viewer 可看），仅 clear 等写操作保留 workspaces:write。 */
function wsCanRead(ws) {
  return wsCan(ws, 'workspaces:read');
}

/** M3 修复（context 跨用户）：非 admin 只能读取本人 ownerId 的记录；admin 全可见。
 *  无 ownerId 的记录（历史/系统产生，无法归属）对非 admin 不可见，fail-closed 防泄漏。 */
function ctxOwnerVisible(entry, ws) {
  if (!entry) return false;
  if (ws && ws._role === 'admin') return true;
  const me = ws && ws._userId;
  return entry.ownerId != null && entry.ownerId === me;
}

/** mesh 消息里属于「发」的类型（其余按「收」判）。
 *  nick 也算发：昵称会随 presence 广播给全频道，等于一条可注入内容。 */
const MESH_WRITE_TYPES = new Set(['mesh:msg', 'mesh:nick']);

function wsReject(ws, type, msg) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: type || 'error', error: msg || 'Insufficient permissions' }));
  }
}

/** PTY 单次写入上限（bug 修复 2026-08-04 审查反馈：防大 payload 冲垮 PTY 缓冲）。 */
const PTY_WRITE_MAX = 256 * 1024;

// ── Phase 2 (M2): 消息注册表 ──
// type → { handler(ctx, ws, msg), permission, tier, description }
// permission / tier 为可选元数据：dispatch 不强制执行（内置 handler 保留各自
// 逐 case 角色闸与拒绝类型，保证行为逐字节不变）；供插件、文档与未来通道级
// 策略（来源感知信任分层）消费。插件可在 handler 内自行调用 wsCan / wsCanWrite。
const handlers = new Map();

/**
 * 注册一个 WS 消息类型的处理器。
 * @param {string} type — 消息类型（如 'launch'、'context:get'；建议命名空间化前缀）
 * @param {Function} handler — (ctx, ws, msg) => void；ctx 为 ws-handler 装配的共享状态
 * @param {object} [opts] — 可选元数据
 * @param {string} [opts.permission] — 语义化权限提示（不强制，handler 自行闸）
 * @param {string} [opts.tier] — 预留：未来通道级 tier 提示（Phase 2.5 来源感知，暂不实现）
 * @param {string} [opts.description] — 消息类型说明（文档/面板消费）
 * @returns {string} 注册的 type
 */
function registerWSHandler(type, handler, opts = {}) {
  if (typeof type !== 'string' || !type) {
    throw new TypeError('registerWSHandler: type must be a non-empty string');
  }
  if (typeof handler !== 'function') {
    throw new TypeError(`registerWSHandler("${type}"): handler must be a function`);
  }
  if (handlers.has(type)) {
    console.warn(`[WS-Registry] 覆盖已有消息类型处理器: "${type}"`);
  }
  handlers.set(type, {
    handler,
    permission: opts.permission || null,
    tier: opts.tier || null,
    description: opts.description || '',
  });
  return type;
}

/**
 * Dispatch a single parsed WebSocket message.
 *
 * @param {object} ctx — shared state assembled by ws-handler.setupWebSocket()
 * @param {object} ctx.activePTYs        — Map<WebSocket, Map<tabId, tab>>
 * @param {object} ctx.orphanedTabs      — Map<tabId, tab> PTYs kept alive after disconnect
 * @param {object} ctx.ptyPolicy         — PTY policy engine
 * @param {object} ctx.agentManager      — agent session manager
 * @param {object} ctx.workflowEngine    — workflow engine
 * @param {object} ctx.digitalEmployeeTeam — digital employee team
 * @param {object} ctx.contextStore      — cross-agent context store
 * @param {Function} ctx.broadcast       — (data) => wsManager.broadcast(data)
 * @param {Function} ctx.killTab         — (ws, tabId) => void
 * @param {Function} ctx.killAllTabs     — (ws) => void
 * @param {Function} ctx.createPTY       — (cliEntry, ws, cols, rows, tabId) => pty|null
 * @param {object} ws  — the WebSocket connection
 * @param {object} msg — parsed JSON message
 */
function dispatchWSMessage(ctx, ws, msg) {
  // ── Mesh 去中心化通讯（P1）：所有 mesh:* 消息交由 MeshHub 中继 ──
  // 必须先过角色闸：mesh:hello 的应答里带 channelKey（频道对称密钥），
  // 不设闸等于任何能建立 WS 的连接都能拿到全公司通讯的解密钥匙。
  if (msg && typeof msg.type === 'string' && msg.type.startsWith('mesh:') && ctx.meshHub) {
    const perm = MESH_WRITE_TYPES.has(msg.type) ? 'comms:write' : 'comms:read';
    if (!wsCan(ws, perm)) { wsReject(ws, 'mesh:error', 'Insufficient permissions'); return; }
    ctx.meshHub.handleMessage(ws, msg);
    return;
  }

  // ── Phase 1:事件总线 ── 每条 WS 消息分发前广播（只 emit 不拦截）
  bus.emit('ws:before-dispatch', msg);

  // ── Phase 2 (M2): 注册表分发 ── 未知类型静默忽略（等价原 switch 的 default: break）
  const entry = handlers.get(msg.type);
  if (!entry) return;
  return entry.handler(ctx, ws, msg);
}

// ============================================================
// 内置 handler（每个 = 原 switch case 体原样搬移，仅 break → return）
// ============================================================

/** 'launch' — 启动 PTY 终端（支持重挂孤儿 tab）。 */
function handleLaunch(ctx, ws, msg) {
  const { activePTYs, orphanedTabs, ptyPolicy, createPTY } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  // ── Check session mode ──
  const modeCheck = ptyPolicy.checkInputAllowed(ws);
  if (!modeCheck.allowed) {
    ws.send(JSON.stringify({ type: 'error', message: modeCheck.reason }));
    return;
  }

  const registry = loadRegistry();
  const entry = registry.clis.find(c => c.id === msg.cliId);
  if (!entry) {
    ws.send(JSON.stringify({
      type: 'error',
      message: `CLI "${msg.cliId}" not found in registry`,
    }));
    return;
  }

  const tabId = msg.tabId || (`tab-${  crypto.randomUUID()}`);

  const cols = typeof msg.cols === 'number'
    ? Math.max(10, Math.min(500, Math.floor(msg.cols)))
    : 80;
  const rows = typeof msg.rows === 'number'
    ? Math.max(2, Math.min(200, Math.floor(msg.rows)))
    : 24;

  // ── Re-attach if the client is reconnecting to a still-alive orphaned tab ──
  // P0-1: 跨用户劫持防护 —— 仅 owner（或 admin）可重挂孤儿 tab。
  let orphan = orphanedTabs.get(tabId);
  if (orphan && orphan.ownerId && orphan.ownerId !== ws._userId && ws._role !== 'admin') {
    // 不属于当前用户：不重挂，降级为下方新建流程
    orphan = null;
  }
  if (orphan && orphan.pty && orphan.pty.exitCode == null) {
    if (orphan.timer) clearTimeout(orphan.timer);
    orphan.timer = null;
    orphan.ws = ws;
    orphan._orphaned = false;
    const tabs = activePTYs.get(ws) || new Map();
    tabs.set(tabId, orphan);
    activePTYs.set(ws, tabs);
    orphanedTabs.delete(tabId);
    // Replay output produced while the client was disconnected
    if (orphan.outputBuffer) {
      ws.send(JSON.stringify({ type: 'output', data: orphan.outputBuffer, tabId }));
    }
    ws.send(JSON.stringify({ type: 'launched', cli: entry, tabId, reattached: true }));
    console.log('[WS] Re-attached orphaned terminal tab', tabId, 'on reconnect');
    return;
  } else if (orphan) {
    // Orphaned but the PTY already exited — discard and create a fresh one
    if (orphan.timer) clearTimeout(orphan.timer);
    orphanedTabs.delete(tabId);
  }

  const tab = { pty: null, cliId: msg.cliId, name: entry.name, outputBuffer: '', ws, tabId, _orphaned: false, _lastActive: Date.now() };
  const pty = createPTY(entry, ws, cols, rows, tabId, tab);

  if (pty) {
    tab.pty = pty;
    const tabs = activePTYs.get(ws) || new Map();
    tabs.set(tabId, tab);
    activePTYs.set(ws, tabs);
    ws.send(JSON.stringify({ type: 'launched', cli: entry, tabId }));
  }
}

/** 'input' — 向 PTY 写入输入（限长 256KB）。 */
function handleInput(ctx, ws, msg) {
  const { activePTYs, ptyPolicy } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  if (typeof msg.data !== 'string') return;

  // ── Policy: check session mode (readonly blocks all) ──
  const modeCheck = ptyPolicy.checkInputAllowed(ws);
  if (!modeCheck.allowed) {
    ws.send(JSON.stringify({ type: 'error', message: modeCheck.reason }));
    return;
  }

  const tabs = activePTYs.get(ws);
  if (!tabs) {
    ws.send(JSON.stringify({ type: 'error', message: 'No active terminal session for this connection' }));
    return;
  }
  const tab = msg.tabId ? tabs.get(msg.tabId) : null;
  if (!tab) {
    ws.send(JSON.stringify({
      type: 'error',
      message: msg.tabId
        ? `Tab "${msg.tabId}" not found — it may have exited or was never launched`
        : 'No tabId specified and no default terminal session',
    }));
    return;
  }
  // bug 修复（2026-08-04 审查反馈）：PTY 写入无长度上限，大 payload 可冲垮
  // PTY 缓冲——加类型校验 + 单次写入上限（256KB）
  if (typeof msg.data !== 'string') return;
  if (msg.data.length > PTY_WRITE_MAX) {
    ws.send(JSON.stringify({ type: 'error', message: `PTY write too large (max ${PTY_WRITE_MAX} chars)` }));
    return;
  }
  // P1: 用户真实键盘输入 → 标记 typing 信号（AI 协作写入前避让，防覆盖用户敲到一半的命令）
  if (msg.tabId) sharedCliBridge.markUserTyping(msg.tabId);
  // 共享终端：用户向某 tab 输入 = 该 tab 为「当前激活」，供 /cli 斜杠命令自动接管
  tab._lastActive = Date.now();
  tab.pty.write(msg.data);
}

/** 'resize' — 调整 PTY 尺寸。 */
function handleResize(ctx, ws, msg) {
  const { activePTYs } = ctx;
  if (typeof msg.cols !== 'number' || typeof msg.rows !== 'number') return;
  const cols = Math.max(10, Math.min(500, Math.floor(msg.cols)));
  const rows = Math.max(2, Math.min(200, Math.floor(msg.rows)));
  const tabs = activePTYs.get(ws);
  if (!tabs) {
    ws.send(JSON.stringify({ type: 'error', message: 'No active terminal session for this connection' }));
    return;
  }
  const tab = msg.tabId ? tabs.get(msg.tabId) : null;
  if (!tab) {
    ws.send(JSON.stringify({
      type: 'error',
      message: msg.tabId
        ? `Tab "${msg.tabId}" not found — it may have exited or was never launched`
        : 'No tabId specified',
    }));
    return;
  }
  try {
    tab.pty.resize(cols, rows);
  } catch (e) {
    // PTY dead — resize on disposed terminal is harmless; session may have ended.
    // Log for observability rather than silently swallowing (no client error — non-fatal).
    console.debug('[WS] Resize on dead PTY (harmless):', msg.tabId);
  }
}

/** 'signal' — 向 PTY 进程发送 POSIX 信号。 */
function handleSignal(ctx, ws, msg) {
  const { activePTYs } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  if (typeof msg.signal !== 'number') return;
  const tabs = activePTYs.get(ws);
  if (!tabs) {
    ws.send(JSON.stringify({ type: 'error', message: 'No active terminal session for this connection' }));
    return;
  }
  const tab = msg.tabId ? tabs.get(msg.tabId) : null;
  if (!tab) {
    ws.send(JSON.stringify({
      type: 'error',
      message: msg.tabId
        ? `Tab "${msg.tabId}" not found — it may have exited or was never launched`
        : 'No tabId specified',
    }));
    return;
  }
  if (tab.pty && tab.pty.process) {
    try {
      // node-pty kill() accepts POSIX signal numbers
      tab.pty.kill(msg.signal);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: `Signal ${msg.signal} failed: ${e.message}` }));
    }
  } else {
    ws.send(JSON.stringify({ type: 'error', message: `Tab "${msg.tabId}" PTY is not running — nothing to signal` }));
  }
}

/** 'kill' — 终止单个或全部 PTY tab。 */
function handleKill(ctx, ws, msg) {
  const { killTab, killAllTabs } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  if (msg.tabId) {
    killTab(ws, msg.tabId);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'killed', tabId: msg.tabId }));
    }
  } else {
    killAllTabs(ws);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'killed' }));
    }
  }
}

/** 'agent:launch' — 启动 headless CLI Agent（多层策略闸 + 白名单 + deny 注入）。 */
function handleAgentLaunch(ctx, ws, msg) {
  const { ptyPolicy, agentManager } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'agent:error', 'Insufficient permissions'); return; }
  const { agentId, name, cmd, args, sessionId: clientSessionId } = msg;
  console.log('[AgentSrv] agent:launch received:', agentId,
    '| cmd:', redactSensitive(String(cmd || '')),
    '| args:', redactSensitive(String((args || []).join(' '))),
    '| sessionId:', clientSessionId || '(new)');

  // ── Reconnect re-attach: if the client supplies a sessionId that matches
  //    an orphaned (disconnected-but-alive) agent PTY, re-attach to it
  //    instead of spawning a fresh one. Bypasses policy/cmd checks — the
  //    session already passed them when first launched. ──
  if (clientSessionId) {
    const reattached = agentManager.reattachAgent(ws, clientSessionId);
    if (reattached) {
      console.log('[AgentSrv] Re-attached orphaned agent PTY:', reattached.agentId, '| session:', clientSessionId);
      ws.send(JSON.stringify({
        type: 'agent:started',
        sessionId: clientSessionId,
        agentId: reattached.agentId,
        name: reattached.name,
        reattached: true,
      }));
      return;
    }
    // No live orphan to re-attach — fall through and start fresh. The stale
    // client sessionId is intentionally ignored (never reused as a new id).
  }

  // ── Policy: check session mode ──
  const modeCheck = ptyPolicy.checkInputAllowed(ws);
  if (!modeCheck.allowed) {
    ws.send(JSON.stringify({ type: 'agent:error', agentId, errorCode: 'readonly', message: modeCheck.reason }));
    return;
  }

  // ── cmd 空值校验（提前到策略检查前，避免空命令走策略链产生模糊错误信息）──
  if (!cmd) {
    console.log('[AgentSrv] agent:launch rejected — no cmd for', agentId);
    ws.send(JSON.stringify({
      type: 'agent:error',
      agentId,
      errorCode: 'no_command',
      message: 'No command specified',
    }));
    return;
  }

  // ── open 档判定：admin + 回环 + 非企业模式 → local 模式机主（可走 open 档）──
  const _agentTier = ws._role === 'admin' && ws._isLoopbackOwner ? 'open' : undefined;

  // ── Policy: check agent command (cmd + args, strict aiExec 档) ──
  if (cmd) {
    // 白名单内的 headless agent（opencode/claude/codex/aider）跳过 AI_EXEC 严格
    // allowlist（它不含这些 agent，会误拒）；checkAgent 内部用 isAgentAllowed
    // 自校验 agentKey，仍受下方 L2 + 白名单闸约束。
    // open 档（admin + local 模式）：跳过策略检查
    const agentPolicyCheck = ptyPolicy.checkAgent(cmd, args, { agentKey: agentId || name || cmd, tier: _agentTier });
    if (!agentPolicyCheck.allowed) {
      ws.send(JSON.stringify({
        type: 'agent:error', agentId, errorCode: 'policy_denied',
        message: `Policy denied: ${agentPolicyCheck.reason}`,
      }));
      return;
    }
  }

  // ── L2 命令级黑名单（L7 熔断）：非 admin 启动命令若含破坏性/服务控制/源码篡改/
  //    依赖投毒，拒绝启动并写审计（防 CLI Agent 改服务器系统 / Hesi 全局）。
  if (cmd) {
    const agentCmdFull = [cmd, ...(args || [])].join(' ');
    const agentCmdBlock = ptyPolicy.checkAgentCommand(agentCmdFull, _agentTier);
    if (!agentCmdBlock.allowed) {
      try {
        audit.agentModifyAttempt({
          user: (ws && ws._user) || ws._userId || 'anonymous',
          agentId, command: agentCmdFull, reason: agentCmdBlock.reason, channel: 'agent:launch',
        });
      } catch { /* audit must never break the launch */ }
      ws.send(JSON.stringify({
        type: 'agent:error', agentId, errorCode: 'policy_denied',
        message: `Policy denied: ${agentCmdBlock.reason}`,
      }));
      return;
    }
  }

  // ── 执行面白名单：非 admin 仅允许 HESI_EXEC_AGENTS_ALLOWLIST 内的 CLI Agent ──
  // （默认 opencode/claude/codex/aider；裸 bash/cmd 等非 headless 执行面不在内 → 拒绝）。
  // 与 §5 A+ 互补：A+ 关掉非 admin 交互式终端，这里关掉非白名单 agent 通道。
  // open 档（admin + local 模式）：跳过白名单校验
  if (ws._role !== 'admin' || _agentTier !== 'open') {
    const agentKey = agentId || name || cmd;
    if (!isAgentAllowed(agentKey, _agentTier)) {
      ws.send(JSON.stringify({
        type: 'agent:error', agentId, errorCode: 'agent_not_allowed',
        message: `该 CLI Agent 不在允许执行面白名单内（仅允许: ${getAgentAllowlist().join(', ')}）`,
      }));
      return;
    }
  }

  // ── 启动即注入 deny 配置（仅 opencode 适配）：把服务端固有 deny 清单写入本人沙箱，
  //    opencode 从 cwd 自动加载，约束其权限引擎的文件读/写/编辑（纵深防御）。
  //    仅非 admin 注入（admin cwd 即服务器根，不污染安装目录、且 admin 受信任）。
  const _launchUserId = ws._userId || 'system';
  const _isAdminLaunch = ws._role === 'admin';
  if (!_isAdminLaunch && _launchUserId && _launchUserId !== 'system') {
    const _agentCwd = getUserWorkspace(_launchUserId);
    // open 档（admin + local 模式）：不注入 deny 配置
    buildAgentDenyConfig({ id: agentId, name }, _launchUserId, _agentCwd, _agentTier);
  }

  if (!path.isAbsolute(cmd) && !resolveCommand(cmd)) {
    console.log('[AgentSrv] agent:launch rejected — command not found:', cmd, 'for', agentId);
    ws.send(JSON.stringify({
      type: 'agent:error',
      agentId,
      errorCode: 'command_not_found',
      message: `Command "${cmd}" not found in PATH`,
    }));
    return;
  }
  const sessionId = agentManager.nextSessionId();
  console.log('[AgentSrv] Creating PTY for', agentId, '| session:', sessionId);
  const session = agentManager.createAgentPTY(cmd, args || [], ws, sessionId, agentId);
  if (session) {
    const sessions = agentManager.agentSessions.get(ws);
    // Store the SAME session object returned by createAgentPTY (no spread)
    // so orphaning on disconnect can mutate .ws and be observed by callbacks.
    session.name = name;
    sessions.set(sessionId, session);
    console.log('[AgentSrv] PTY created, sending agent:started:', agentId, '| session:', sessionId);
    ws.send(JSON.stringify({ type: 'agent:started', sessionId, agentId, name }));
  } else {
    console.log('[AgentSrv] PTY creation FAILED for', agentId, '| session:', sessionId, '(error already sent via onError)');
  }
}

/** 'agent:input' — 向 agent PTY 写入输入（限长 256KB）。 */
function handleAgentInput(ctx, ws, msg) {
  const { agentManager } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  const { sessionId, data } = msg;
  if (typeof data !== 'string') return;
  // bug 修复（2026-08-04 审查反馈）：agent PTY 写入同样限长（与终端写入一致）
  if (data.length > PTY_WRITE_MAX) {
    ws.send(JSON.stringify({ type: 'error', message: `agent input too large (max ${PTY_WRITE_MAX} chars)` }));
    return;
  }
  const sessions = agentManager.agentSessions.get(ws);
  if (!sessions) return;
  const session = sessions.get(sessionId);
  if (session) {
    session.pty.write(data);
  }
}

/** 'agent:kill' — 终止指定 agent 会话。 */
function handleAgentKill(ctx, ws, msg) {
  const { agentManager } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  if (msg.sessionId) {
    agentManager.killAgentSession(ws, msg.sessionId);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'agent:killed', sessionId: msg.sessionId }));
    }
  }
}

/** 'agent:list' — 列出本连接的 agent 会话。 */
function handleAgentList(ctx, ws, msg) {
  const { agentManager } = ctx;
  const list = agentManager.listAgentSessions(ws);
  ws.send(JSON.stringify({ type: 'agent:list', sessions: list }));
}

// ── Workflow / Orchestration messages ──

/** 'workflow:start' — 启动线性 DAG 工作流。 */
function handleWorkflowStart(ctx, ws, msg) {
  const { workflowEngine } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'workflow:error', 'Insufficient permissions'); return; }
  const { workflowId: wfId, name, steps } = msg;
  if (!steps || !Array.isArray(steps) || steps.length === 0) {
    ws.send(JSON.stringify({ type: 'workflow:error', message: 'No steps defined' }));
    return;
  }
  // Flat steps are auto-converted into a linear DAG by the orchestrator.
  workflowEngine.run(ws, { id: wfId, name, steps });
}

/** 'workflow:run' — 运行并发任务工作流。 */
function handleWorkflowRun(ctx, ws, msg) {
  const { workflowEngine } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'workflow:error', 'Insufficient permissions'); return; }
  const { name, tasks, maxConcurrency, variables } = msg;
  if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
    ws.send(JSON.stringify({ type: 'workflow:error', message: 'No tasks defined' }));
    return;
  }
  workflowEngine.run(ws, { name, tasks, maxConcurrency, variables });
}

/** 'workflow:addTask' — 向最近一次 run 追加任务。 */
function handleWorkflowAddTask(ctx, ws, msg) {
  const { workflowEngine } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'workflow:error', 'Insufficient permissions'); return; }
  const { task, wfId } = msg;
  if (!task) {
    ws.send(JSON.stringify({ type: 'workflow:error', message: 'No task defined' }));
    return;
  }
  // wfId optional: omitted → routes to the client's most-recent run.
  const r = workflowEngine.addTask(ws, task, wfId);
  if (r && r.error) {
    ws.send(JSON.stringify({ type: 'workflow:error', message: r.error }));
  }
}

/** 'workflow:cancel' — 取消指定（或最近）工作流。 */
function handleWorkflowCancel(ctx, ws, msg) {
  const { workflowEngine } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'workflow:error', 'Insufficient permissions'); return; }
  const { wfId: cancelId } = msg;
  if (cancelId) {
    workflowEngine.cancel(ws, cancelId);
  }
}

/** 'agent:msg' — 向运行中的 workflow agent 投递消息。 */
function handleAgentMsg(ctx, ws, msg) {
  const { workflowEngine } = ctx;
  // 向运行中的 workflow agent 投递消息属于执行面写操作。虽然
  // workflowEngine.sendMessage 只路由到本连接自己的 run（只读角色起不了 run），
  // 但这是纵深防御的最后一环，不能只靠"起不了 run"这个间接前提。
  if (!wsCanWrite(ws)) { wsReject(ws, 'agent:error', 'Insufficient permissions'); return; }
  const { kind, msgId, from, to, payload, wfId } = msg;
  if (!kind || !to) {
    ws.send(JSON.stringify({ type: 'agent:error', message: 'kind and to are required' }));
    return;
  }
  // wfId optional: omitted → routes to the client's most-recent run.
  workflowEngine.sendMessage(ws, { kind, msgId, from, to, payload, wfId });
}

// ── Digital Employee messages ──

/** 'de:register' — 注册数字员工（bot 每人私有）。 */
function handleDeRegister(ctx, ws, msg) {
  const { contextStore, digitalEmployeeTeam } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'de:error', 'Insufficient permissions'); return; }
  const { role, name, agentId } = msg;
  if (!role || !agentId) {
    ws.send(JSON.stringify({ type: 'de:error', message: 'role and agentId are required' }));
    return;
  }
  const employee = createDigitalEmployee({ role, name, agentId, contextStore });
  // P2-1: 记录 owner（bot 每人私有，不共享）
  employee.ownerId = ws._userId || null;
  digitalEmployeeTeam.register(employee);
  ws.send(JSON.stringify({ type: 'de:registered', employee: employee.getStatus() }));
}

/** 'de:unregister' — 注销数字员工（仅 owner 或 admin）。 */
function handleDeUnregister(ctx, ws, msg) {
  const { digitalEmployeeTeam } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'de:error', 'Insufficient permissions'); return; }
  const { employeeId } = msg;
  if (employeeId) {
    // P2-1: owner 私有 —— 仅 owner 或 admin 可删除
    const removed = digitalEmployeeTeam.unregister(employeeId, ws._userId, ws._role);
    if (!removed) {
      ws.send(JSON.stringify({ type: 'de:error', message: '无权删除该数字员工（仅 owner 或 admin 可操作）' }));
      return;
    }
    ws.send(JSON.stringify({ type: 'de:unregistered', employeeId }));
  }
}

/** 'de:team-status' — 查询数字员工团队状态（需已登录 + workspaces:read）。 */
function handleDeTeamStatus(ctx, ws, msg) {
  const { digitalEmployeeTeam } = ctx;
  // GAP-2：数字员工列表含角色/名字。须为已登录会话（ws._userId）且具 workspaces:read，
  // 阻断匿名/未登录 WS 枚举（原无任何 wsCan 检查；仅加 wsCanRead 不够——匿名会按
  // guest 兜底，而 guest 本身有 workspaces:read，仍会越权枚举）。
  if (!ws || !ws._userId || !wsCanRead(ws)) {
    wsReject(ws, 'de:error', 'Insufficient permissions');
    return;
  }
  const status = digitalEmployeeTeam.getTeamStatus();
  ws.send(JSON.stringify({ type: 'de:team-status', ...status }));
}

/** 'de:dispatch' — 派发任务给数字员工角色。 */
function handleDeDispatch(ctx, ws, msg) {
  const { digitalEmployeeTeam } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'de:error', 'Insufficient permissions'); return; }
  const { role, task } = msg;
  if (!role || !task) {
    ws.send(JSON.stringify({ type: 'de:error', message: 'role and task are required' }));
    return;
  }
  digitalEmployeeTeam.dispatchTask(role, task)
    .then(r => ws.send(JSON.stringify({ type: 'de:dispatched', role, task: task.id, result: r })))
    .catch(e => ws.send(JSON.stringify({ type: 'de:error', message: e.message })));
}

/** 'human:respond' — 人类应答写入 context store。 */
function handleHumanRespond(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  const { taskId, answer } = msg;
  if (taskId && answer !== undefined) {
    contextStore.set(`human:response:${taskId}`, { answer, timestamp: Date.now() }, {
      tags: ['human:response'],
      type: 'human:response',
      source: 'human',
      // M3 修复：归属到当前应答者，避免被其他用户 context:get 跨读
      ownerId: ws._userId,
      ttl: 60000,
    });
    ws.send(JSON.stringify({ type: 'human:responded', taskId }));
  }
}

// ── Tab management ──

/** 'tab:list' — 列出本连接的 PTY tab。 */
function handleTabList(ctx, ws, msg) {
  const { activePTYs } = ctx;
  const tbs = activePTYs.get(ws);
  const list = [];
  if (tbs) {
    for (const [tid, tab] of tbs) {
      list.push({ tabId: tid, cliId: tab.cliId, name: tab.name });
    }
  }
  ws.send(JSON.stringify({ type: 'tab:list', tabs: list }));
}

// ── Context Store messages ──

/** 'set_mode' — 设置会话模式（readonly/normal）。 */
function handleSetMode(ctx, ws, msg) {
  const { ptyPolicy } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'mode:error', 'Insufficient permissions'); return; }
  const { mode } = msg;
  if (mode === 'readonly' || mode === 'normal') {
    ptyPolicy.setMode(ws, mode);
    ws.send(JSON.stringify({ type: 'mode:changed', mode }));
    console.log('[WS] Session mode set to', mode);
  } else {
    // G11：原实现对非法值静默丢弃 —— 前端发错了毫无反馈，属典型黑盒。现在显式回错。
    ws.send(JSON.stringify({
      type: 'mode:error',
      error: `Invalid mode '${mode}'. Expected 'readonly' or 'normal'.`,
    }));
  }
}

// G11：只读模式可查询。原先 readonly 只能「设」不能「读」，
// 前端刷新/重连后无法还原状态，盾牌 UI 只能瞎猜。
/** 'get_mode' — 查询当前会话模式。 */
function handleGetMode(ctx, ws, msg) {
  const { ptyPolicy } = ctx;
  ws.send(JSON.stringify({ type: 'mode:changed', mode: ptyPolicy.getMode(ws) }));
}

/** 'policy:check' — 预检命令/路径是否被策略放行。 */
function handlePolicyCheck(ctx, ws, msg) {
  const { ptyPolicy } = ctx;
  const { command, path: checkPath } = msg;
  if (command) {
    const result = ptyPolicy.checkCLI(command);
    ws.send(JSON.stringify({ type: 'policy:result', command, allowed: result.allowed, reason: result.reason }));
  } else if (checkPath) {
    const result = ptyPolicy.checkPath(checkPath);
    ws.send(JSON.stringify({ type: 'policy:result', path: checkPath, allowed: result.allowed, reason: result.reason }));
  }
}

/** 'policy:reload' — 热重载 .cli-q-policy.json。 */
function handlePolicyReload(ctx, ws, msg) {
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  // Hot-reload: re-read .cli-q-policy.json from disk
  // G1（接口对齐）：命令级策略统一经 policy-service 转发（原直连 mcp/security/policy）
  const { reloadPolicy } = require('../lib/policy-service');
  reloadPolicy();
  ws.send(JSON.stringify({ type: 'policy:reloaded' }));
}

/** 'context:get' — 读取单条 context（M3：仅本人/admin 可见）。 */
function handleContextGet(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanRead(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  const { key } = msg;
  if (!key) return;
  const entry = contextStore.get(key);
  // M3 修复：非本人记录视为不存在（fail-closed），杜绝跨用户读取他人 context。
  const visible = entry && ctxOwnerVisible(entry, ws);
  ws.send(JSON.stringify({ type: 'context:entry', key, entry: visible ? entry : null }));
}

/** 'context:query' — 按 tag/type/source 查询 context（M3：按调用者过滤）。 */
function handleContextQuery(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanRead(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  const { type, tag, source } = msg;
  let results = [];
  if (tag) {
    results = contextStore.findByTag(tag);
  } else if (type) {
    results = contextStore.getAllByType(type);
  } else if (source) {
    results = contextStore.query(e => e.source === source);
  } else {
    results = contextStore.snapshot();
  }
  // M3 修复：按调用者过滤，仅返回本人（或 admin 全量）可见记录
  results = results.filter(e => ctxOwnerVisible(e, ws));
  ws.send(JSON.stringify({
    type: 'context:query:result',
    query: { type, tag, source },
    entries: results.map(e => ({ ...e, value: '[truncated]' })),
    count: results.length,
  }));
}

/** 'context:snapshot' — 全量快照（M3：按调用者过滤）。 */
function handleContextSnapshot(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanRead(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  const snapshot = contextStore.snapshot();
  // M3 修复：按调用者过滤，仅返回本人（或 admin 全量）可见记录
  const visible = snapshot.filter(e => ctxOwnerVisible(e, ws));
  ws.send(JSON.stringify({
    type: 'context:snapshot',
    entries: visible.map(e => ({ ...e, value: '[truncated]' })),
    count: visible.length,
  }));
}

/** 'context:stats' — 查询 context store 统计。 */
function handleContextStats(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanRead(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  ws.send(JSON.stringify({
    type: 'context:stats',
    stats: contextStore.stats,
  }));
}

/** 'context:clear' — 清空 context store（仅 admin）。 */
function handleContextClear(ctx, ws, msg) {
  const { contextStore } = ctx;
  if (!wsCanWrite(ws)) { wsReject(ws, 'error', 'Insufficient permissions'); return; }
  // 批次A-8（审查v4）：context store 是全员的编排记忆，全局清空收敛为 admin——
  // 否则任一 workspaces:write 角色可清空影响全员。
  if (ws._role !== 'admin') {
    ws.send(JSON.stringify({ type: 'error', error: 'context:clear 仅管理员可执行' }));
    return;
  }
  contextStore.clear();
  ws.send(JSON.stringify({ type: 'context:cleared' }));
}

/** 'ping' — 回声客户端时间戳（延迟测量）。 */
function handlePing(ctx, ws, msg) {
  // Echo back the client timestamp for latency measurement
  const response = { type: 'pong' };
  if (msg.ts) response._echo = msg.ts;
  ws.send(JSON.stringify(response));
}

// ============================================================
// 内置消息类型注册表（Phase 2 M2：类型 → handler，行为与原 switch 逐 case 等价）
// ============================================================
registerWSHandler('launch', handleLaunch, { permission: 'workspaces:write', description: '启动 PTY 终端（支持重挂孤儿 tab）' });
registerWSHandler('input', handleInput, { permission: 'workspaces:write', description: '向 PTY 写入输入（限长 256KB）' });
registerWSHandler('resize', handleResize, { description: '调整 PTY 尺寸' });
registerWSHandler('signal', handleSignal, { permission: 'workspaces:write', description: '向 PTY 进程发送 POSIX 信号' });
registerWSHandler('kill', handleKill, { permission: 'workspaces:write', description: '终止单个/全部 PTY tab' });
registerWSHandler('agent:launch', handleAgentLaunch, { permission: 'workspaces:write', description: '启动 headless CLI Agent（白名单 + deny 注入）' });
registerWSHandler('agent:input', handleAgentInput, { permission: 'workspaces:write', description: '向 agent PTY 写入输入（限长 256KB）' });
registerWSHandler('agent:kill', handleAgentKill, { permission: 'workspaces:write', description: '终止指定 agent 会话' });
registerWSHandler('agent:list', handleAgentList, { description: '列出本连接 agent 会话' });
registerWSHandler('workflow:start', handleWorkflowStart, { permission: 'workspaces:write', description: '启动线性 DAG 工作流' });
registerWSHandler('workflow:run', handleWorkflowRun, { permission: 'workspaces:write', description: '运行并发任务工作流' });
registerWSHandler('workflow:addTask', handleWorkflowAddTask, { permission: 'workspaces:write', description: '向最近一次 run 追加任务' });
registerWSHandler('workflow:cancel', handleWorkflowCancel, { permission: 'workspaces:write', description: '取消指定/最近工作流' });
registerWSHandler('agent:msg', handleAgentMsg, { permission: 'workspaces:write', description: '向 workflow agent 投递消息' });
registerWSHandler('de:register', handleDeRegister, { permission: 'workspaces:write', description: '注册数字员工' });
registerWSHandler('de:unregister', handleDeUnregister, { permission: 'workspaces:write', description: '注销数字员工（仅 owner/admin）' });
registerWSHandler('de:team-status', handleDeTeamStatus, { permission: 'workspaces:read', description: '查询数字员工团队状态（需登录）' });
registerWSHandler('de:dispatch', handleDeDispatch, { permission: 'workspaces:write', description: '派发任务给数字员工角色' });
registerWSHandler('human:respond', handleHumanRespond, { permission: 'workspaces:write', description: '人类应答写入 context store' });
registerWSHandler('tab:list', handleTabList, { description: '列出本连接 PTY tab' });
registerWSHandler('set_mode', handleSetMode, { permission: 'workspaces:write', description: '设置会话模式（readonly/normal）' });
registerWSHandler('get_mode', handleGetMode, { description: '查询当前会话模式' });
registerWSHandler('policy:check', handlePolicyCheck, { description: '预检命令/路径是否被策略放行' });
registerWSHandler('policy:reload', handlePolicyReload, { permission: 'workspaces:write', description: '热重载 .cli-q-policy.json' });
registerWSHandler('context:get', handleContextGet, { permission: 'workspaces:read', description: '读取单条 context（M3 可见性过滤）' });
registerWSHandler('context:query', handleContextQuery, { permission: 'workspaces:read', description: '按 tag/type/source 查询 context' });
registerWSHandler('context:snapshot', handleContextSnapshot, { permission: 'workspaces:read', description: 'context 全量快照（M3 过滤）' });
registerWSHandler('context:stats', handleContextStats, { permission: 'workspaces:read', description: 'context store 统计' });
registerWSHandler('context:clear', handleContextClear, { permission: 'workspaces:write', description: '清空 context store（仅 admin）' });
registerWSHandler('ping', handlePing, { description: '回声客户端时间戳（延迟测量）' });

module.exports = { dispatchWSMessage, registerWSHandler };