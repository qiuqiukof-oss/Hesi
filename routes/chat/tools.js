/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Chat Tools — AI tool registry + execution engine
//
// Manages the tool registry (declarative tool definitions),
// MCP bridge tool dispatching, token truncation, and rate
// limiting for AI tool call chains.
// ============================================================

const crypto = require('crypto');
const fs = require('fs');
const { ToolRegistry, LRUCache, ToolResultTruncator, TierTokenBucketMap, classifyError } = require('../ai-tools');
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { resolveTier, rateLimitPolicy } = require('../../lib/policy-service');
// A/B 文件工具沙箱：按已认证身份计算 AI 工具作用域根（个人沙箱 / 全局）单一事实源
const { resolveToolBaseDir } = require('../../lib/workspace');
// Phase2 (P0-1#2)：按角色闸禁 RCE/写文件工具，复用 RBAC 单一事实源。
const rbac = require('../../lib/auth/rbac');
const { registerAll } = require('../ai-tools/builtin');
const experience = require('../../lib/experience/store');
const sideload = require('../../lib/file-sideload');
// M3 (v0.3.1): 跨 executeToolCall 实例的「本请求内工具曾失败」标记（requestId 维度）
const requestFailures = new Map();
const { mcpToolDefinitions, callMCPTool } = require('../../mcp/bridge');
// P0-2: 复用 mcp/security 命令策略层，避免 chat AI 路径的 MCP 分支绕过
// protectTool 的 blocklist（session_write 写入交互式终端会执行命令）。
// G1（接口对齐）：命令级策略统一经 policy-service 转发（原直连 mcp/security/policy）
const { checkCommand } = require('../../lib/policy-service');

// ── Registry & infrastructure ──
const toolRegistry = new ToolRegistry();
const localAgentRegistry = require('../../lib/local-agent-registry');
const toolCache = new LRUCache(50, 5 * 60 * 1000);
// M2a (v0.3.1): 只读工具结果缓存（降耗）。独立实例，避免与 web_search 的 toolCache 互相干扰。
const toolResultCache = new LRUCache(200, 10 * 60 * 1000);

// v0.3.1 A2：exec 长输出头 30% 尾 70% 截断（错误/结果多在尾部）
const EXEC_OUTPUT_MAX = parseInt(process.env.HESI_EXEC_OUTPUT_MAX, 10) || 12000;
function truncateExecOutput(text) {
  if (typeof text !== 'string' || text.length <= EXEC_OUTPUT_MAX) return text;
  const headLen = Math.floor(EXEC_OUTPUT_MAX * 0.3);
  const tailLen = EXEC_OUTPUT_MAX - headLen;
  const head = text.slice(0, headLen);
  const tail = text.slice(-tailLen);
  const omitted = text.length - EXEC_OUTPUT_MAX;
  return `${head}\n\n... [中间省略 ${omitted} 字符] ...\n\n${tail}`;
}

// 仅缓存纯只读、无副作用的 registry 工具；写/副作用工具一律不缓存，且执行后清空本缓存。
const CACHEABLE_TOOLS = new Set([
  'read_file', 'web_fetch', 'get_self_info', 'list_clis',
]);

