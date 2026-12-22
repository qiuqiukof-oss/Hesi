/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Chat Utilities — shared helpers extracted from routes/chat.js
//
// Contains: token estimation, message trimming, URL helpers,
// safe error parsing, and XML tool call parsing.
// ============================================================

// URL 构建器（normalizeBaseUrl / buildApiUrl）已抽到 lib/llm/url.js 共用，
// 此处再导出以保持向后兼容（chat 子系统内多个文件从 ./utils 引入）。
const { normalizeBaseUrl, buildApiUrl } = require('../../lib/llm/url');
const quotaState = require('../../lib/llm-provider/quota-state');

// ── LLM 调用容错配置（均可用环境变量覆盖，便于慢模型 / 不稳定网络调优）──
// 单轮模型 HTTP 调用超时（毫秒）：默认 3 分钟。超时即触发重试（见 fetchLlmWithRetry）。
const API_FETCH_TIMEOUT_MS = Number(process.env.HESI_LLM_API_TIMEOUT_MS) || 180_000;
// 流式响应空闲超时（毫秒）：流式读取时若超过该时长无任何新字节，判定断流。
// 默认 300s (5分钟) —— 远端 / 慢模型（如 apihub）在生成途中可能停顿较久，120s 过于激进易误杀。
const STREAM_IDLE_TIMEOUT_MS = Number(process.env.HESI_LLM_STREAM_IDLE_MS) || 300_000;
// 单轮调用失败后的最大重试次数（网络错误 / 5xx / 429 触发），默认 3 次。
const LLM_MAX_RETRIES = Math.max(0, Number(process.env.HESI_LLM_MAX_RETRIES) || 3);
// 重试退避基数（毫秒），指数退避 = base * 2^(attempt-1)。默认 1000ms。
const LLM_RETRY_BASE_MS = Number(process.env.HESI_LLM_RETRY_BASE_MS) || 1_000;
// 流式传输「中途断流」后的最大重试次数（与 fetch 连接重试相互独立）：
// 解决「上游 SSE 在生成途中关闭连接 → 回复被静默腰斩」。默认 5 次（原 3 次偏少，免费 API 常需多次重试）。
const STREAM_MAX_RETRIES = Math.max(0, Number(process.env.HESI_LLM_STREAM_RETRIES) || 5);
// 最终回答（无工具调用）被截断后「断点续传」的最大次数：
// 把已收到的半截内容回灌模型让其「从中断处继续」，多段拼成完整回答。
// 专门破解上游(apihub 等代理)对单次响应的长度/时长上限（单次长文本必被掐断、重试无效时）。默认 8 次（原 5 次不够）。
const CONTINUE_ROUNDS = Math.max(0, Number(process.env.HESI_LLM_CONTINUE_ROUNDS) || 8);
// 单次请求「工具链总时长」硬上限（毫秒）：默认 15 分钟，允许长任务 Agent（如 agent_delegate 最多 300s / "全面自检"类多工具任务）完整跑完并生成总结。可用 HESI_LLM_MAX_DURATION_MS 覆盖。
const MAX_TOTAL_DURATION_MS = Number(process.env.HESI_LLM_MAX_DURATION_MS) || 900_000;

/**
 * 带有限重试的 LLM Fetch 封装 —— 直接解决「网络 / 远程瞬时抖动导致对话被中断」。
 *
 * 重试范围严格限定在「取得响应之前」：即 fetch 失败、或响应非 2xx（仅 429/5xx）。
 * 一旦 response.ok 进入流式解析（parseStreamAndCollectTools），不再整体重来，
 * 以免前端已收到的 token 重复 / 乱序。
 *
 * 触发重试：网络错误（fetch 抛 TypeError，如 ECONNRESET / DNS / 连接被重置）、
 *          调用超时（AbortSignal.timeout → AbortError）、HTTP 429 或 5xx。
 * 不重试（直接抛错）：4xx（非 429，如密钥 / 参数错误），重试无意义。
 *
 * @param {string} url - 目标端点
 * @param {Record<string,string>} headers - 请求头（含鉴权）
 * @param {object} bodyObj - 请求体对象（内部 JSON.stringify）
 * @param {{res?:import('express').Response, retryReasonLabel?:string, isAborted?:()=>boolean}} [opts]
 * @returns {Promise<Response>} 仅在 ok 时返回，由调用方继续流式解析
 */
