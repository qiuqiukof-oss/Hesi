/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Commander Tools — 云端指挥官网页会话（Gemini / ChatGPT）MCP 工具
//
// 传输层薄封装：全部经 Hesi 本地 HTTP API（/api/browser/commander/*）
// 操作已连接的 CDP 浏览器里已登录的网页会话（有头、明文可见）。
// 工具：commander_open / commander_ask / commander_new_chat /
//       commander_screenshot / commander_status
// ============================================================
const { apiBrowserPost, apiBrowserGet } = require("./http-client");

const ENGINES = ["gemini", "chatgpt"];

const engineProp = {
  type: "string",
  enum: ENGINES,
  description: "Target web engine: 'gemini' or 'chatgpt'. 中文：目标网页引擎（gemini 或 chatgpt）。",
};

const toolDefinitions = [
  {
    name: "commander_open",
    description:
      "Open (or reuse) the logged-in web chat page for the given engine in the SAME Hesi CDP browser " +
      "(headful, port 9222, reuses the persistent profile login). Does not touch the Hesi admin page. " +
      "Returns structured status: ok | login_required | captcha | rate_limited | ui_changed | not_open. " +
      "中文：在 Hesi 同一个 CDP 浏览器（有头、9222）中打开/复用已登录的 Gemini 或 ChatGPT 页面；返回结构化状态。",
    inputSchema: {
      type: "object",
      properties: {
        engine: engineProp,
        fresh: {
          type: "boolean",
          description: "If true, reload the engine home page (new chat) even if an engine tab already exists. 中文：为 true 时重载到引擎首页（新会话）。",
        },
        contextIndex: {
          type: "number",
          description: "Optional browser farm context index to use (advanced). Default: reuse an existing engine tab, else open a new tab in the default persistent context. 中文：可选，指定浏览器农场 context 索引。",
        },
      },
      required: ["engine"],
    },
  },
  {
    name: "commander_ask",
    description:
      "Send a message to the already-open commander page and wait until the reply is complete, then return the " +
      "assistant reply text plus parsed protocol block (align / cmd / done / invalid / prose). " +
      "Waits internally (no polling needed). On login/captcha/rate limit/UI change/timeout returns structured status. " +
      "中文：向已打开的指挥官页面发送消息并等待回复完成，返回回复文本与协议块解析结果（失败返回结构化 status）。",
    inputSchema: {
      type: "object",
      properties: {
        engine: engineProp,
        text: {
          type: "string",
          description: "Message text to send (supports multi-line and Chinese). 中文：要发送的消息文本（支持多行与中文）。",
        },
        timeoutMs: {
          type: "number",
          description: "Max wait in milliseconds (default 180000). 中文：等待回复的最长时间（毫秒，默认 180000）。",
        },
        requireMarker: {
          type: "boolean",
          description: "Require a protocol sentinel block to consider the reply complete (default true; set false for free-form asks). 中文：是否要求出现协议哨兵才算完成（默认 true）。",
        },
        stableMs: {
          type: "number",
          description: "Text must stay unchanged for this many ms before considered complete (default 2500). 中文：文本稳定多久才算完成（毫秒，默认 2500）。",
        },
      },
      required: ["engine", "text"],
    },
  },
  {
    name: "commander_new_chat",
    description:
      "Start a fresh conversation on the given engine (reload engine home page) and optionally send the first message " +
      "and wait for its reply. 中文：在指定引擎开新会话（重载到首页），可选直接发送首条消息并等待回复。",
    inputSchema: {
      type: "object",
      properties: {
        engine: engineProp,
        firstMessage: {
          type: "string",
          description: "Optional first message (e.g. protocol prompt + task card). 中文：可选首条消息（如固定协议提示词 + 任务卡）。",
        },
        timeoutMs: {
          type: "number",
          description: "Max wait for the first reply in milliseconds (default 180000). 中文：首条回复等待上限（毫秒）。",
        },
        contextIndex: {
          type: "number",
          description: "Optional browser farm context index to use (advanced). 中文：可选，指定浏览器农场 context 索引。",
        },
      },
      required: ["engine"],
    },
  },
  {
    name: "commander_screenshot",
    description:
      "Capture a JPEG screenshot of the current commander page (base64) for troubleshooting or human verification. " +
      "中文：截取当前指挥官页面（JPEG base64），用于排障或人工核验页面状态。",
    inputSchema: {
      type: "object",
      properties: {
        engine: engineProp,
      },
      required: ["engine"],
    },
  },
  {
    name: "commander_status",
    description:
      "Check the current commander page state for an engine without sending anything: " +
      "ok | not_open | login_required | captcha | rate_limited | ui_changed, with url/title/composer_ready/generating. " +
      "中文：检查指定引擎页面当前状态（不发消息）：是否已打开、已登录、是否生成中、是否有验证码/限流。",
    inputSchema: {
      type: "object",
      properties: {
        engine: engineProp,
      },
      required: ["engine"],
    },
  },
];

function jsonContent(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function createHandlers() {
  return {
    commander_open: async (args) => {
      const data = await apiBrowserPost("/browser/commander/open", {
        engine: args.engine,
        fresh: args.fresh,
        contextIndex: args.contextIndex,
      });
      return jsonContent(data);
    },
    commander_ask: async (args) => {
      const data = await apiBrowserPost("/browser/commander/ask", {
        engine: args.engine,
        text: args.text,
        timeoutMs: args.timeoutMs,
        requireMarker: args.requireMarker,
        stableMs: args.stableMs,
      });
      return jsonContent(data);
    },
    commander_new_chat: async (args) => {
      const data = await apiBrowserPost("/browser/commander/new_chat", {
        engine: args.engine,
        firstMessage: args.firstMessage,
        timeoutMs: args.timeoutMs,
        contextIndex: args.contextIndex,
      });
      return jsonContent(data);
    },
    commander_screenshot: async (args) => {
      const data = await apiBrowserPost("/browser/commander/screenshot", { engine: args.engine });
      return jsonContent(data);
    },
    commander_status: async (args) => {
      const data = await apiBrowserGet(`/browser/commander/status?engine=${encodeURIComponent(String(args.engine || ""))}`);
      return jsonContent(data);
    },
  };
}

/** 统一兜底：任何异常都返回合法 JSON，避免 AI 侧 JSON.parse 失败。 */
function wrapSafe(handler, name) {
  return async (args, request) => {
    try {
      return await handler(args, request);
    } catch (err) {
      const message = (err && err.message) ? err.message : String(err);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ success: false, status: "error", error: message, tool: name }, null, 2),
        }],
        isError: true,
      };
    }
  };
}

function wrapAll(handlers) {
  const out = {};
  for (const [name, h] of Object.entries(handlers)) out[name] = wrapSafe(h, name);
  return out;
}

module.exports = { toolDefinitions, createHandlers: () => wrapAll(createHandlers()) };
