/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Bot Dispatch — forward a bot task into the Hesi chat session
//
// 任务派发：把统一 inbound 组装成 /api/chat 请求体，经内部 HTTP 转发到
// 现有 chat 会话（复用 LLM/Plan 全链路，不新建执行引擎——反臃肿红线）。
//
// 设计取舍：
// - 内部转发走本机 HTTP（127.0.0.1:{getPort()}），与前端同路径，天然复用
//   chatLimiter / 流式 / 审批等全部既有行为；
// - 失败时返回结构化错误，由调用方（平台适配器）回传用户；
// - 长任务（planMode）由 chat 的 SSE 流处理，这里只负责「提交」，
//   完成回传见 adapter 层异步订阅方案（M4）。
// ============================================================
const { internalHeaders } = require('../../lib/internal-token');
const { internalFetch } = require('../../lib/internal-request');
// Phase6 (P0-2/P1-5)：bot 通道低权硬化 —— permissions 固定注入受限档位（复用 Phase1 封顶逻辑）
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { TIER_IDS } = require('../../lib/policy-service');

const DEFAULT_TIMEOUT_MS = 120000; // 同步短任务 2min；planMode 走 SSE 不在此限

/**
 * bot 请求的权限档位（服务端注入，不信任调用方）：
 * 固定取最保守档（默认 'default'），杜绝「个人机配了 open 档 → bot 消息也能 RCE」。
 * 个人自用可经 HESI_BOT_PERM_MODE 放宽；非法值一律回退 default。
 * 注：default 已是三档中最保守（workspace 作用域 + 审批 + 拦内网），bot 不需更激进的自有档位。
 */
function botPermMode() {
  const m = String(process.env.HESI_BOT_PERM_MODE || '').trim().toLowerCase();
  return TIER_IDS.includes(m) ? m : 'default';
}

/**
 * 派发一条 bot 消息到 Hesi chat 会话。
 * @param {object} inbound — normalizeInbound 的输出
 * @param {{ model?: string, provider?: string, apiKey?: string, planMode?: boolean, sessionId?: string, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, reply: string, status?: number, error?: string }>}
 */
async function dispatchToChat(inbound, opts = {}) {
  const body = buildRequest(inbound, opts);
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // 带进程内自调用凭据：AUTH_MODE=enterprise（回环也强制登录）时这条转发不带
    // cookie，requireAuth 恒 401 —— bot 消息全部静默失败（handleInbound 只
    // console.warn，用户看到的现象是「机器人不回话」）。
    // webhook 入口本身在 routes/bots/index.js 已做签名校验，这里不额外放宽外部可达面。
    const headers = { 'Content-Type': 'application/json', ...internalHeaders() };
    // bug 修复（2026-08-04）：服务配置 REQUIRE_LOOPBACK=true（严格模式）时
    // 回环不再豁免鉴权——内部转发必须带 token，否则 bot 消息全部 401 静默失败。
    const token = process.env.QCLI_ACCESS_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;
    // 2026-08-14：内部转发协议自适应（https 模式自签证书容忍）——
    // 此前硬编码 http:// 在 https 模式下 http 端口不通 → fetch failed → bot 全失败。
    const res = await internalFetch('/api/chat', {
      method: 'POST',
      headers,
      body,
      timeoutMs,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, reply: '', status: res.status, error: text.slice(0, 500) || `HTTP ${res.status}` };
    }
    // /api/chat 返回 SSE 流（正文在 type:'token' 事件）——不能用 res.json() 解析
    // （bug 修复 2026-08-04：修复前恒回"✅ 已受理"，机器人模式拿不到 AI 回复）。
    const reply = await collectSseReply(res);
    return { ok: true, reply, status: 200 };
  } catch (err) {
    return { ok: false, reply: '', error: err && err.name === 'AbortError' ? 'bot: dispatch timeout' : (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取 /api/chat 的 SSE 流，收集所有 type:'token' 正文片段拼成完整回复。
 * @param {Response} res
 * @returns {Promise<string>}
 */
async function collectSseReply(res) {
  const reader = res.body && res.body.getReader();
  if (!reader) return '✅ 已受理';
  const decoder = new TextDecoder();
  let buffer = '';
  let reply = '';
  let done = false;
  while (!done) {
    const { done: streamDone, value } = await reader.read();
    if (streamDone) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      const payload = trimmed.slice(6).trim();
      if (payload === '[DONE]') { done = true; break; }
      try {
        const evt = JSON.parse(payload);
        if (evt && evt.type === 'token' && typeof evt.content === 'string') {
          reply += evt.content;
        } else if (evt && evt.type === 'error' && evt.message) {
          reply += `${reply ? '\n' : ''}⚠️ ${evt.message}`;
        }
      } catch { /* 非 JSON 帧忽略 */ }
    }
  }
  return reply.trim() || '✅ 已受理';
}

/**
 * 组装 /api/chat 请求体（复用 adapter.buildChatRequest 的逻辑，这里独立成函数
 * 避免循环依赖：adapter 是纯转换，dispatch 负责调用）。
 * @param {object} inbound
 * @param {object} [opts]
 * @returns {object}
 */
function buildRequest(inbound, opts = {}) {
  // Phase6：群消息（chatType=2，QQ 群@机器人）默认只读（disableTools 纯问答），
  // 企业/团队部署默认保守；HESI_BOT_GROUP_TOOLS=1 可放宽（个人自用）。
  const isGroup = inbound && inbound.chatType === 2;
  const groupReadOnly = isGroup && process.env.HESI_BOT_GROUP_TOOLS !== '1';
  // 2026-08-14：bot 附件（图片等）透传给 chat——否则 AI 看不到（"无法认到图片"）。
  const userMsg = { role: 'user', content: inbound.text };
  if (Array.isArray(inbound.attachments) && inbound.attachments.length) {
    userMsg.attachments = inbound.attachments;
  }
  return {
    messages: [userMsg],
    model: opts.model,
    provider: opts.provider || inbound.provider,
    apiKey: opts.apiKey,
    planMode: opts.planMode === true,
    sessionId: opts.sessionId || `bot:${inbound.platform}:${inbound.chatId}`,
    // Phase6：受限 permissions（bot 恒走保守档）+ 群消息只读
    permissions: { mode: botPermMode() },
    disableTools: opts.disableTools === true || groupReadOnly,
  };
}

module.exports = { dispatchToChat, buildRequest, collectSseReply };