async function fetchLlmWithRetry(url, headers, bodyObj, opts = {}) {
  const { res, retryReasonLabel = '模型接口', isAborted, providerId } = opts;
  let lastErr;
  for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
    if (isAborted && isAborted()) {
      throw new Error('client aborted');
    }
    if (attempt > 0) {
      const delay = LLM_RETRY_BASE_MS * Math.pow(2, attempt - 1);
      if (res && !res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: 'status', message: `⚠️ ${retryReasonLabel}暂时不可用，第 ${attempt} 次重试（${Math.round(delay)}ms 后）…` })}\n\n`);
      }
      await new Promise(r => { setTimeout(r, delay); });
    }
    const signal = AbortSignal.timeout(API_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyObj),
        signal,
      });
      if (providerId) quotaState.recordResponse(providerId, response.status, response.headers);
      if (!response.ok) {
        const errBody = await response.text();
        const status = response.status;
        // 429 限流：免费额度耗尽 / 请求过频 —— 非瞬时故障，重试只会挥霍本就有限的额度，
        // 故**不重试**，立即抛出清晰错误，交由上层直接中断并提示用户。
        if (status === 429) {
          throw new Error(`RATE_LIMIT: ${safeApiError(response, errBody, retryReasonLabel)}`);
        }
        // 5xx 瞬时故障 → 重试
        if (status >= 500) {
          lastErr = new Error(safeApiError(response, errBody, retryReasonLabel));
          continue;
        }
        // 其它 4xx（密钥 / 参数错）不重试，直接抛结构化错误
        throw new Error(safeApiError(response, errBody, retryReasonLabel));
      }
      return response;
    } catch (err) {
      // 调用超时（AbortError）→ 重试
      if (err.name === 'AbortError') {
        lastErr = new Error(`${retryReasonLabel} 调用超时（>${API_FETCH_TIMEOUT_MS}ms）`);
        continue;
      }
      // 网络层错误（ECONNRESET / DNS / fetch failed）→ 重试，并记录软限流
      if (err instanceof TypeError) {
        if (providerId) {
          const code = (err.cause && err.cause.code) || err.code || '';
          quotaState.recordSoftThrottle(providerId, String(code) || 'network-error');
        }
        lastErr = err;
        continue;
      }
      // 其余（含上面 4xx 抛出的结构化错误）直接上抛，不重试
      throw err;
    }
  }
  // 网络层错误（重试耗尽）：把真实错误码（ECONNRESET/EPIPE/ECONNABORTED）带进 message，
  // 供上层 stream() 自动切换判定（F2 修复；Node fetch 的 TypeError 仅 message='fetch failed'，
  // 真实码在 err.cause.code，需显式透传）。
  if (lastErr instanceof TypeError) {
    const code = (lastErr.cause && lastErr.cause.code) || lastErr.code || '';
    throw new Error(`NETWORK_ERROR${code ? `:${code}` : ''}: ${retryReasonLabel} 调用在重试后仍然失败（${lastErr.message}）`);
  }
  throw lastErr || new Error(`${retryReasonLabel} 调用在重试后仍然失败`);
}

/**
 * Estimate token count from message array.
 * 更接近真实：中文 ~1.5 token/字、英文 ~0.3 token/词，统一用 len/1.6 近似。
 * 比旧版 len/2 更贴近中文实际，避免「阈值虚高导致永远不裁剪」。
 * Handles both string content (OpenAI) and content block arrays (Anthropic tool rounds).
 * @param {Array<{role?:string, content?:string|Array<{type:string, text?:string}>}>} msgs
 * @returns {number}
 */
function estimateTokenCount(msgs) {
  const lenOf = (c) => {
    if (typeof c === 'string') return c.length;
    if (Array.isArray(c)) return c.reduce((a, b) => a + (b?.text?.length || 0), 0);
    return 0;
  };
  const totalChars = msgs.reduce((a, m) => a + lenOf(m.content), 0);
  return Math.ceil(totalChars / 1.6);
}

/**
 * Trim conversation history to prevent context overflow.
 * Keeps the system prompt (if present) and the N most recent messages.
 *
 * G10（权限三档）：限额可由档位策略覆盖。不传 ctx 时严格等于历史行为
 * （100000 token / 保留尾部 20 条），保证零回归。
 *
 * @param {Array<{role?:string, content?:any}>} msgs
 * @param {{maxHistoryTokens?:number, historyTailKeep?:number}} [ctx] 档位上下文策略（见 lib/permission-tier.contextPolicy）
 * @returns {Array<{role?:string, content?:any}>}
 */
function trimHistory(msgs, ctx = {}) {
  const maxHistoryTokens = Number(ctx.maxHistoryTokens) > 0 ? Number(ctx.maxHistoryTokens) : 100000;
  const tailKeep = Number(ctx.historyTailKeep) > 0 ? Number(ctx.historyTailKeep) : 20;
  if (estimateTokenCount(msgs) <= maxHistoryTokens) return msgs;
  const systemMsg = msgs[0]?.role === 'system' ? msgs[0] : null;
  const tail = msgs.slice(-tailKeep);
  return systemMsg ? [systemMsg, ...tail] : tail;
}

/**
 * G10：把权限档位的上下文策略投影成 trimHistory / capToolRounds 两处入参。
 *
 * 单一映射点（反臃肿）：stream-openai.js 与 stream-anthropic.js 共用，避免两处各写一份
 * 键名转换（contextPolicy.capMaxTokens → capToolRounds.maxTokens）而漂移。
 *
 * @param {object} [tierCfg] resolveTier 产物（req._hesiTierCfg）；缺省即默认档
 * @param {{effectiveContext?:number}} [runtime] 模型有效窗口（open 档按 windowRatio 派生上限）
 * @returns {{history:{maxHistoryTokens:number, historyTailKeep:number}, cap:{keepRecentRounds:number, maxTokens:number, maxToolResultChars:number}, tierLevel:number}}
 */
function contextOptsFrom(tierCfg, runtime = {}) {
  // G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
  const { contextPolicy } = require('../../lib/policy-service');
  const p = contextPolicy(tierCfg, runtime);
  return {
    history: { maxHistoryTokens: p.maxHistoryTokens, historyTailKeep: p.historyTailKeep },
    cap: {
      keepRecentRounds: p.keepRecentRounds,
      maxTokens: p.capMaxTokens,
      maxToolResultChars: p.maxToolResultChars,
    },
    tierLevel: p.tierLevel,
  };
}

/**
 * 判定工具结果文本是否表示「失败」。
 * 用于 capToolRounds 压缩占位符诚实化，根治「伪造成功信号」驱动的循环错误操作（根因 #6）。
 * 命中 Hesi 各执行工具失败输出约定：
 *   - terminal.js:92  `Exit code: N`（N!=0）
 *   - agent.js:194 / workbuddy.js:68  `执行失败 (退出码: N)`
 *   - 通用错误标记（Error:/Traceback/exception/denied/not found 等）
 * 纯启发式：误判（成功当失败）仅导致少压缩一点（低风险）；漏判（失败当成功）正是要修的 bug。
 */
function isLikelyToolFailure(content) {
  if (typeof content !== 'string' || !content.trim()) return false;
  const markers = [
    /exit code:\s*[1-9]/i,            // 非零退出码（terminal.js）
    /退出码:\s*[1-9]/,                 // agent/workbuddy 执行失败
    /执行失败|命令执行失败/,
    /\b(error:|traceback|exception)\b/i,
    /(fatal|denied|permission denied|not found|no such file|command not found)/i,
    /(eacces|enoent|eaddrinuse|etimedout|econnrefused)/i,
    /(编译错误|操作失败|权限不足|找不到|未找到|错误：)/,
  ];
  return markers.some((re) => re.test(content));
}

/**
 * 封顶 agentic 循环的历史体量，防止「上下文雪球」几何增长撞限流（429）。
 *
 * 根因：stream 循环每轮把完整 currentMessages（含之前所有 tool 结果）原样重发给模型，
 *      多轮后单轮 prompt 体量几何膨胀，免费档 token/分钟上限必被冲爆。
 *
 * 策略（纯字符串操作，零额外 LLM 调用，不破坏 assistant(tool_calls)→tool 消息结构）：
 *   1. 单条 tool 结果超过 maxToolResultChars → 截断为「头+尾+省略说明」（防单条爆量）。
 *   2. 总 token 超 maxTokens 且工具轮数 > keepRecentRounds → 把更早的 tool 结果压缩为短占位。
 *      关键修正（B3）：占位符**诚实区分成功/失败**，被压缩的 tool 结果若是失败（stderr/非零退出码）
 *      绝不伪称「已成功执行」，且失败结果**优先保留指纹**（仅当极度超预算才压并带失败标记），
 *      避免 LLM 误判步骤状态而重复踩坑（循环错误操作的根因）。
 *
 * @param {Array<{role?:string, content?:any, tool_calls?:Array, tool_call_id?:string, name?:string}>} messages
 * @param {{keepRecentRounds?:number, maxTokens?:number, maxToolResultChars?:number}} [opts]
 * @returns {Array} 原地修改 messages（tool 结果 content 被压缩/截断）后返回同一引用
 */
function capToolRounds(messages, opts = {}) {
  const keepRecentRounds = opts.keepRecentRounds ?? 6;
  const maxTokens = opts.maxTokens ?? 60000;
  const maxToolResultChars = opts.maxToolResultChars ?? 6000;

  // ── 1) 单条 tool 结果硬截断（无论新旧，防单条爆量）──
  for (const m of messages) {
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > maxToolResultChars) {
      const head = m.content.slice(0, Math.floor(maxToolResultChars * 0.7));
      const tail = m.content.slice(-Math.floor(maxToolResultChars * 0.2));
      m.content = `${head}\n…[中间已省略 ${m.content.length - maxToolResultChars} 字符]…\n${tail}\n[注：单条工具结果超过 ${maxToolResultChars} 字符，已截断以节约上下文]`;
    }
  }

  // ── 2) 总 token 超预算 → 压缩更早的 tool 轮 ──
  if (estimateTokenCount(messages) <= maxTokens) return messages;

  // 用 tool_call_id → 工具名 映射，给压缩占位带上工具名
  const nameByToolId = {};
  const rounds = []; // 每个工具轮 = { assistantIdx, toolIdxs: [] }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      rounds.push({ assistantIdx: i, toolIdxs: [] });
      for (const tc of m.tool_calls) nameByToolId[tc.id] = tc?.function?.name || '';
    } else if (m.role === 'tool' && rounds.length) {
      rounds[rounds.length - 1].toolIdxs.push(i);
    }
  }

  if (rounds.length <= keepRecentRounds) return messages; // 轮数不多，无需压缩旧轮

  // 收集「旧轮（超出 keepRecentRounds 的）」里所有 tool 消息索引。
  // 失败优先保留：成功消息先压，失败消息排后（失败指纹是 LLM 学习的信号，避免重复踩坑）。
  const recentKeepStart = rounds.length - keepRecentRounds;
  const compressible = [];
  for (let r = 0; r < recentKeepStart; r++) {
    for (const ti of rounds[r].toolIdxs) compressible.push(ti);
  }
  compressible.sort((a, b) => {
    const fa = isLikelyToolFailure(messages[a]?.content) ? 1 : 0;
    const fb = isLikelyToolFailure(messages[b]?.content) ? 1 : 0;
    return fa - fb; // 失败(1)排后 → 失败消息更晚被压缩
  });

  // 仅当总 token 极度超预算（>maxTokens*1.5）才压缩失败消息；否则失败指纹原样保留
  // （step1 的单条截断已保留错误头部），让 LLM 看到「试过且失败」，不再伪称成功。
  const extremeOver = estimateTokenCount(messages) > maxTokens * 1.5;
  for (const ti of compressible) {
    const tm = messages[ti];
    if (tm.role !== 'tool') continue;
    const name = tm.name || nameByToolId[tm.tool_call_id] || 'unknown';
    const origLen = typeof tm.content === 'string' ? tm.content.length : JSON.stringify(tm.content || '').length;
    const failed = isLikelyToolFailure(tm.content);
    if (failed && !extremeOver) {
      // 保留失败指纹：跳过重压缩（step1 已截断保留错误头部），避免 LLM 误判而重复同样操作
      continue;
    }
    if (failed) {
      const head = typeof tm.content === 'string' ? tm.content.slice(0, 80) : '';
      tm.content = `[工具结果已压缩省略 — ${name} 曾执行但失败：${head || '(无文本输出)'}；原返回约 ${origLen} 字符，请勿重复同样操作，应换思路]`;
    } else {
      tm.content = `[工具结果已压缩省略 — ${name} 已成功执行，原返回约 ${origLen} 字符，此处不重发以节约上下文]`;
    }
  }
  return messages;
}

/**
 * 截断工具结果用于前端预览（与上下文裁剪无关）。
 * 仅用于 SSE 广播 tool_call_end 给浏览器渲染卡片预览，
 * 不影响推给模型的 currentMessages 内容（那一份在 stream 循环里由 capToolRounds 独立处理）。
 * @param {string|undefined} s
 * @param {number} [maxChars=1000]
 * @returns {string|undefined}
 */
function capToolResultPreview(s, maxChars = 1000) {
  if (typeof s !== 'string') return undefined;
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars)  }\n…[结果预览已截断，原长 ${s.length} 字符]`;
}