// M2a (v0.3.1) 缓存键修复：原始实现用 sha1(JSON.stringify(args))，对可选参数
// (如 read_file 的 encoding 默认 utf8) 与路径写法(./pkg vs pkg) 过于敏感，
// 导致「同一文件两次读取」因 args 形态细微差异而 miss。改为语义化稳定键：
// 路径归一化(去 ./、解析 ..、小写)、忽略 encoding 默认值、web_fetch 归一化 URL。
function _normPath(p) {
  if (!p) return '';
  const out = [];
  for (const s of String(p).replace(/\\/g, '/').split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') { if (out.length) out.pop(); continue; }
    out.push(s);
  }
  return out.join('/').toLowerCase();
}
function cacheKeyOf(name, args, userId) {
  // M1 修复（工具缓存跨用户）：缓存键必须携带调用者身份，否则不同用户的同名只读工具
  // 结果会串读（例如 userA 读 "notes.txt" 命中 userB 同路径文件内容的缓存）。
  const owner = userId != null ? String(userId) : 'anon';
  let inner;
  switch (name) {
    case 'read_file': {
      const enc = (args && (args.encoding || 'utf8')) || 'utf8';
      // v0.3.1 A1：offset/limit 分段读取必须进缓存键，否则不同段命中同一缓存
      const seg = args && (args.offset || args.limit) ? `:${args.offset || 0}+${args.limit || 0}` : '';
      // P2.7 fileHash 脏检查：mtime+size 进缓存键——文件在 TTL 内被修改，
      // stamp 变化 → 缓存自动失效重读（防「缓存与磁盘实际态脱节」）
      let stamp = '';
      const p = args && args.path;
      if (p) {
        try {
          const st = fs.statSync(p);
          stamp = `|${Math.round(st.mtimeMs)}|${st.size}`;
        } catch { /* 文件不存在/不可读 → 无 stamp（退化为旧 key） */ }
      }
      inner = `read_file:${  _normPath(p)  }${enc !== 'utf8' ? `:${  enc}` : ''  }${seg}${stamp}`;
      break;
    }
    case 'web_fetch': {
      const url = (args && args.url) || '';
      try {
        const u = new URL(url);
        u.hash = '';
        u.searchParams.sort();
        inner = `web_fetch:${  u.toString().toLowerCase()}`;
      } catch { inner = `web_fetch:${  url.toLowerCase()}`; }
      break;
    }
    case 'get_self_info':
    case 'list_clis':
      inner = `${name  }:`;
      break;
    default:
      inner = `${name  }:${  crypto.createHash('sha1').update(JSON.stringify(args)).digest('hex')}`;
  }
  return `u:${owner}:${inner}`;
}
const toolTruncator = new ToolResultTruncator(4000);
// 限流（G7 档位化）：工具调用频率按三档分别配置容量/补充速率，参数取自
// lib/permission-tier 的 rateLimitPolicy（单一事实源），与默认档现网实际值逐字节一致，
// 保证未切换档位的用户零行为变化。按 requestId 隔离避免多会话相互饿死（P2-3）。
function _tierRateParams(tierId) {
  const p = rateLimitPolicy(resolveTier({ mode: tierId }));
  return { max: p.toolMaxTokens, refill: p.toolRefillRate, interval: p.toolRefillIntervalMs };
}
const toolRateLimiter = new TierTokenBucketMap({
  default: _tierRateParams('default'),
  deny: _tierRateParams('deny'),
  open: _tierRateParams('open'),
});

// Register all built-in tools
registerAll(toolRegistry, { cache: toolCache, rateLimiter: toolRateLimiter });

// Build OpenAI function-calling format tool definitions
const QCLI_TOOLS = toolRegistry.definitions;

// Merge MCP Bridge Tools (session + cli_discover + browser)
QCLI_TOOLS.push(...mcpToolDefinitions);

// Merge Local Agent Tools（C 方案，定义见下方 LOCAL_TOOL_DEFINITIONS）— 延迟到
// 常量初始化后统一 push，避免「Cannot access before initialization」。
// QCLI_TOOLS.push(...LOCAL_TOOL_DEFINITIONS);  // ↓ 移到 LOCAL_TOOL_DEFINITIONS 定义之后

// P2 工具生态：QCLI_TOOLS 曾是一次性快照 —— 插件在 PluginLoader 扫描阶段注册的
// 工具永远进不来（对 LLM 不可见 = 等于没装）。这里订阅注册事件，就地 push 进
// **同一个数组实例**：所有既有 `tools || QCLI_TOOLS` 的引用都会自动看到新工具，
// 无需改调用方。
const _toolSubscribers = [];
toolRegistry.onRegister((tool) => {
  QCLI_TOOLS.push({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  });
  for (const fn of _toolSubscribers) {
    try { fn(tool); } catch { /* 订阅者自己的问题不该影响注册 */ }
  }
});

