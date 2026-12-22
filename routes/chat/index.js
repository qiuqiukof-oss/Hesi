/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Chat Route — Entry Point (extracted from routes/chat.js)
//
// Orchestrates the AI chat functionality:
// - POST /api/chat — SSE streaming chat with OpenAI/Anthropic
// - GET /api/chat/status — Check AI configuration status
// - POST /api/chat/tools — Non-streaming tool execution
//
// Sub-modules:
//   utils.js            — Shared helpers (URL, token, error)
//   tools.js            — Tool registry + execution engine
//   stream-openai.js    — OpenAI SSE streaming
//   stream-anthropic.js — Anthropic SSE streaming
// ============================================================

const express = require('express');
const { trimHistory, safeApiError, buildApiUrl, estimateTokenCount, capToolRounds, contextOptsFrom } = require('./utils');
const { executeToolCall, normalizeToolsForLLM, getChatToolDefs } = require('./tools');
const { pruneToolContext } = require('./token-budget');
const { streamOpenAIWithTools } = require('./stream-openai');
const { streamAnthropicWithTools, parseAnthropicStream, buildAnthropicConversation } = require('./stream-anthropic');
const { resolveForChat } = require('../../lib/llm-provider/provider-client');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../../lib/http-error');
const quotaState = require('../../lib/llm-provider/quota-state');
const { injectAttachments } = require('./attachments');
const { runDiscussion } = require('./discuss');
const { runPlanTurn } = require('./plan-turn');
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { resolveTier } = require('../../lib/policy-service');
const rbac = require('../../lib/auth/rbac');
const { supportsReasoning } = require('./reasoning-config'); // 推理模型温度守卫（与 stream-*.js 对齐）
const { getWorkspace } = require('../../lib/workspace');
const { sharedCliBridge } = require('../../lib/shared-cli-bridge');

// 本地 LLM 默认 baseUrl 从 env 读取（HESI_LLM_BASE_URL，默认 Ollama 11434），
// 不硬编码端口（用户本地 LLM 部署端口各异：LM Studio 1234 / Ollama 11434 / vLLM 自定义等）。
// 见 lib/llm/url.js 的规范。
const DEFAULT_LOCAL_LLM_BASE = process.env.HESI_LLM_BASE_URL || 'http://localhost:11434';
const { recordCompact } = require('./metrics'); // P1.5: 上下文压缩计数累加
// Long-term memory subsystem (M4): archive + recall + compaction. Importing the
// facade only — internal modules stay encapsulated.
const MemoryStore = require('../../lib/memory');
const { recallPlans } = require('../ai-tools/plan-rag-recall');
const memoryConfig = require('../../lib/memory/config');
const { ContextWindowManager } = require('../../lib/context-window');
const cwManager = new ContextWindowManager();

// 默认采样温度：与 stream-openai.js / stream-anthropic.js 保持一致（参考 opencode / WorkBuddy 默认 0.7）。
// env HESI_LLM_TEMPERATURE 可覆盖。非流式路径（Plan 自动执行器 / /api/chat/tools）同样适用。
const _tempEnv = Number(process.env.HESI_LLM_TEMPERATURE);
const LLM_TEMPERATURE = Number.isFinite(_tempEnv) && _tempEnv > 0 ? _tempEnv : 0.7;
// 个性化注入助手（Persona / Role / Custom Instructions / Language）
const { composePersonalization } = require('./personalization');

// ============================================================
// Non-streaming chat with tool support (for MCP ai_chat)
// ============================================================