/**
 * Safely parse an API error response, redacting any sensitive data.
 * Returns a safe error message without exposing API keys or request bodies.
 * @param {import('express').Response} resp - The fetch Response object
 * @param {string} body - Raw response body text
 * @param {string} label - Provider label (e.g. 'OpenAI API')
 * @returns {string}
 */
function safeApiError(resp, body, label) {
  try {
    const parsed = JSON.parse(body);
    // OpenAI format: { error: { message: "..." } }
    if (parsed.error?.message) return `${label} error: ${parsed.error.message}`;
    // Anthropic format: { error: { message: "..." } }
    // Generic format: { message: "..." }
    if (parsed.message) return `${label} error: ${parsed.message}`;
  } catch { /* non-JSON body */ }
  return `${label} error (HTTP ${resp.status})`;
}

/**
 * Parse a <tool_call> XML string into a tool call object.
 * Supports formats:
 *    <tool_call><function=NAME><parameter=KEY>VAL</parameter></function></tool_call>
 *    <tool_call><function>NAME</function><parameter name="KEY">VAL</parameter></tool_call>
 * @param {string} xml
 * @returns {{ id: string, name: string, arguments: string } | null}
 */
function parseTextToolCall(xml) {
  // Extract function name: <function=NAME> or <function>NAME</function>
  let name = '';
  const funcAttrMatch = xml.match(/<function\s*=\s*([^\s>\/]+)/);
  const funcTagMatch = xml.match(/<function>([^<]+)<\/function>/);
  if (funcAttrMatch) name = funcAttrMatch[1].trim();
  else if (funcTagMatch) name = funcTagMatch[1].trim();
  if (!name) return null;

  // Extract parameters: <parameter=KEY>VAL</parameter> or <parameter name="KEY">VAL</parameter>
  const params = {};
  const paramAttrRe = /<parameter\s*=\s*([^>]+?)>(.*?)<\/parameter\s*>/g;
  const paramNameRe = /<parameter\s+name\s*=\s*["']([^"']+)["']>(.*?)<\/parameter\s*>/g;
  let m;
  while ((m = paramAttrRe.exec(xml)) !== null) params[m[1].trim()] = m[2].trim();
  while ((m = paramNameRe.exec(xml)) !== null) params[m[1].trim()] = m[2].trim();

  return { id: `txtc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name, arguments: JSON.stringify(params) };
}

/**
 * Get the internal API base URL for Hesi.
 * @returns {string}
 */
function getApiBase() {
  return `http://127.0.0.1:${require('../../lib/port').getPort()}/api`;
}

module.exports = {
  estimateTokenCount,
  trimHistory,
  contextOptsFrom,
  capToolRounds,
  capToolResultPreview,
  safeApiError,
  parseTextToolCall,
  normalizeBaseUrl,
  buildApiUrl,
  getApiBase,
  API_FETCH_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  LLM_MAX_RETRIES,
  LLM_RETRY_BASE_MS,
  STREAM_MAX_RETRIES,
  CONTINUE_ROUNDS,
  MAX_TOTAL_DURATION_MS,
  fetchLlmWithRetry,
};