// 插件卸载 / 热重载：同步把工具从快照里摘掉，否则 LLM 仍会看到一个已经没有
// execute 的幽灵工具，调用时报 "Unknown tool"。
toolRegistry.onUnregister((name) => {
  const i = QCLI_TOOLS.findIndex((t) => t && t.function && t.function.name === name);
  if (i >= 0) QCLI_TOOLS.splice(i, 1);
  for (const fn of _toolSubscribers) {
    try { fn(null); } catch { /* 同上 */ }
  }
});

/** 供下游（如 plan 步骤工具子集缓存）在工具集变化时失效自己的缓存。 */
function onToolsChanged(fn) {
  if (typeof fn === 'function') _toolSubscribers.push(fn);
}

// ── MCP tool name set for quick lookup ──
const MCP_TOOL_NAMES = new Set([
  'session_create', 'session_write', 'session_read',
  'session_signal', 'session_resize', 'session_kill', 'session_list',
  // 共享终端协作（shared-cli-ai-collab）：操作「用户已邀请 AI 协作」的真实 CLI 终端
  'session_collab', 'session_collab_confirm', 'session_cli',
  'cli_discover',
  'browser_ping', 'browser_connect', 'browser_navigate',
  'browser_screenshot', 'browser_click', 'browser_type',
  'browser_evaluate', 'browser_console', 'browser_list_tabs',
  'browser_switch_tab', 'browser_info', 'browser_network',
  // P3: Browser Farm
  'browser_farm_list', 'browser_farm_create', 'browser_farm_switch', 'browser_farm_close',
  // P3: DOM Diff
  'browser_dom_snapshot', 'browser_dom_diff',
  // P3: Form Auto-fill
  'browser_detect_forms', 'browser_fill_forms',
  // P3: Accessibility
  'browser_accessibility',
]);

// ── Tools that should skip token truncation ──
const SKIP_TRUNCATE_NAMES = new Set([
  'write_file', 'web_fetch', 'rebuild_frontend',
  'agent_delegate', 'agent_start', 'agent_poll', 'agent_send', 'agent_cancel', 'agent_list',
  'agent_callbacks',
  'workflow_start', 'workflow_status', 'workflow_add_task',
]);

// Phase2 (P0-1#2)：RCE / 任意落盘类工具 —— 仅放行持有 workspaces:write 的角色
// （admin/user）。viewer/guest 即便经上游 noTools 漏放或直接调用本入口，也会被挡下，
// 杜绝经 LLM 工具链触发 RCE（exec_terminal/session_write/execute_cli）或篡改文件（write_file）。
const EXEC_WRITE_TOOLS = new Set([
  'exec_terminal', 'write_file', 'session_write', 'execute_cli',
  // P3-1（2026-08-12）：CLI Agent 委派/异步启动同样属 RCE 类，须按 workspaces:write 硬闸；
  // 非 admin 可用，但执行 cwd 已锁进个人 workspace（见 agent-pool.start / executeAgent）。
  'agent_delegate', 'agent_start',
]);