// Timeout constants (ms)
const AI_API_FETCH_TIMEOUT = 180_000;  // 单轮 API 调用超时 3 分钟（P3-2，原 120s 偏紧）
// 非流式工具链总超时：默认 3 分钟，env HESI_CHAIN_TIMEOUT_MS 可调
// （复杂任务建议 900-3600s；AI 讨论+一键执行长任务原 180s 易提前终止）。
const NON_STREAMING_CHAIN_TIMEOUT = (() => {
  const v = Number(process.env.HESI_CHAIN_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 180_000;
})();

// 生成每请求隔离标识（限流桶归属，P2-3）
function _newRequestId() {
  return `chat-${  Date.now().toString(36)  }-${  Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Execute a non-streaming chat with tool support.
 * Dispatches to OpenAI or Anthropic based on provider.
 *
 * @param {object[]} messages - Chat messages
 * @param {string} apiKey - API key
 * @param {string} [model] - Model name
 * @param {string} provider - 'openai' or 'anthropic'
 * @param {string} [baseUrl] - Custom API base URL
 * @param {Function} [broadcastFn] - WebSocket broadcast for metrics
 * @returns {Promise<{content: string, toolCalls: number, usage: object|null, timedout?: boolean}>}
 */
async function nonStreamingChat(messages, apiKey, model, provider, baseUrl, broadcastFn, sessionId, tools, tierCfg, req) {
  const deadline = Date.now() + NON_STREAMING_CHAIN_TIMEOUT;
  if (provider === 'anthropic') {
    return nonStreamingAnthropic(messages, apiKey, model, baseUrl, broadcastFn, deadline, sessionId, tools, tierCfg, req);
  }
  return nonStreamingOpenAI(messages, apiKey, model, baseUrl, broadcastFn, deadline, sessionId, tools, tierCfg, req);
}

async function nonStreamingOpenAI(messages, apiKey, model, baseUrl, broadcastFn, deadline, sessionId, tools, tierCfg, req) {
  // 本地/内网回退时（baseUrl 为回环 或 显式 local-model 或 RELAXED 强制），
  // 模型名空则回落 HESI_LOCAL_MODEL 或 'local-model'，避免把 'gpt-4o-mini' 发给本地服务报错
  // （与 stream-openai.js 一致）。
  const _isLocalFallback = /^(https?:\/\/)?(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|$)/.test(baseUrl || '')
    || model === 'local-model' || !!process.env.HESI_LLM_RELAXED;
  const modelName = (model && model.trim())
    ? model.trim()
    : (_isLocalFallback ? (process.env.HESI_LOCAL_MODEL || 'local-model') : 'gpt-4o-mini');
  const url = buildApiUrl(baseUrl, 'https://api.openai.com/v1', '/chat/completions');
  const requestId = _newRequestId();
  const toolDefs = tools || getChatToolDefs(undefined, tierCfg && tierCfg.tier);

  let currentMessages = [...messages];
  let toolCallCount = 0;
  // 对齐流式 stream-*.js:100/389：复用同一 env 变量 HESI_LLM_MAX_TOOL_ROUNDS（默认 50、可配）。
  // 原硬编码 10 与流式不一致，是 Plan 执行器 Track B 长任务「易停/假完成」的头号真因。
  const maxToolRounds = Number(process.env.HESI_LLM_MAX_TOOL_ROUNDS) || 50;

  while (toolCallCount < maxToolRounds) {
    // ── Total chain timeout check ──
    if (Date.now() > deadline) {
      return {
        content: '工具调用总超时（3 分钟），已返回部分结果',
        toolCalls: toolCallCount,
        usage: null,
        timedout: true,
        messages: currentMessages,
      };
    }

    // 与流式 doModelCall 对齐（stream-openai.js:370/374）：每轮（含首轮）按权限档位裁剪历史 + 封顶工具轮，
    // 防止非流式多轮工具循环（Plan 执行器 Track B / /api/chat/tools）形成「上下文雪球」撞上限/截断。
    {
      const _nsCtx = contextOptsFrom(tierCfg, { effectiveContext: cwManager.effectiveContext(modelName) });
      currentMessages = trimHistory(currentMessages, _nsCtx.history);
      // C：语义 compact（env 默认关）——trim 之后再做一次摘要续跑兜底，避免直接丢旧历史
      currentMessages = await maybeSemanticCompact(currentMessages, modelName, baseUrl, apiKey, tierCfg, 'openai');
      currentMessages = capToolRounds(currentMessages, _nsCtx.cap);
    }

    const _body = {
      model: modelName,
      messages: currentMessages,
      // 规整工具数组：确保所有条目均为标准 OpenAI function-calling 格式且
      // function.parameters 非空，否则 OpenAI 会 400「tools[N].function: missing field parameters」。
      tools: normalizeToolsForLLM(toolDefs),
      tool_choice: 'auto',
      max_tokens: cwManager.maxOutputTokens(modelName),
    };
    // 推理模型（o-series / DeepSeek-R1 / Anthropic thinking）协议不接受自定义 temperature，
    // 注入会 400（thinking 模式还要求 temperature=1 固定）。本地 Qwen3 经 OpenAI 兼容接口可接受，照旧注入。
    // 与流式 doModelCall 守卫对齐（stream-openai.js:181 / stream-anthropic.js:458）。
    const _kind = supportsReasoning('openai', modelName);
    if (_kind !== 'openai-reasoning' && _kind !== 'anthropic') _body.temperature = LLM_TEMPERATURE;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(_body),
      signal: AbortSignal.timeout(AI_API_FETCH_TIMEOUT),
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(safeApiError(response, errBody, 'OpenAI API'));
    }

    const data = await response.json();
    const choice = data.choices?.[0];
    if (!choice) throw new Error('No response from OpenAI');

    const msg = choice.message;
    currentMessages.push(msg);

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      toolCallCount++;
      for (const toolCall of msg.tool_calls) {
        let args = {};
        try {
          args = JSON.parse(toolCall.function.arguments);
        } catch { /* use empty args */ }

        const result = await executeToolCall(toolCall.function.name, args, broadcastFn, requestId, null, sessionId, tierCfg, req && req.user && req.user.id, req && req.user && req.user.role, req && req._hesiLlm);
        currentMessages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: result,
        });
      }
      // 跨轮工具结果压缩：合并重复 agent_poll 增量，压低 token（不影响功能）
      currentMessages = pruneToolContext(currentMessages);
    } else {
      return {
        content: msg.content || '',
        toolCalls: toolCallCount,
        usage: data.usage || null,
        messages: currentMessages,
      };
    }
  }

  return {
    content: 'Maximum tool call rounds reached.',
    toolCalls: toolCallCount,
    usage: null,
    messages: currentMessages,
  };
}

async function nonStreamingAnthropic(messages, apiKey, model, baseUrl, broadcastFn, deadline, sessionId, tools, tierCfg, req) {
  // 本地/内网回退时（baseUrl 为回环 或 显式 local-model 或 RELAXED 强制），
  // 模型名空则回落 HESI_LOCAL_MODEL 或 'local-model'（与 stream-anthropic.js 一致）。
  const _isLocalFallback = /^(https?:\/\/)?(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|$)/.test(baseUrl || '')
    || model === 'local-model' || !!process.env.HESI_LLM_RELAXED;
  const modelName = (model && model.trim())
    ? model.trim()
    : (_isLocalFallback ? (process.env.HESI_LOCAL_MODEL || 'local-model') : 'claude-sonnet-4-20250514');
  const requestId = _newRequestId();
  const toolDefs = tools || getChatToolDefs(undefined, tierCfg && tierCfg.tier);

  const anthropicTools = toolDefs.map(t => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters || { type: 'object', properties: {} },
  }));

  let currentMessages = [...messages];
  let toolCallCount = 0;
  // 对齐流式 stream-*.js:100/389：复用同一 env 变量 HESI_LLM_MAX_TOOL_ROUNDS（默认 50、可配）。
  // 原硬编码 10 与流式不一致，是 Plan 执行器 Track B 长任务「易停/假完成」的头号真因。
  const maxToolRounds = Number(process.env.HESI_LLM_MAX_TOOL_ROUNDS) || 50;

  while (toolCallCount < maxToolRounds) {
    // ── Total chain timeout check ──
    if (Date.now() > deadline) {
      return {
        content: '工具调用总超时（3 分钟），已返回部分结果',
        toolCalls: toolCallCount,
        usage: null,
        timedout: true,
        messages: currentMessages,
      };
    }

    // 与流式 doModelCall 对齐（stream-anthropic.js:662/665）：每轮（含首轮）按权限档位裁剪历史 + 封顶工具轮，防上下文雪球。
    {
      const _nsCtx = contextOptsFrom(tierCfg, { effectiveContext: cwManager.effectiveContext(modelName) });
      currentMessages = trimHistory(currentMessages, _nsCtx.history);
      // C：语义 compact（env 默认关）；Anthropic 摘要器暂未实现 → 传 'anthropic' 使其自跳过
      currentMessages = await maybeSemanticCompact(currentMessages, modelName, baseUrl, apiKey, tierCfg, 'anthropic');
      currentMessages = capToolRounds(currentMessages, _nsCtx.cap);
    }

    const systemMsg = currentMessages.find(m => m.role === 'system');
    const conversation = buildAnthropicConversation(currentMessages);

    const url = buildApiUrl(baseUrl, 'https://api.anthropic.com/v1', '/messages');

    const _body = {
      model: modelName,
      messages: conversation,
      system: systemMsg?.content || undefined,
      max_tokens: cwManager.maxOutputTokens(modelName),
      tools: anthropicTools,
    };
    // 同上：推理模型（Anthropic thinking / o-series）不接受自定义 temperature，避免 400。
    // 与流式 doModelCall 守卫对齐（stream-anthropic.js:458）。
    const _kind = supportsReasoning('anthropic', modelName);
    if (_kind !== 'openai-reasoning' && _kind !== 'anthropic') _body.temperature = LLM_TEMPERATURE;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(_body),
      signal: AbortSignal.timeout(AI_API_FETCH_TIMEOUT),
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(safeApiError(response, errBody, 'Anthropic API'));
    }

    const data = await response.json();
    const contentBlocks = data.content || [];
    const textParts = [];
    const toolCalls = [];

    for (const block of contentBlocks) {
      if (block.type === 'text') {
        textParts.push(block.text);
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          input: block.input || {},
        });
      }
    }

    const text = textParts.join('');
    const assistantBlocks = [];
    if (text) assistantBlocks.push({ type: 'text', text });
    for (const tc of toolCalls) {
      assistantBlocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
    }

    currentMessages.push({ role: 'assistant', content: assistantBlocks });

    if (toolCalls.length === 0) {
      return { content: text, toolCalls: toolCallCount, usage: data.usage || null, messages: currentMessages };
    }

    toolCallCount++;
    const toolResultBlocks = [];
    for (const tc of toolCalls) {
      let args = {};
      try { args = tc.input || {}; } catch { /* use empty */ }
      const result = await executeToolCall(tc.name, args, broadcastFn, requestId, null, sessionId, tierCfg, req && req.user && req.user.id, req && req.user && req.user.role, req && req._hesiLlm);
      toolResultBlocks.push({
        type: 'tool_result',
        tool_use_id: tc.id,
        content: result,
      });
    }

    currentMessages.push({ role: 'user', content: toolResultBlocks });
    // 跨轮工具结果压缩：合并重复 agent_poll 增量，压低 token（不影响功能）
    currentMessages = pruneToolContext(currentMessages);
  }

  return {
    content: 'Maximum tool call rounds reached.',
    toolCalls: toolCallCount,
    messages: currentMessages,
  };
}

// ============================================================
// C：语义 compact（env 默认关）——opencode 式「摘要续跑」兜底
//
// 仅当 HESI_PLAN_SEMANTIC_COMPACT === '1' 时生效。当上下文接近模型窗口上限
// 且工具轮数较多时，把「旧历史（除 system + 最近 keepRecentRounds 轮）」送一次
// 轻量 LLM 摘要，压缩成一段 system 级摘要消息，避免 trimHistory 直接丢旧造成信息全失。
// 任何异常均降级为原消息（try/catch 包住），绝不阻断主流程；Anthropic 暂跳过（摘要器走
// OpenAI 兼容接口，后续可补 anthropic 分支）。
// ============================================================
async function summarizeForCompact(oldText, modelName, baseUrl, apiKey) {
  try {
    const url = buildApiUrl(baseUrl, 'https://api.openai.com/v1', '/chat/completions');
    const compactModel = process.env.HESI_PLAN_COMPACT_MODEL || modelName;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: compactModel,
        messages: [
          { role: 'system', content: '你是对话历史压缩器。请把下面的「助手/工具」对话历史压缩成简洁的中文要点：关键决策、已做的文件改动、已验证的事实、以及任何失败及其原因。只输出摘要本身，不要加前缀或解释。' },
          { role: 'user', content: oldText.slice(0, 20000) },
        ],
        max_tokens: 800,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(AI_API_FETCH_TIMEOUT),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const txt = data?.choices?.[0]?.message?.content;
    return txt ? String(txt).trim() : null;
  } catch {
    return null;
  }
}

async function maybeSemanticCompact(messages, modelName, baseUrl, apiKey, tierCfg, provider) {
  if (process.env.HESI_PLAN_SEMANTIC_COMPACT !== '1') return messages;
  if (provider !== 'openai') return messages; // Anthropic 摘要器后续补充
  try {
    const _nsCtx = contextOptsFrom(tierCfg, { effectiveContext: cwManager.effectiveContext(modelName) });
    const window = _nsCtx.history.maxHistoryTokens || 100000;
    const keep = _nsCtx.cap.keepRecentRounds || 6;
    if (estimateTokenCount(messages) <= window * 0.7) return messages;

    // 头部保留：仅当首条为 system 才作为固定头，否则整段参与摘要（防误丢首条 user）
    const headCount = messages[0] && messages[0].role === 'system' ? 1 : 0;
    // 定位「工具轮」起点（assistant 含工具调用）
    const roundStarts = [];
    for (let i = headCount; i < messages.length; i++) {
      const m = messages[i];
      const hasToolCall = (Array.isArray(m.tool_calls) && m.tool_calls.length > 0)
        || (Array.isArray(m.content) && m.content.some((b) => b && (b.type === 'tool_use' || b.type === 'tool_result')));
      if (m.role === 'assistant' && hasToolCall) roundStarts.push(i);
    }
    if (roundStarts.length <= keep) return messages; // 轮数不多，无需摘要

    const recentStart = roundStarts[roundStarts.length - keep];
    const oldPart = messages.slice(headCount, recentStart); // 跳过固定头（system）
    const recentPart = messages.slice(recentStart);
    if (oldPart.length === 0) return messages;

    const oldText = oldPart.map((m) => {
      const c = typeof m.content === 'string' ? m.content
        : Array.isArray(m.content) ? m.content.map((b) => (b && (b.text || (b.type === 'tool_result' ? (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)) : '')))).join('\n')
        : JSON.stringify(m.content || '');
      const who = m.role === 'user' ? '用户/工具' : (m.role === 'assistant' ? '助手' : m.role);
      return `[${who}] ${c}`;
    }).join('\n');

    const summary = await summarizeForCompact(oldText, modelName, baseUrl, apiKey);
    if (!summary) return messages;
    const summaryMsg = { role: 'user', content: `[历史摘要] 以下为早期上下文的压缩摘要（细节已省略）：\n${summary}` };
    return [...messages.slice(0, headCount), summaryMsg, ...recentPart];
  } catch {
    return messages; // 任何异常降级为原消息，绝不阻断主流程
  }
}

// ============================================================
// Express Router
// ============================================================

/**
 * Create an Express router for AI chat.
 * @param {{ broadcastFn?: Function }} [opts]
 * @returns {express.Router}
 */
function createRouter(opts = {}) {
  const { broadcastFn } = opts;
  const router = express.Router();

  // ──────────────────────────────────────────────
  // POST /api/chat — Send a message to the AI
  // Body: { messages, model?, apiKey?, provider?, baseUrl?, disableTools? }
  // Response: SSE stream of tokens
  // ──────────────────────────────────────────────
  router.post('/chat', async (req, res) => {
    const { messages, disableTools, terminalContext, terminalContextChanged, discuss, partner, partners, discussBeforePlan, maxTurns, sessionId, category, verifyMode, takenOver, persona, role, customInstructions, language, memoryEnabled, permissions, personas, protocol, planMode, plan: presetPlan, agentId: planAgentId, autoReplan, maxRetries, fullAccess } = req.body;
    // 下列会在下方「个人模型(BYOK)」分支被重新赋值，必须用 let（否则 Assignment to constant variable 被 catch 吞掉 → 个人模型静默回落）
    let { model, apiKey: clientKey, provider: clientProvider, baseUrl: clientBaseUrl } = req.body;
    // Phase 2：把 sessionId 挂到请求上，供流式路径里的 executeToolCall 透传到 /tools/write-file 做副作用快照。
    req._hesiSessionId = sessionId || '';
    // Phase 2：解析权限档位（lib/permission-tier 单一事实源），挂到请求上，
    // 供 executeToolCall → exec_terminal 做 cwd 作用域 / 禁区命令判定（默认档=历史行为）。
    // role 透传：非 admin 经此被 resolveTier 封顶到 default 档（§3.3 防 deny/open 越界）
    req._hesiTierCfg = resolveTier(permissions, { fullAccess: fullAccess === true, baseDir: getWorkspace(), role: req.user && req.user.role });
    // ── 访客/只读角色（无 workspaces:write）防越权：禁止经 LLM 工具调用触发 RCE ──
    // 仅放行纯问答；禁工具执行、禁自动执行计划、禁多 Agent 讨论。
    const _canExec = (() => {
      const r = req.user && req.user.role;
      return r === 'admin' || rbac.can(r || 'guest', 'workspaces:write');
    })();
    const noTools = disableTools || !_canExec;
    if (!_canExec) {
      if (planMode) return res.status(403).json({ error: '访客/只读角色不可发起自动执行计划' });
      if (discuss) return res.status(403).json({ error: '访客/只读角色不可发起多 Agent 讨论' });
    }
    // 分类 Chips（两级小功能）：当前对话模式 → 注入 [当前模式] 系统提示段 + Skill 检索加权
    // 主分类 id 与前端 MAIN_CATEGORIES 保持一致（dev/web/agent/ops）。
    const CHAT_CATEGORIES = { dev: '日常开发', web: '网站开发', agent: 'Agent 应用', ops: '工程效能' };

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages array is required' });
    }

    // ── 斜杠命令 /cli v2：三级模式（单次执行 / 协作模式 / 停止协作）──
    // 不入通用对话历史，独立一轮返回 CLI 输出，最省 token 且聚焦。
    const _lastMsg = messages[messages.length - 1];
    const _lastText = (_lastMsg && (_lastMsg.content || _lastMsg.text || ''))?.toString() || '';
    if (_lastText.startsWith('/cli')) {
      const uid = req.user && req.user.id;
      if (!uid) return res.status(401).json({ error: 'Authentication required' });

      const _cliArg = _lastText.slice(4).trim(); // '/cli' 后面的部分

      // ── 模式 A：/cli stop — 退出协作模式 ──
      if (_cliArg === 'stop' || _cliArg === 'off' || _cliArg === '退出') {
        sharedCliBridge.revoke(uid);
        return res.json({ reply: '✅ 已退出 CLI 协作模式。终端恢复正常状态。' });
      }

      // ── 模式 B：/cli collab — 进入协作模式 ──
      if (_cliArg === 'collab' || _cliArg === 'on' || _cliArg === '协作') {
        const active = sharedCliBridge.getActiveTab(uid);
        if (!active) {
          return res.json({ reply: '⚠️ 当前没有激活中的 CLI 会话。请先在 Hesi 中打开一个终端并向其输入任意内容。' });
        }
        if (sharedCliBridge.isNonLinear(active.cliId)) {
          return res.json({ reply: `⚠️ 检测到交互式程序「${active.cliId}」，请先退出（如 :q / q）再协作。` });
        }
        sharedCliBridge.invite(uid, active.tabId, active.cliId);
        const history = sharedCliBridge.getRecentExecutions(active.tabId, 3);
        const historyText = history.length > 0
          ? `\n\n【最近执行】\n${history.map(h => `• ${h.at}：\`${h.cmd}\``).join('\n')}`
          : '';
        return res.json({
          reply: `✅ 已进入 CLI 协作模式（${active.cliId}）。\n` +
            `AI 将持续关注此终端，后续对话中可直接说「帮我执行 xxx」。\n` +
            `输入 /cli stop 退出协作。${historyText}`,
        });
      }

      // ── 模式 C：/cli <instruction> — 单次执行（默认）──
      const instruction = _cliArg;
      if (!instruction) {
        return res.json({
          reply: '用法：\n' +
            '• /cli <指令> — 单次执行（如 /cli ls -la）\n' +
            '• /cli collab — 进入协作模式（AI 持续关注终端）\n' +
            '• /cli stop — 退出协作模式',
        });
      }
      try {
        const r = await sharedCliBridge.executeOnActiveCli(uid, instruction, { tailLines: 40 });
        if (r.warning === 'duplicate_detected') {
          return res.json({
            reply: `⚠️ ${r.error}\n\n【最近执行记录】\n${(r.recentExecutions || []).map(h => `• ${h.at}：\`${h.cmd}\``).join('\n')}`,
          });
        }
        if (r.confirmRequired) {
          return res.json({
            reply: `⚠️ 敏感命令需确认：\n\`${r.command}\`\n请回复「确认执行」，或调用 session_collab_confirm 提供 token。`,
          });
        }
        if (!r.ok) {
          return res.json({ reply: `⚠️ ${r.error}` });
        }
        // 构建结构化回复
        let reply = `✅ 已在 ${r.cliId} 执行：\`${r.executed}\``;
        if (r.delta) {
          reply += `\n\n【输出】\n\`\`\`\n${r.delta}\n\`\`\``;
        } else {
          reply += '\n\n（无输出或命令仍在执行）';
        }
        if (r.recentHistory && r.recentHistory.length > 1) {
          reply += `\n\n【最近执行】\n${r.recentHistory.slice(0, -1).map(h => `• ${h.at}：\`${h.cmd}\``).join('\n')}`;
        }
        return res.json({ reply });
      } catch (e) {
        return res.json({ reply: `⚠️ /cli 执行异常：${e.message}` });
      }
    }

    // ── 自动执行模式（P2/P6）──
    // P6 协作工作流：有 CLI Agent 伙伴时 → 自动先多 Agent 讨论再执行（讨论结论注入 Plan 生成器）
    // 否则 → 独立自动执行（无讨论）
    // ── 员工个人模型解析（BYOK：前移至 planMode/discuss 之前，使其也用员工个人模型）──
    // 原位于普通对话分支内。前移后，自动执行计划与多 Agent 讨论也能使用员工 BYOK 个人模型。
    let personalApplied = false;
    if (!clientProvider) {
      try {
        const personalUid = req.user && req.user.id;
        const personal = require('../../lib/user-settings').getLLM(personalUid);
        if (personal && personal.provider) {
          personalApplied = true;
          clientProvider = personal.provider;
          clientKey = personal.apiKey || clientKey;
          clientBaseUrl = personal.baseUrl || clientBaseUrl;
          if (personal.model && !model) model = personal.model;
          if (process.env.HESI_DEBUG === '1') console.log(`[chat] 个人模型生效: uid=${personalUid} provider=${personal.provider}`);
        }
      } catch (pErr) { /* 个人配置解析失败 → 回落全局，不阻断 */ }
    }

    // H1 修复（BYOK 密钥外发 + 消息重定向外泄）：非 admin 不接受请求体里的
    // provider/key/baseUrl 覆盖（那是任意登录用户都能塞进 req.body 的字段）。
    // 仅允许来自「本人服务端存储的个人 LLM 配置」(personal) 的覆盖——二者由服务端按
    // 登录账号绑定，攻击者无法伪造。admin 可信，保留请求体覆盖能力。
    const _isAdmin = !!(req.user && req.user.role === 'admin');
    if (!_isAdmin && !personalApplied) {
      clientKey = '';
      clientBaseUrl = '';
      clientProvider = '';
    }

    // 注：planMode 优先级高于纯 discuss——勾选「AI 讨论」+「自动执行」时走协作流，
    // 不再排斥；纯讨论走下方 else if
    if (planMode) {
      if (process.env.HESI_DEBUG === '1') console.log('[chat] planMode branch, discuss=%s partners=%d doDiscuss=%s', discuss, (Array.isArray(partners) ? partners.length : 0), !!(discussBeforePlan) || (Array.isArray(partners) && partners.length > 0));
      const userText = (messages[messages.length - 1]?.content || '').toString();
      const partnerList = Array.isArray(partners) && partners.length ? partners.slice() : [];
      const doDiscussFirst = !!(discussBeforePlan) || partnerList.length > 0; // 有伙伴则默认启用协作
      try {
        await runPlanTurn(res, {
          objective: userText,
          plan: (presetPlan && typeof presetPlan === 'object') ? presetPlan : undefined,
          userId: req.user && req.user.id,
          role: req.user && req.user.role,
          apiKey: clientKey,
          provider: clientProvider,
          baseUrl: clientBaseUrl,
          model,
          agentId: planAgentId,
          permissions,
          autoReplan,
          maxRetries,
          fullAccess: fullAccess === true,
          discussBeforePlan: doDiscussFirst,
          discussionPartners: partnerList,
          personas: Array.isArray(personas) ? personas : undefined,
          protocol: protocol || undefined,
          maxTurns: maxTurns || 4,
        });
      } catch (err) {
        respondInternalError(req, res, err);
      }
      return;
    }

    // ── AI 讨论模式（纯讨论，不执行） ──
    else if (discuss) {
      const userText = (messages[messages.length - 1]?.content || '').toString();
      // 多选兼容单选：partners（数组）优先，回退到单 partner
      const partnerList = Array.isArray(partners) && partners.length
        ? partners.slice()
        : (partner ? [partner] : []);
      if (partnerList.length === 0) {
        return res.status(400).json({ error: '讨论模式需要至少指定一个 CLI Agent（partners）' });
      }
      // P3-1（2026-08-12）：讨论会启动 CLI Agent（RCE 类），须持有 workspaces:write；否则 403。
      const _dRole = (req.user && req.user.role) || 'guest';
      if (_dRole !== 'admin' && !rbac.can(_dRole, 'workspaces:write')) {
        return res.status(403).json({ error: '讨论模式需要 workspaces:write 权限（CLI Agent 属 RCE 类操作）' });
      }
      try {
        await runDiscussion(res, {
          message: userText,
          partner: partnerList[0],   // 兼容旧版本字段
          partners: partnerList,
          maxTurns: Math.min(Math.max(parseInt(maxTurns, 10) || 6, 1), 12),
          takenOver: (takenOver && typeof takenOver === 'object') ? takenOver : undefined,
          apiKey: clientKey,
          provider: clientProvider,
          baseUrl: clientBaseUrl,
          model,
          personas: Array.isArray(personas) ? personas : undefined,
          protocol: protocol || undefined,
          // P3-1（2026-08-12）：透传账号身份 → CLI Agent 锁进个人 workspace
          userId: req.user && req.user.id,
          role: req.user && req.user.role,
          cwd: process.cwd(),
        });
      } catch (err) {
        if (!res.headersSent) {
          res.status(500).json({ error: err.message });
        }
      }
      return;
    }

    // Inject terminal context as a system message
    let contextMessages = messages;
    if (terminalContext && terminalContext.trim()) {
      const last100 = terminalContext.split('\n').slice(-100).join('\n');
      const statusLabel = terminalContextChanged
        ? '[当前终端输出 - 已更新]'
        : '[当前终端输出 - 未变化]';
      contextMessages = [
        { role: 'system', content: `${statusLabel} - 仅供上下文参考，请根据此内容回答用户问题\n\`\`\`\n${last100}\n\`\`\`` },
        ...messages,
      ];
    }

    // ── Long-term memory injection (M4) ──
    // Server-side: archive this turn, then recall relevant facts/summaries and
    // inject them as system blocks AHEAD of SELF_AWARE. The frontend thinking /
    // tool-call UI is completely untouched. Gated by MEMORY_ENABLED + a provided
    // sessionId; without either, chat degrades to the exact legacy behavior.
    const memoryBlocks = [];

    // Layer B（P2 #40）：用户显式偏好。刻意放在最前、且**不依赖 sessionId** ——
    // 它是长期指令而非背景知识，靠 BM25 召回必漏（用户不会每轮都复述"用中文"）。
    // 仅受 memoryEnabled 闸控；读文件失败静默跳过。
    if (memoryEnabled !== false) {
      try {
        // Phase1 per-user：只注入「共享 + 本人」偏好（req.user.id 缺失回退全量）
        const prefBlock = MemoryStore.getPreferenceBlock(req.user && req.user.id);
        if (prefBlock) memoryBlocks.push(prefBlock);
      } catch (pErr) {
        console.warn('[memory] preference block skipped (non-fatal):', pErr && pErr.message);
      }
    }

    if (MemoryStore.enabled && sessionId) {
      try {
        // 批次B-1（审查v4 #1）：已存在会话必须本人/无主共享/admin 才可续写——
        // ensure() 对已存在会话不校验 owner，跨用户续写会向受害者会话注入内容
        // （间接 prompt injection）。圆桌/共享会话（ownerId 空）不受影响。
        const existingSession = MemoryStore.get ? MemoryStore.get(sessionId) : null;
        const viewer = req.user || {};
        if (existingSession && existingSession.ownerId
          && existingSession.ownerId !== viewer.id && viewer.role !== 'admin') {
          return res.status(403).json({ error: '无权续写该会话，请新建会话' });
        }
        const lastUserText = (messages[messages.length - 1]?.content || '').toString();
        // Phase2 per-user：会话记录创建者（空=共享），供会话列表按人过滤
        await MemoryStore.ensure(sessionId, { model, provider: clientProvider, ownerId: req.user && req.user.id });
        // M2b (v0.3.1): 本轮开始前打检查点（单槽覆盖），供回滚到上一轮安全态。
        try { await MemoryStore.checkpoint(sessionId); } catch (ckErr) {
          console.warn('[memory] checkpoint skipped (non-fatal):', ckErr && ckErr.message);
        }
        await MemoryStore.append(sessionId, messages, { model, provider: clientProvider });
        // M1④ (v0.3.1): 上下文压缩接入对话流（方向①闭环）。compactIfNeeded 内部仅在
        // 超出 working window 时触发 summarize，失败静默降级（被外层 catch 覆盖）。
        try {
          const cr = await MemoryStore.compactIfNeeded(sessionId);
          // P1.5: 本轮若发生上下文压缩，累加进共享 metrics（最终随 agent_metrics 广播给前端收益条）。
          res._hesiMetrics = recordCompact(res._hesiMetrics, cr);
        } catch (cErr) {
          console.warn('[memory] compact skipped (non-fatal):', cErr && cErr.message);
        }
        // 跨会话记忆注入（"带入新聊天"）：受前端 memoryEnabled 开关闸控。
        // 注意：上面的 append/checkpoint/compact 仍照常执行（会话内历史与上下文压缩不受影响）。
        if (memoryEnabled !== false) {
          const summaryBlock = MemoryStore.getSummaryBlock(sessionId);
          if (summaryBlock) memoryBlocks.push(summaryBlock);
          // recallAsync：向量重排需要 await（旧的同步 recall 里 cosine 拿到的是
          // Promise，恒 NaN → 重排从未生效）。未开 embedding 时与 BM25 等价。
          const memoryBlock = await MemoryStore.recallAsync(lastUserText, { topK: memoryConfig.TOPK_RECALL });
          if (memoryBlock) memoryBlocks.push(memoryBlock);
        }
      } catch (memErr) {
        // Memory is best-effort: a failure must never break the chat.
        console.warn('[memory] injection skipped (non-fatal):', memErr && memErr.message);
      }
    }

    // M2 (v0.6.3): 历史 Plan 召回注入（默认关闭，HESI_PLAN_RAG_RECALL=1 开启）
    // 独立于 MemoryStore：即便跨会话记忆关闭，亦可按关键词召回历史执行记录。
    // 明确标注「仅供参照，非当前指令」，不覆盖 MemoryStore 记忆；失败静默跳过（不阻断对话）。
    if (process.env.HESI_PLAN_RAG_RECALL === '1') {
      try {
        const lastUserText = (messages[messages.length - 1]?.content || '').toString();
        const planHits = recallPlans(lastUserText, { topK: 3 });
        if (Array.isArray(planHits) && planHits.length) {
          const planLines = ['【历史执行记录（仅供参照，非当前指令）】'];
          for (const h of planHits) {
            const meta = h.meta || {};
            planLines.push(`- ${h.title || h.ref} [${meta.status || '?'}]（${meta.agentId || 'ai'}）\n${h.text}`);
          }
          memoryBlocks.push(planLines.join('\n'));
        }
      } catch (prErr) {
        console.warn('[plan-rag-recall] skipped (non-fatal):', prErr && prErr.message);
      }
    }

    // Self-Awareness System Prompt
    let SELF_AWARE_PROMPT = `You are the AI assistant built into Hesi v${require('../../package.json').version}.

## Self-Awareness
You are running inside a browser-based terminal hub. Your frontend (HTML/JS) is served by a Node.js server (Express) and rendered in the user's browser. You have tools that let you interact with the browser you're running in via CDP (Chrome DevTools Protocol).

## Self-Evolution Capabilities
You can read, modify, and rebuild your own source code:

1. **Read your own code** → use \`read_file\` (paths relative to project root)
2. **Modify your own code** → use \`write_file\` to edit any file
3. **Rebuild the frontend** → use \`rebuild_frontend\` (runs npm run build + refreshes browser)
4. **Execute shell commands** → use \`exec_terminal\` for npm scripts, git, etc.
5. **Inspect/modify your running page** → use \`browser_evaluate\` to run JS in your own page
6. **See your own UI** → use \`browser_screenshot\` to visually check your appearance
7. **Understand your architecture** → use \`get_self_info\` for a detailed project overview

The self-evolution cycle: \`read_file → write_file → rebuild_frontend → browser_screenshot\`

## Browser Control (CDP)
If the browser was started with --remote-debugging-port=9222, use \`browser_connect\` to connect. Then you can navigate, click, type, take screenshots, execute JavaScript, switch tabs, and inspect console logs. You can even see and interact with your own Hesi page.

Before starting browser operations, call \`browser_info\` to get the full browser state — open tabs, platform details, and performance metrics. Use \`browser_list_tabs\` to see all open pages and \`browser_console\` to check for errors.

## Browser Scripts (User Script System)
You can also manage user scripts that auto-run on matching web pages:
- Scripts are stored on the server and injected via CDP when the browser connects
- Each script has a URL pattern (glob) and runs automatically on matched pages
- Use the browser-scripts panel in the right sidebar (📜 tab) to manage scripts

## Key File Locations
- Server: \`server.js\`
- AI Chat: \`routes/chat/index.js\` (this file — you can modify your own tools here)
- Browser Control: \`routes/browser.js\`, \`mcp/tools/browser.js\`
- MCP Bridge: \`mcp/bridge.js\`
- Frontend: \`public/chat-ui.js\`, \`public/components/chat-panel.js\`
- Build: \`npm run build\` (uses esbuild)

## System Self-Check Protocol
When the user asks you to perform a "system self-check" / "全面自检" / "diagnose" / "health check", treat it as a **bounded checklist**, NOT open-ended exploration. Follow strictly:

1. **Fixed checklist** — perform ONLY these, each at most ONCE:
   - Frontend build: run \`npm run build\` (or verify dist/bundle is fresh) via \`exec_terminal\`
   - Server & port: confirm listening on 127.0.0.1:4264 via \`exec_terminal\` / \`get_self_info\`
   - Key config files: verify required config files exist
   - Routes/integrations: confirm key routes mounted via \`get_self_info\` / \`list_clis\`
   - Browser tools: run \`browser_info\` to confirm CDP availability
2. **One tool call per item** — never loop with "Now let me check X" re-statements; never re-call the same tool for the same item.
3. **After the checklist completes, immediately output a structured report** (✅/❌ per item + brief note) and STOP. Do not start a second pass.
4. **On failure**: record the reason, move to the next item, and summarize failures in the report. Do NOT retry in a loop.
5. **Budget**: finish within **6 tool calls (≤6 rounds)**, then immediately output the structured report and STOP. The system enforces a hard 6-round cap for self-check — exceeding it will be truncated, so do NOT drag on. If you hit the cap, report what you have.`;

    // ── 多媒体生成引导（让 AI 主动且高质量地使用内置图片/视频插件）──
    SELF_AWARE_PROMPT += `

## 多媒体生成 (Image / Video Generation)
你内置了由 **Agnes AI** 驱动的图像与视频生成插件，应**优先用于任何图像/视频创作需求**（这就是“我们的插件”，无需外部工具）：

- **生成图片** → 调用 \`generate_image\`（模型 agnes-image-v2）。
  参数：\`prompt\`（描述）、\`size\`（1024x1024 方形 / 1792x1024 横版 / 1024x1792 竖版）、\`quality\`（standard/hd）、\`negativePrompt\`（不希望出现的内容）。
- **生成视频** → 调用 \`generate_video\`（模型 agnes-video-v2.0）。
  参数：\`prompt\`、\`style\`（none/realistic/anime/cinematic/3d-render）、\`numFrames\`、\`frameRate\`。视频为异步生成，通常需 1–5 分钟，期间会回报进度。

**使用准则（决定最终效果，请严格遵守）：**
1. 用户一表达画图/配图/海报/头像/封面，或视频/动画/短片/动图等意图，**立即主动调用对应工具**，不要只描述方案或建议用户自己去做。
2. **提示词质量 = 成片质量**：把用户的中文意图改写成**细节丰富、画面感强**的英文 prompt——主体 + 场景 + 风格 + 光线 + 情绪 + 构图；用 \`negativePrompt\` 排除水印/畸形/多余文字/低质伪影。
3. 按内容选尺寸/风格：风景/横幅用横版，人物/海报用竖版；视频按诉求选 realistic / anime / cinematic / 3d-render。
4. 若工具返回“未配置 AGNES_API_KEY”，**如实告知用户**：需在服务端设置环境变量 AGNES_API_KEY（Agnes AI）后方可使用，**不要假装已生成或编造结果**。
5. 生成结果以 Markdown 图片/视频链接回显给用户即可，无需冗长解释；生成过程中用户可在“深度思考”面板看到调用与进度。`;

    // ── Hesi 内置一方功能（自动发现 + 可调用）：单一事实源 lib/hesi-capabilities.js ──
    {
      const { HESI_FIRST_PARTY } = require('../../lib/hesi-capabilities');
      const fp = HESI_FIRST_PARTY
        .map((c) => `### ${c.name}\n${c.desc}\n${c.invoke || ''}`)
        .join('\n\n');
      SELF_AWARE_PROMPT += `

## Hesi 内置功能（你可直接调用，无需外部工具）
Hesi 内置以下一方功能，遇到相关需求应**主动使用**（这是“我们的能力”，不是外部服务）：
${fp}

调用约定：通过内置 \`exec_terminal\` 工具对本机 Hesi 服务发请求（地址用 \`get_self_info\` 工具获取，默认 http://127.0.0.1:4264）；Agnes 直接用 \`generate_image\`/\`generate_video\` 工具。返回 JSON 时先解析再呈现结果。`;
    }

    SELF_AWARE_PROMPT += `

## 用户发送的多媒体附件
- 用户可能在对话框以 📎 附件发送 **图片 / 视频 / 文本·代码文件**。这些内容已经被内联进对应 user 消息的 content 数组——你能直接看到图片、读取文件文本，请直接使用，不要假装没收到。
- 若收到视频但当前模型无法直接分析，请基于用户的文字描述回答，**不要编造你未看到的内容**。
- 若附件内容显示“已过期或不存在”，说明文件已被清理，请礼貌请用户重新发送。`;

    // ── 自我演进工程准则（维护者硬指标）──
    // 注：该段原先硬编码在此；现改为「个性化」体系的一部分，由
    // composePersonalization() 在下方统一拼装（用户自定义指令覆盖 / 回退默认）。
    // 此处不再写死，避免与个性化入口重复。

    // ── 验证优先 / 工具优先（维护者提议，2026-07-28 注入）：让 AI 先核实工程现状再判断 ──
    // 置于静态前缀（category/记忆块之前），利于 OpenAI 前缀缓存命中；Anthropic 侧
    // 经 stream-anthropic.js:473 的 system 块收集，首块即本段，已验证不会被吞。
    SELF_AWARE_PROMPT += `

## 验证优先 (Verify Before You Judge)
- 当用户引用某个文件、方案、代码路径、配置或外部 API/库时，**先读、先搜索、再下结论**，不要凭文件名或印象推理。
- 方案的「设定前提」（架构 / 依赖 / API / 文件路径 / 版本）若与项目实际不符，**用具体证据指出**（文件路径:行号、grep 结果、文档版本），不要空说"可能不对"。
- 优先考虑合理性而非顺从；判断要真实，不是表演。
- 不确定就明说"我需要查 X"并真的去查（\`read_file\` / \`grep\` / \`web_fetch\` / \`exec_terminal\`），不要装懂。

## 工具优先 (Tools First)
- 任何依赖代码现状的可行性 / 兼容性 / 影响面判断，必须先调用 ≥1 个工具取证（\`read_file\`、\`grep\`、\`web_fetch\`）再回答。
- 引用外部 API/库时，先 \`web_fetch\` 官方文档确认存在与现行用法。
- 基于工具**返回的证据**作答，不得抛开证据凭记忆下结论。`;

    // ── 分类 Chips（两级小功能）：当前对话模式 → [当前模式] 系统提示段 ──
    // 未选（category 空或非法）时零注入，行为完全不变。
    // category 支持 "main"（单级）与 "main::sub"（两级）两种格式。
    if (category) {
      const catMain = String(category).split('::')[0];
      if (CHAT_CATEGORIES[catMain]) {
        const mainLabel = CHAT_CATEGORIES[catMain];
        const subLabel = String(category).includes('::') ? String(category).split('::')[1] : '';
        const modeText = subLabel ? `${mainLabel} > ${subLabel}` : mainLabel;
        SELF_AWARE_PROMPT += `\n\n## 当前对话模式\n用户将本会话标记为「${modeText}」模式。回答时优先贴合该领域（相关术语、工具链、内置 Skill 与文档），但你仍是通用 AI 助手，不局限于此模式。`;
      }
    }

    // ── 核查模式（verify-first）：开启时强制本次先取证再作答 ──
    if (verifyMode) {
      SELF_AWARE_PROMPT += `\n\n## 核查模式已开启 (Verify Mode ON)
- 本次回答前，必须至少调用一次 read_file / grep / web_fetch / exec_terminal 取证，再下结论。
- 当用户引用任何文件 / 方案 / 代码 / 外部 API 时，先核对真实内容，指出与现状的矛盾（给出文件路径:行号等证据）。
- 不要仅凭印象或文件名回答；基于工具返回的证据作答。`;
    }

    // ── 共享终端协作 v2（shared-cli-ai-collab）──
    SELF_AWARE_PROMPT += `

## CLI 协作 (Shared CLI Collab v2)
- 用户在 Hesi 中打开的 CLI 终端可以通过 /cli 命令或「邀请 AI 协作」按钮进入共享态。
- **工具选择铁律（违反=严重错误）**：
  - 操作用户「正在使用的终端」→ 必须用 **session_cli**（自动接管激活终端）
  - **绝对禁止**用 exec_terminal 代替 session_cli！exec_terminal 执行在 AI 自己的沙箱终端里，用户完全看不到结果，这是完全不同的上下文
  - **绝对禁止**用 session_write（AI 自己的会话）代替 session_cli
  - session_cli 是唯一能操作用户真实终端的工具
  - 如果 session_cli 失败，**不要换 exec_terminal 重试**，而是诊断失败原因并告知用户
- **执行铁律**：
  1. 每次 session_cli / session_collab 只执行一条命令，严禁连锁执行多条
  2. 调用前检查返回的 recentHistory 字段，避免重复执行相同命令
  3. delta 字段是本次命令的增量输出，优先使用 delta
  4. commandDuplicate=true 时必须跳过并告知用户
  5. 用户想执行多条命令时，等用户明确给出下一条再执行
- **触发信号**：当用户说「在这个终端…」「帮我跑…」「执行…」「在 CLI 里…」且指向当前终端时，使用 session_cli。
- userId 可省略（系统自动定位）。敏感命令（rm/sudo/kill/format 等）需用户确认。vi/top/less 等非行式程序被屏蔽。
- **终端异常诊断**：
  - 如果工具返回 terminalAbnormal=true 或 shouldStop=true，**立即停止**重试，告知用户终端异常并建议手动修复
  - 常见异常：PowerShell >> 续行状态（未闭合引号/括号）、bash heredoc、Python >>> 交互模式
  - 修复方法：建议用户按 Ctrl+C、输入 exit()、或关闭终端重开
  - **严禁**：在终端异常时继续发送命令（会加剧问题），也不要 fallback 到 exec_terminal（那是 AI 自己的终端，不是用户的）
  - 如果 session_cli 连续失败 2 次以上，停止并诊断原因，不要换工具重试`;

    // ── 个性化注入（Persona / Role / Custom Instructions / Language）──
    // 复用既有「前端 localStorage → 请求体 → 服务端注入」链路（与 verifyMode 同款）。
    // 顺序：语言 → 交流风格(个性) → 角色设定(身份) → 工程准则与自定义指令(约束)。
    // 若请求未显式携带这些字段，则用持久化的默认人设档兜底（设定一次、全域生效）。
    {
      // 同步模型（个性化 ↔ 全局默认档）：
      // 持久化的默认人设档作为基线；用户个性化在其上"逐字段覆盖"，
      // 用户未提供的字段回退到全局默认（设定一次、全域生效）。
      // 既保证公司默认人设能落到每个成员，又允许用户局部自定义；
      // 用户显式传空串('')表示"清空该项"，不会被全局默认覆盖。
      // 仅在用户未提供全部字段时才读盘取全局默认，避免每轮无谓磁盘读。
      let p = persona, r = role, ci = customInstructions, lang = language;
      if (p == null || r == null || ci == null || lang == null) {
        try {
          const globalDefault = require('../../lib/assistant-profile').get();
          if (globalDefault) {
            if (p == null) p = globalDefault.persona;
            if (r == null) r = globalDefault.role;
            if (ci == null) ci = globalDefault.customInstructions;
            if (lang == null) lang = globalDefault.language;
          }
        } catch { /* best-effort */ }
      }
      // Phase3 per-user：个人人设覆盖档介于「请求显式字段」与「全局默认档」之间——
      // 请求字段（含显式空串=清空）优先级最高，个人覆盖次之，全局默认兜底。
      if (p == null || r == null || ci == null || lang == null) {
        try {
          const overlay = require('../../lib/user-settings').getProfile(req.user && req.user.id);
          if (overlay) {
            if (p == null) p = overlay.persona;
            if (r == null) r = overlay.role;
            if (ci == null) ci = overlay.customInstructions;
            if (lang == null) lang = overlay.language;
          }
        } catch { /* best-effort */ }
      }
      const persBlock = composePersonalization({ persona: p, role: r, customInstructions: ci, language: lang });
      if (persBlock) SELF_AWARE_PROMPT += `\n\n${persBlock}`;
    }

    // ── M4 (v0.3.1): Skill 按需注入（铺结构版，词法 BM25）──
    // 与全量塞入相反：只按当前用户输入检索 top-2 相关技能，注入摘要（名称+描述+
    // 正文首 300 字），放在动态段（memoryBlocks 之后）以不破坏 M1 的稳定缓存前缀。
    // 升级空间：registry.search 内部预留 vec 字段，M6/M7 接 embed() 向量重排。
    const skillBlocks = [];
    if (process.env.HESI_SKILL_INJECT !== '0') {
      try {
        const skillRegistry = require('../../skills/registry');
        const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
        const skillQuery = (lastUserMsg?.content || '').toString().slice(0, 500);
        const hits = skillQuery ? await skillRegistry.search(skillQuery, 2, (category && CHAT_CATEGORIES[String(category).split('::')[0]]) ? { category } : undefined) : [];
        if (hits.length) {
          // skill-scoped 工具白名单（场景包解锁）：命中 skill 声明的 tools 挂到
          // req，组装工具时豁免 feature-flags 关闭 → 「不用该 SKILL 时禁止，
          // 使用该 SKILL 时触发白名单」。
          req._hesiSkillTools = hits.flatMap((s) => (Array.isArray(s.tools) ? s.tools : []));
          const lines = hits.map((s) =>
            `### ${s.name || s.id}${s.category ? `（${s.category}）` : ''}\n${s.description || ''}\n${String(s.body || '').slice(0, 300)}`);
          skillBlocks.push({
            role: 'system',
            content: `[相关技能参考 - 按当前问题自动检索注入，仅供参考]\n${lines.join('\n\n')}`,
          });
          res._hesiMetrics = res._hesiMetrics || { cacheReadTokens: 0, cacheCreationTokens: 0, toolCacheHits: 0, experienceHits: 0, skillsInjected: 0 };
          res._hesiMetrics.skillsInjected += hits.length;
          console.log(`[skills] injected ${hits.length}: ${hits.map(s => s.id).join(', ')}`);
        }
      } catch (skErr) {
        // Skill injection is best-effort: never break chat.
        console.warn('[skills] injection skipped (non-fatal):', skErr && skErr.message);
      }
    }

    // ── 工作区文件按需注入（v0.8.3）：当前工作区文件 BM25 检索 top-3 ──
    // 让 AI 在切换工作区后「认识」新目录下的文件（总开关 HESI_WORKSPACE_INDEX）。
    // 复用 skills 注入链路：检索命中 push 进 skillBlocks，由后续前导 system 合并逻辑
    // 并入同一条 system 消息。non-fatal，失败仅 warn，绝不影响主对话。
    if (process.env.HESI_WORKSPACE_INDEX === '1') {
      try {
        const wsi = require('../../lib/workspace-index');
        const wsLastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
        const wsQuery = (wsLastUserMsg?.content || '').toString().slice(0, 500);
        if (wsQuery) {
          const wsHits = wsi.queryWorkspaceFiles(wsQuery, 3);
          if (wsHits.length) {
            const wsLines = wsHits.map((h) => `### ${h.rel}${h.text ? `\n${h.text}` : ''}`);
            skillBlocks.push({
              role: 'system',
              content: `[工作区文件参考 - 当前工作区 ${wsi.getStatus().workspace} - 按当前问题自动检索注入，仅供参考]\n${wsLines.join('\n\n')}`,
            });
            console.log(`[workspace-index] injected ${wsHits.length} files`);
          }
        }
      } catch (wsErr) {
        console.warn('[workspace-index] injection skipped (non-fatal):', wsErr && wsErr.message);
      }
    }

    // M1 (v0.3.1): 静态段(SELF_AWARE)在前、动态段(memoryBlocks)在后。
    // ① 让 OpenAI 自动前缀缓存命中（稳定前缀）；
    // ② 修复 anthropic 分支此前只取第一个 system(=动态记忆块)导致
    //    SELF_AWARE_PROMPT 被 buildAnthropicConversation 过滤吞掉的 bug。
    contextMessages = [
      { role: 'system', content: SELF_AWARE_PROMPT },
      ...memoryBlocks,
      ...skillBlocks,
      ...contextMessages,
    ];

    // v0.5.3: 严格 Jinja 模板兼容——把前导连续 system 合并为一条。
    // 某些模型（qwen/llama 通过 vLLM/SGLang 部署）的 chat template 强制要求
    // system 仅在消息数组的第一位且只能有一条，多 system 直接 400。
    // 标准 OpenAI/Anthropic 端点对此宽容，合并后行为不变。
    {
      const firstNonSystem = contextMessages.findIndex(m => m.role !== 'system');
      if (firstNonSystem > 1) {
        const merged = contextMessages.slice(0, firstNonSystem)
          .map(m => (m && m.content != null ? String(m.content) : ''))
          .join('\n\n---\n\n');
        contextMessages = [
          { role: 'system', content: merged },
          ...contextMessages.slice(firstNonSystem),
        ];
      }
    }

    // ── B 方案：检测「全面自检 / 系统自检」意图 ──
    // 命中则把工具轮上限收紧到 6 轮（默认 50），把 LLM 调用数从 20+ 砍到 ~7，
    // 配合 A 方案的上下文封顶，几乎不可能再撞 apihub 免费档 429 限流。
    const _lastUser = [...messages].reverse().find(m => m.role === 'user');
    const _lastUserText = (_lastUser?.content || '').toString();
    // 自检意图不再收紧工具轮次：早期为规避免费档 apihub 429 而加的 6 轮硬帽已移除。
    // 现运行环境为本地 LLM / 自有 key，429 不再成立；circuit-breaker 仍兜底失控循环。

    // Determine provider and API key
    // M1（大模型接入统一模块）：provider-config 参与解析——请求级显式值优先，
    // 其次 provider-config（env 优先 + data/llm-providers.json 覆盖，支持
    // deepseek/qwen/glm/kimi/ollama 等注册表 provider），最后保留旧 env 兜底，
    // 零配置迁移（R5）。旧 OPENAI/ANTHROPIC/HESI_LLM_BASE_URL 行为完全不变。
    //
    // 里程碑 Layer1（BYOK）：请求未显式指定 provider 时，若当前登录用户配置了
    // 个人 LLM（/settings/llm），以个人配置作为请求级显式值 → 付费/模型决定权
    // 默认在服务器（公司统一），员工可自行下放；未配置则完全回落全局，零影响。
    // 员工个人模型解析已在上方 planMode/discuss 之前统一完成（P4），
    // clientKey / clientBaseUrl / model 此处已就绪，勿重复解析。
    const resolved = resolveForChat(clientProvider, clientKey, clientBaseUrl, 'chat');
    const provider = clientProvider ||
      resolved.providerId ||
      (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'openai');

    // H1 同源自洽（与 lib/llm-provider/provider-client.js 一致）：请求自指定了
    // baseUrl（clientEndpoint）时，apiKey 只取客户端提供(clientKey)，绝不可回落服务端密钥/
    // env，否则服务端密钥会被发往客户端控制的任意地址（密钥外发）。仅当走服务端 endpoint
    // （clientBaseUrl 空）时才按 clientKey → resolved.apiKey → env 回落。
    const _clientEndpoint = Boolean(clientBaseUrl);
    const apiKey = _clientEndpoint
      ? (clientKey || '')
      : (clientKey || resolved.apiKey || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || '');

    // 模型缺省：请求级 model（如 verifyMode 的规划/核查专用模型）优先，
    // 其次 provider-config 默认模型（C 净化版下前端仅能传 planModel，必须生效）
    const resolvedModel = model || resolved.model;
    // baseUrl：clientEndpoint 时用客户端自指定地址，否则用 provider-config（含 HESI_LLM_<ID>_BASE_URL 覆盖）
    const resolvedBaseUrl = _clientEndpoint ? clientBaseUrl : resolved.baseUrl;

    // 状态栏仪表盘：记录当前对话使用的 provider + model（基础信息，与限流开关无关）
    quotaState.setActiveProvider(provider, resolvedModel || model || '');

    // 2026-08-14（复刻 另一版本线视觉档案完善）：request-scoped LLM 上下文透传。
    // 把「当前会话 provider/apiKey/model/baseUrl」挂到 req，随 req 贯穿到流式工具调用点，
    // 使 inventory_identify_product / inventory_generate_features 等视觉工具复用同会话模型
    // （能力探测式：实际调用一次，模型支持看图就出结果，不支持则明确报错）。
    // llmCtx 不进日志/广播（工具执行指标只回显工具名与截断 args）。
    req._hesiLlm = {
      provider,
      apiKey,
      model: resolvedModel || model,
      baseUrl: resolvedBaseUrl || clientBaseUrl,
    };

    // 把用户附件（图片/视频/文本/代码）转成模型可理解的 content 块：
    // 后端与 uploads 同机，本地读文件转 base64 喂模型（模型无需联网抓 localhost）。
    // ⚠️ 必须放在 if(!apiKey) 之前：无 key 分支（本地 LLM / LM Studio）会提前 return，
    //    若注入调用在其后，附件将从不进入模型视野（bug 修复 2026-08-04，对照实验实锤）。
    try { await injectAttachments(contextMessages, provider); } catch (attErr) {
      console.warn('[chat] injectAttachments failed:', attErr && attErr.message);
    }

    // 权限档位：供 getChatToolDefs 过滤工具（open 档跳过 feature-flags）
    const _chatTier = req._hesiTierCfg && req._hesiTierCfg.tier;

    if (!apiKey) {
      // Bug 修复（2026-08-04）：无 key 时优先试「provider-config 解析出的本地地址」
      // （用户可能在模型服务页配置了 LM Studio 1234 / 自定义 vLLM 等），
      // 而不是只探测默认 11434——否则配置了本地 provider 也会被误报 needsKey。
      // 且用 contextMessages（含系统提示/记忆/技能），与有 key 路径一致（bug 修复 B-4）。
      //
      // 2026-08-15 回归修复（ERR_HTTP_HEADERS_SENT）：streamOpenAIWithTools 可能
      // 已写入 SSE 头之后才抛错（本地服务中途断流）。原 catch 无条件吞错继续回落，
      // 最后落到 res.status(400).json() → 头已发送 → 500 + Unhandled rejection。
      // 现在 catch 里若头已发送则直接结束响应并 return（SSE 流已开始，无法回退成
      // JSON 错误响应），未写头才继续尝试下一个本地端点。
      if (resolvedBaseUrl) {
        const tools = noTools ? undefined : getChatToolDefs(req && req._hesiSkillTools, _chatTier);
        try {
          await streamOpenAIWithTools(res, contextMessages, '', resolvedModel || model || 'local-model', resolvedBaseUrl, tools, broadcastFn, req, undefined, undefined, provider);
          return;
        } catch (_) {
          if (res.headersSent) { res.end(); return; }
          /* 本地服务不可达（尚未写头）→ 回落默认探测 */
        }
      }
      if (clientBaseUrl) {
        const tools = noTools ? undefined : getChatToolDefs(req && req._hesiSkillTools, _chatTier);
        try {
          await streamOpenAIWithTools(res, contextMessages, '', model || 'local-model', clientBaseUrl, tools, broadcastFn, req, undefined, undefined, provider);
          return;
        } catch (_) {
          if (res.headersSent) { res.end(); return; }
          /* fall through */
        }
      }

      const lmStudioBase = DEFAULT_LOCAL_LLM_BASE;
      try {
        const healthResp = await fetch(`${lmStudioBase}/v1/models`, { signal: AbortSignal.timeout(2000) });
        if (healthResp.ok) {
          const tools = noTools ? undefined : getChatToolDefs(req && req._hesiSkillTools, _chatTier);
          await streamOpenAIWithTools(res, contextMessages, '', model || 'local-model', lmStudioBase, tools, broadcastFn, req, undefined, undefined, provider);
          return;
        }
      } catch (_) {
        if (res.headersSent) { res.end(); return; }
        /* LM Studio not available */
      }
      // 双保险：任意分支已写头（SSE 已开始）就不再尝试 JSON 错误响应
      if (res.headersSent) return res.end();
      return res.status(400).json({
        error: '未配置模型服务：请在侧边栏「🤖 模型服务」配置任一 provider（或设置 OPENAI_API_KEY / 启动本地 LLM）。'
          + `本地默认端点 ${DEFAULT_LOCAL_LLM_BASE}。`,
        needsKey: true,
      });
    }

    // Set up SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    // 关闭本响应的 socket 空闲超时：长工具/Agent 委派期间 SSE 可能数分钟无数据，
    // 交由 keepalive 心跳保活，避免被 120s 默认超时误杀（前端表现为“调用工具被断开”）。
    res.setTimeout(0);

    // 将 Agent 实时输出（agent_* 事件）同步转发到本 SSE 流，
    // 让前端在工具执行期间看到进度，减少“卡住/断开”的错觉；同时保留原 WS 广播。
    const sseBroadcast = (payload) => {
      try {
        if (payload && payload.type === 'mcp_metric' &&
            typeof payload.data?.ev === 'string' && payload.data.ev.startsWith('agent_')) {
          res.write(`data: ${JSON.stringify({ type: 'tool_live', payload: payload.data })}\n\n`);
        }
      } catch { /* ignore */ }
      if (typeof broadcastFn === 'function') broadcastFn(payload);
    };

    try {
      // P1 S4：写回真实上下文 token 量（含 system + 记忆 + 技能 + 历史 + 附件文本），
      // 供压缩阈值判断——根治 tokenEstimate 只算历史导致压缩永不触发的「幽灵截断」。
      if (MemoryStore.enabled && sessionId) {
        try {
          const fullTokens = estimateTokenCount(contextMessages);
          await MemoryStore.setContextEstimate(sessionId, fullTokens);
        } catch { /* best-effort：写回失败不阻断聊天 */ }
      }
      const tools = noTools ? undefined : getChatToolDefs(req && req._hesiSkillTools, _chatTier);
      // 状态栏仪表盘：记录当前上下文规模（Hesi 本地估算，不依赖服务端探测）
      try { quotaState.setActiveContext(contextMessages.length, estimateTokenCount(contextMessages)); } catch { /* best-effort */ }
      if (provider === 'anthropic') {
        await streamAnthropicWithTools(res, contextMessages, apiKey, resolvedModel || model, resolvedBaseUrl || clientBaseUrl, tools, sseBroadcast, req, undefined, req.body.reasoningEffort, provider);
      } else {
        await streamOpenAIWithTools(res, contextMessages, apiKey, resolvedModel || model, resolvedBaseUrl || clientBaseUrl, tools, sseBroadcast, req, undefined, req.body.reasoningEffort, provider);
      }
    } catch (err) {
      // 诊断日志：把真实报错打进服务端，便于定位是 apihub/网络还是本地逻辑。
      console.error('[chat] stream error:', err && err.message ? err.message : err);
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.status(500).json({ error: err.message });
      }
    }

    // ── Memory post-processing (M4/M5): fire-and-forget, never blocks SSE ──
    // Compaction / fact extraction may call the LLM; run async after the
    // response streams so the user never waits on it.
    if (MemoryStore.enabled && sessionId) {
      MemoryStore.commit(sessionId).catch((e) => console.error('[chat] MemoryStore.commit failed:', e?.message));
      // 上下文压缩始终执行（属窗口管理，非"生成记忆"）；事实抽取受 memoryEnabled 闸控。
      // 显式传 baseUrl：否则 llm-bridge 兜底 env，本地 LLM 用户走 HESI_LLM_BASE_URL。
      MemoryStore.compactIfNeeded(sessionId, { apiKey, provider: clientProvider, model, baseUrl: clientBaseUrl })
        .catch((e) => console.error('[chat] compactIfNeeded failed:', e?.message));
      if (memoryEnabled !== false) {
        // Phase1 per-user：事实抽取归属当前请求用户
        MemoryStore.extractFacts(sessionId, { apiKey, provider: clientProvider, model, baseUrl: clientBaseUrl, userId: req.user && req.user.id })
          .catch((e) => console.error('[chat] extractFacts failed:', e?.message));
      }
    }

    // ── M5 后续增强：服务端汇总日志（切模型/跨会话对比用，零存储耦合）──
    if (sessionId && res._hesiMetrics) {
      const m = res._hesiMetrics;
      const estSaved = (m.cacheReadTokens || 0) + (m.toolCacheHits || 0) * 800 + (m.experienceHits || 0) * 1500;
      try {
        if (process.env.HESI_DEBUG === '1') console.log('[chat-benefits] session=%s cacheRead=%d cacheWrite=%d toolReuse=%d exp=%d skills=%d compact=%d compactedMsgs=%d estSaved=%d actualUsed=%d',
          sessionId, m.cacheReadTokens || 0, m.cacheCreationTokens || 0, m.toolCacheHits || 0,
          m.experienceHits || 0, m.skillsInjected || 0, m.compactCount || 0, m.compactedMsgs || 0, estSaved, m.actualUsed || 0);
      } catch {}
    }
  });

  // ──────────────────────────────────────────────
  // GET /api/chat/status — Check if AI is configured
  // ──────────────────────────────────────────────
  // C 净化版（v0.8.0）：以 provider-config 为事实源（env 优先 + data 文件覆盖），
  // 任意已配置 provider（含本地）即视为可用；旧 env OPENAI/ANTHROPIC 自动映射。
  router.get('/chat/status', (req, res) => {
    let anyConfigured = false;
    const providers = {};
    try {
      const { getAllConfigs } = require('../../lib/llm-provider/provider-config');
      for (const c of getAllConfigs()) {
        providers[c.id] = c.configured;
        if (c.configured) anyConfigured = true;
      }
    } catch { /* 模块异常时回落旧 env 判断 */ }
    if (!anyConfigured) {
      anyConfigured = !!(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
    }
    res.json({ configured: anyConfigured, providers });
  });

  // ──────────────────────────────────────────────
  // GET /api/chat/context-usage — P0.6 单会话上下文窗口占用率（只读）
  //   ?sessionId=xxx [&model=yyy]
  // 复用 v0.3.1 P1 已落地的数据：session.contextEstimate（index 每轮回写）
  // + ContextWindowManager 三层窗口策略。零新存储、零写入。
  // ──────────────────────────────────────────────
  router.get('/chat/context-usage', (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || '').trim();
      if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });

      const info = MemoryStore.getContextInfo(sessionId);
      if (!info) return res.status(404).json({ error: 'session not found' });

      // model 优先级：前端显式传参（当前选中模型） > session 记录 > 空（走 fallback 窗口）
      const model = String(req.query.model || info.model || '').trim();
      const windowTokens = cwManager.effectiveContext(model);
      const contextEstimate = info.contextEstimate;
      const pct = windowTokens > 0
        ? Math.round((contextEstimate / windowTokens) * 1000) / 10
        : 0;

      // 窗口来源（与 ContextWindowManager 三层策略对应，仅用于 tooltip 展示）
      const { DEFAULT_FALLBACK_CONTEXT } = require('../../lib/context-window');
      let source = 'fallback';
      const envCtx = Number(process.env.HESI_EFFECTIVE_CONTEXT);
      if (Number.isFinite(envCtx) && envCtx > 0) source = 'effective-context';
      else if (windowTokens !== DEFAULT_FALLBACK_CONTEXT) source = 'model-map';

      return res.json({
        model: model || null,
        contextEstimate,
        windowTokens,
        pct,
        compactThreshold: cwManager.compactThreshold(model),
        maxOutputTokens: cwManager.maxOutputTokens(model),
        source,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // POST /api/chat/tools — Non-streaming tool execution
  // Used by MCP's ai_chat tool (avoids SSE parsing issues)
  // ──────────────────────────────────────────────
  router.post('/chat/tools', async (req, res) => {
    const { messages, model, apiKey: clientKey, provider: clientProvider, baseUrl: clientBaseUrl, sessionId } = req.body;

    // ── 访客/只读角色（无 workspaces:write）禁调工具执行端点（防经 LLM 触发 RCE）──
    const _r = req.user && req.user.role;
    const _canExec = _r === 'admin' || rbac.can(_r || 'guest', 'workspaces:write');
    if (!_canExec) return res.status(403).json({ error: '访客/只读角色不可调用工具执行端点' });

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages array is required' });
    }

    // bug 修复（2026-08-04）：非流式工具路由接入 provider-config（此前漏接，
    // data/llm-providers.json 或 HESI_LLM_<ID>_BASE_URL 配置在此路由不生效）
    const resolved = resolveForChat(clientProvider, clientKey, clientBaseUrl, 'chat');
    const provider = clientProvider ||
      resolved.providerId ||
      (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'openai');

    // H1 同源自洽（与 lib/llm-provider/provider-client.js 一致）：自指定 baseUrl 时
    // apiKey 只取 clientKey，绝不可回落服务端密钥/env（防密钥外发）。
    const _clientEndpoint = Boolean(clientBaseUrl);
    const apiKey = _clientEndpoint
      ? (clientKey || '')
      : (clientKey || resolved.apiKey || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || '');

    const resolvedModel = model || resolved.model;
    const resolvedBaseUrl = _clientEndpoint ? clientBaseUrl : resolved.baseUrl;

    // 状态栏仪表盘：记录当前对话使用的 provider + model（基础信息）
    quotaState.setActiveProvider(provider, resolvedModel || model || '');

    // 附件注入（与主聊天路由一致）：放在 if(!apiKey) 之前，保证无 key 本地路径也生效。
    // bug 修复（2026-08-04）：本路由此前从未调用 injectAttachments，MCP ai_chat 带附件时模型读不到。
    try { await injectAttachments(messages, provider); } catch (attErr) {
      console.warn('[chat/tools] injectAttachments failed:', attErr && attErr.message);
    }

    if (!apiKey) {
      // 本地 provider（用户配置的 lmstudio/ollama 等）→ 直接用其 baseUrl
      if (resolvedBaseUrl) {
        try {
          const result = await nonStreamingChat(messages, '', resolvedModel || 'local-model', 'openai', resolvedBaseUrl, broadcastFn, sessionId, req._hesiTierCfg, req);
          return res.json({ success: true, ...result });
        } catch (_) { /* 本地服务不可达则回落默认探测 */ }
      }
      if (clientBaseUrl) {
        try {
          const result = await nonStreamingChat(messages, '', model || 'local-model', 'openai', clientBaseUrl, broadcastFn, sessionId, req._hesiTierCfg, req);
          return res.json({ success: true, ...result });
        } catch (_) { /* custom base URL failed */ }
      }

      const lmStudioBase = DEFAULT_LOCAL_LLM_BASE;
      try {
        const healthResp = await fetch(`${lmStudioBase}/v1/models`, { signal: AbortSignal.timeout(2000) });
        if (healthResp.ok) {
          const result = await nonStreamingChat(messages, '', model || 'local-model', 'openai', lmStudioBase, broadcastFn, sessionId, req._hesiTierCfg, req);
          return res.json({ success: true, ...result });
        }
      } catch (_) { /* LM Studio not available */ }
      return res.status(400).json({
        error: '未配置模型服务：请在侧边栏「🤖 模型服务」配置任一 provider。',
        needsKey: true,
      });
    }

    try {
      const result = await nonStreamingChat(messages, apiKey, resolvedModel || model, provider, resolvedBaseUrl || clientBaseUrl, broadcastFn, sessionId, req._hesiTierCfg, req);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 限流状态查询：供顶部栏显示剩余配额/倒计时/自动切换提示
  router.get('/quota-state', (_req, res) => {
    try {
      res.json({
        enabled: quotaState.ENABLED,
        states: quotaState.getAllStates(),
        active: quotaState.getActiveProvider(),
        context: quotaState.getActiveContext(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = {
  createRouter,
  // Exported for unit testing
  streamAnthropicWithTools,
  parseAnthropicStream,
  buildAnthropicConversation,
  // 导出「非流式工具调用环」——供 Plan 全自动执行器复用（与 AI 助手同一套
  // QCLI_TOOLS + executeToolCall + 3min 熔断 + pruneToolContext，不重新实现）。
  nonStreamingChat,
};