// ── 本地代理工具定义（C 方案）：注入 QCLI_TOOLS，让 AI 在员工有在线代理时可见 ──
// 工具面覆盖员工本机的 terminal / 文件读写 / 列目录 / 搜索；执行边界由代理侧三档权限约束。
const LOCAL_TOOL_DEFINITIONS = [
  {
    name: 'local_terminal',
    description: '在【你本机】执行终端命令并返回输出（需本地代理在线）。用于操作你自己电脑上的文件/程序、运行脚本、排查环境。命令默认在本地工作区目录执行。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的终端命令' },
        timeout: { type: 'number', description: '超时毫秒，默认 30000，最大 60000' },
        cwd: { type: 'string', description: '工作目录（相对本地代理工作区）' },
      },
      required: ['command'],
    },
  },
  {
    name: 'local_read_file',
    description: '读取【你本机】文件内容（需本地代理在线）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（相对本地代理工作区）' },
        encoding: { type: 'string', description: '编码，默认 utf8' },
      },
      required: ['path'],
    },
  },
  {
    name: 'local_write_file',
    description: '写入【你本机】文件（需本地代理在线）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（相对本地代理工作区）' },
        content: { type: 'string', description: '写入内容' },
        encoding: { type: 'string', description: '编码，默认 utf8' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'local_list_files',
    description: '列出【你本机】目录内容（需本地代理在线）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录路径（相对本地代理工作区）' },
      },
      required: ['path'],
    },
  },
  {
    name: 'local_search_files',
    description: '在【你本机】递归搜索文件名包含关键字的文件（需本地代理在线）。',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '文件名关键字（不区分大小写）' },
        path: { type: 'string', description: '起始目录（默认本地工作区）' },
      },
      required: ['pattern'],
    },
  },
];

// 定义就绪后再合并进 QCLI_TOOLS（避免在 const 初始化前引用导致 TDZ 报错）。
// 本地代理工具定义是「注册表层」格式 {name, description, parameters}，必须包裹成
// OpenAI function-calling 标准格式 {type:'function', function:{...}} 才能被 LLM 识别；
// 否则会以畸形条目（缺 type/function 包裹）发给 OpenAI → 400
// 「tools[N].function: missing field parameters」。
QCLI_TOOLS.push(...LOCAL_TOOL_DEFINITIONS.map((t) => ({ type: 'function', function: t })));

/**
 * 把任意形状的工具定义规整为 OpenAI function-calling 格式，并确保 function.parameters 永不为空。
 * 兜底防止任一工具缺 parameters 导致 OpenAI 400（tools[N].function: missing field parameters）。
 * - 已是 {type:'function', function:{...}}：仅补 parameters 默认。
 * - 注册表层 {name, description, parameters}：包裹成标准格式。
 * - 无法识别（无 name 无 function）：丢弃，避免污染请求体。
 * 与 Anthropic 路径的 `t.function.parameters || { type:'object', properties:{} }` 兜底哲学一致。
 * @param {object} t
 * @returns {object|null}
 */
function normalizeToolForLLM(t) {
  let fn;
  if (t && t.function && typeof t.function === 'object') {
    fn = { ...t.function };
  } else if (t && typeof t.name === 'string') {
    fn = { name: t.name, description: t.description, parameters: t.parameters };
  } else {
    return null;
  }
  if (!fn.parameters || typeof fn.parameters !== 'object') {
    fn.parameters = { type: 'object', properties: {} };
  }
  return { type: 'function', function: fn };
}

/** @param {Array} arr @returns {Array} 规整后的工具数组（已剔除畸形条目） */
function normalizeToolsForLLM(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map(normalizeToolForLLM).filter(Boolean);
}

/**
 * Execute a tool call — dispatches to registry or MCP bridge with truncation + metric broadcast.
 * @param {string} name - Tool name
 * @param {object} args - Tool arguments
 * @param {Function} [broadcastFn] - WebSocket broadcast for frontend metrics
 * @param {string} [requestId] - 每请求隔离标识，用于限流桶归属（P2-3）
 * @param {string} [sessionId] - 记忆会话标识，透传给文件写类工具做副作用快照（Phase 2）
 * @returns {Promise<string>}
 */
/**
 * 本地代理工具路由（C 方案）：把 local_* 调用经 registry 发往员工机薄代理，
 * 流式 chunk 通过 broadcastFn 推给前端，tool:result 时返回最终结果。
 * @returns {Promise<string>}
 */
async function executeLocalTool(name, args, broadcastFn, requestId, sessionId, tierCfg, userId, role, emitToolEvent) {
  const _role = (typeof role === 'string' && role) || 'guest';
  if (_role !== 'admin' && !rbac.can(_role, 'workspaces:write')) {
    if (emitToolEvent) emitToolEvent('tool_call_error', { error: 'role-denied' });
    return `[Permission Error] 角色 ${_role} 无权调用 ${name}（需 workspaces:write）`;
  }
  if (!localAgentRegistry.isOnline(userId)) {
    if (emitToolEvent) emitToolEvent('tool_call_error', { error: 'no-agent' });
    return `[Local Agent] 你的设备本地代理未连接。请在员工机启动 Hesi 本地代理（设置页「本地代理」取令牌）后重试。`;
  }
  const cid = requestId || `la-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const msg = await localAgentRegistry.sendAndAwait(userId, {
      type: 'tool:exec', name, args: args || {}, id: cid, requestId: cid,
    }, {
      timeout: Number(process.env.HESI_LOCAL_AGENT_TIMEOUT_MS) || 60000,
      onChunk: (chunk) => {
        if (broadcastFn) broadcastFn({ type: 'mcp_output', requestId: cid, content: chunk });
      },
    });
    if (msg && msg.error) {
      if (emitToolEvent) emitToolEvent('tool_call_error', { error: msg.error });
      return `[Local Agent] ${msg.error}`;
    }
    return msg && msg.result != null ? String(msg.result) : '';
  } catch (err) {
    if (emitToolEvent) emitToolEvent('tool_call_error', { error: err.message });
    if (err.message === 'NO_AGENT') return `[Local Agent] 设备未连接`;
    if (err.message === 'AGENT_TIMEOUT') return `[Local Agent] 执行超时（>60s）`;
    return `[Local Agent Error] ${err.message}`;
  }
}

async function executeToolCall(name, args, broadcastFn, requestId, metrics, sessionId, tierCfg, userId, role, llmCtx) {
  const _tcStart = Date.now();
  let _hgId = null; // Hesigit 当前工具调用事件 id（单点捕获）

  // Emit tool_call_start SSE event for frontend tracking
  const emitToolEvent = (eventType, extra = {}) => {
    if (!broadcastFn) return;
    broadcastFn({
      type: 'mcp_metric',
      data: {
        t: new Date().toLocaleTimeString('en-US', { hour12: false }),
        ev: eventType,
        tool: name,
        args: eventType === 'tool_call_start' ? JSON.stringify(args).slice(0, 200) : undefined,
        durMs: Date.now() - _tcStart,
        ...extra,
      },
    });
    // ── Hesigit 黑匣子：单点捕获工具调用/结果（失败不影响工具执行）──
    try {
      const _hg = require('../../lib/hesigit/logger');
      const _taskId = sessionId || requestId;
      if (eventType === 'tool_call_start') {
        _hgId = _hg.log('tool.call', { tool: name, args: JSON.stringify(args).slice(0, 1000) }, { taskId: _taskId, actor: 'agent' });
      } else if (eventType === 'tool_call_end') {
        _hg.log('tool.result', { tool: name, ok: true, cached: !!extra.cached, durMs: extra.durMs }, { taskId: _taskId, actor: 'agent', parentId: _hgId });
      } else if (eventType === 'tool_call_error') {
        _hg.log('tool.result', { tool: name, ok: false, error: extra.error || 'error' }, { taskId: _taskId, actor: 'agent', parentId: _hgId });
      }
    } catch (_e) { /* flight recorder must never break tool path */ }
  };

  emitToolEvent('tool_call_start');

  // ── 本地代理工具（C 方案）：local_ 前缀，路由到员工机薄代理执行 ──
  // 角色闸与服务器侧 exec/write 工具一致（workspaces:write），但执行发生在
  // 员工本机，由代理自己的三档权限 + 工作区边界二次约束。
  if (name.startsWith('local_')) {
    return executeLocalTool(name, args, broadcastFn, requestId, sessionId, tierCfg, userId, role, emitToolEvent);
  }

  // Phase2 (P0-1#2)：RCE / 写文件类工具按角色硬闸（纵深防御）。
  // 仅在角色缺 workspaces:write 时拦截；admin 直通，user 经 rbac 判定放行，viewer/guest 拒绝。
  // 即便上游 noTools 漏放或外部直连本入口，也能挡住恶意工具链。
  if (EXEC_WRITE_TOOLS.has(name)) {
    const _role = (typeof role === 'string' && role) || 'guest';
    if (_role !== 'admin' && !rbac.can(_role, 'workspaces:write')) {
      const denyMsg = `[Permission Error] 角色 ${_role} 无权调用 ${name}（需 workspaces:write）`;
      emitToolEvent('tool_call_error', { error: 'role-denied' });
      return denyMsg;
    }
  }

  // M2a (v0.3.1): 只读工具结果缓存检查。命中直接返回（跳过 registry/MCP 执行），降重算。
  const _isReadOnly = CACHEABLE_TOOLS.has(name);
  let _cacheKey = null;
  if (process.env.HESI_TOOL_CACHE !== '0' && _isReadOnly) {
    _cacheKey = cacheKeyOf(name, args, userId);
    const cached = toolResultCache.get(_cacheKey);
    if (cached !== null && cached !== undefined) {
      console.log('[tool-cache] HIT', name, _cacheKey.slice(0, 16));
      emitToolEvent('tool_cache_hit');
      // M5 (v0.3.1): 累加工具复用次数到 request-scoped metrics（轮末统一广播）。
      if (metrics) metrics.toolCacheHits++;
      emitToolEvent('tool_call_end', { durMs: Date.now() - _tcStart, cached: true });
      return cached;
    }
  }

  // ── MCP Bridge Tools ──
  if (MCP_TOOL_NAMES.has(name)) {
    // P0-2: 命令类 MCP 工具过 blocklist。session_write 的 input 会进入交互式
    // 终端执行，必须与 mcp/security/index.js 的 protectTool 一致地走 checkCommand，
    // 否则 chat AI 路径可绕过命令策略执行危险命令。
    if ((name === 'session_write' || name === 'execute_cli') && args) {
      const input = args.command || args.input || '';
      const _tier = tierCfg && tierCfg.tier;
      const policyCheck = checkCommand(input, { tier: _tier });
      if (!policyCheck.allowed) {
        emitToolEvent('tool_call_error', { error: policyCheck.reason });
        return `[MCP Error] Policy denied: ${policyCheck.reason}`;
      }
    }
    const mcpStart = Date.now();
    try {
      const mcpResult = await callMCPTool(name, args);
      emitToolEvent('tool_call_end', { durMs: Date.now() - mcpStart });
      toolResultCache.clear(); // M2a: 副作用工具执行后清空只读缓存，保证后续只读读到最新
      return mcpResult;
    } catch (err) {
      emitToolEvent('tool_call_error', { error: err.message });
      return `[MCP Error] ${err.message}`;
    }
  }

  // ── Registry Tools ──
  if (toolRegistry.has(name)) {
    try {
      // A/B 文件工具沙箱：基于已认证身份算一次作用域根（个人沙箱 / 全局），
      // 透传给工具 handler → 内部 API body.baseDir，/tools/* 内部请求分支采信。
      const baseDir = resolveToolBaseDir({ role, userId });
      let result = await toolRegistry.execute(name, args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx);
      // 放宽截断阈值：原 2000 字符过小，read_file / exec_terminal 等输出动辄被截断，
      // 造成 AI 拿到残缺结果（也是一种"限制"）。20000 字符内原样返回，超出再走 token 感知截断。
      if (!SKIP_TRUNCATE_NAMES.has(name) && typeof result === 'string' && result.length > 20000) {
        if (name === 'read_file' && sideload.shouldSideload(result)) {
          // v0.3.1 A1：大文件侧载（头部+结构摘要+分段读提示），代替截断丢信息
          result = sideload.sideloadFileResult(result, args && args.path);
        } else if (name === 'exec_terminal') {
          // v0.3.1 A2：exec 长输出单独阈值，头 30% + 尾 70% 截断（错误多在尾部）
          result = truncateExecOutput(result);
        } else {
          result = toolTruncator.truncate(result);
        }
      }
      // M2a (v0.3.1): 只读工具结果写入缓存；写/副作用工具执行后清空，保证后续只读读到最新。
      if (_isReadOnly && _cacheKey) toolResultCache.set(_cacheKey, result);
      else toolResultCache.clear();
      // M3 (v0.3.1): 若本请求内该工具曾失败，记录修复（Reflexion-lite）
      if (process.env.HESI_EXPERIENCE !== '0' && requestId) {
        const s = requestFailures.get(requestId);
        if (s && s.has(name)) {
          try { experience.recordFix(name, '', '本轮重试成功'); } catch {}
          s.delete(name);
          if (s.size === 0) requestFailures.delete(requestId);
        }
      }
      emitToolEvent('tool_call_end', { durMs: Date.now() - _tcStart });
      return result;
    } catch (err) {
      const e = classifyError(err);
      // M3 (v0.3.1): 经验库 — 记录失败并检索历史相似修复，注入给 LLM 降重试
      let extraHint = '';
      try {
        if (process.env.HESI_EXPERIENCE !== '0') {
          experience.recordFailure(name, args, e.message);
          if (requestId) {
            const s = requestFailures.get(requestId) || new Set();
            s.add(name);
            requestFailures.set(requestId, s);
            if (requestFailures.size > 1000) requestFailures.clear();
          }
          const sim = experience.findSimilar(name, e.message, 1)[0];
          if (sim && sim.fix) {
            extraHint = `\n💡 历史经验：上次同类失败因「${sim.fix.fixDesc}」解决（原错误：${String(sim.error).slice(0, 80)}）`;
            console.log('[experience] HIT', name);
            emitToolEvent('experience_hit');
            // M5 (v0.3.1): 累加经验命中到 request-scoped metrics（轮末统一广播）。
            if (metrics) metrics.experienceHits++;
          }
        }
      } catch (expErr) { /* 经验库降级静默 */ }
      emitToolEvent('tool_call_error', { error: e.message });
      return `[${e.type}] ${e.message}${extraHint}`;
    }
  }

  emitToolEvent('tool_call_error', { error: 'Unknown tool' });
  return `Unknown tool: ${name}`;
}

/**
 * 2026-08-14：按全局功能开关返回「给 LLM 可见」的工具集。
 * 关闭某单页入口（如进销存）时，对应工具名前缀（inventory_/kb_）从可见集中剔除
 * —— AI 不感知该功能（不进 prompt schema → 省 token），且天然不可被调用。
 * @param {string[]} [unlockTools] - skill-scoped 白名单：当前会话命中的 SKILL 声明
 *   的工具名集合（场景包解锁）。这些工具即使被 feature-flags 关闭也保留可见
 *   ——「不用该 SKILL 时禁止，使用该 SKILL 时触发白名单」。
 * @param {string} [tier] - 档位：'open' 时跳过 feature-flags 过滤（返回全量工具）。
 *   由 routes/chat/index.js 从 req._hesiTierCfg.tier 传入。
 * @returns {Array} 过滤后的工具定义数组
 */
function getChatToolDefs(unlockTools, tier) {
  const { disabledToolPrefixes } = require('../../lib/feature-flags');
  const prefixes = disabledToolPrefixes(tier);
  if (!prefixes.length) return QCLI_TOOLS;
  const unlock = Array.isArray(unlockTools) ? new Set(unlockTools) : null;
  return QCLI_TOOLS.filter((t) => {
    const name = (t && ((t.function && t.function.name) || t.name)) || '';
    if (unlock && unlock.has(name)) return true; // 命中 skill 的场景工具豁免关闭
    return !prefixes.some((p) => name.startsWith(p));
  });
}

module.exports = {
  toolRegistry,
  QCLI_TOOLS,
  MCP_TOOL_NAMES,
  executeToolCall,
  executeLocalTool,
  localAgentRegistry,
  toolRateLimiter,
  onToolsChanged,
  normalizeToolsForLLM,
  getChatToolDefs,
};
