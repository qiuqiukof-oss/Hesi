/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Internal API Helpers — shared GET/POST for builtin tools
//
// Wraps the internal API calls with consistent error handling:
// - Extracts error messages from JSON error bodies
// - Falls back to HTTP status for non-JSON responses
// - Throws on failure (caught by caller's try/catch)
// ============================================================

const { internalHeaders } = require('../../lib/internal-token');
const { internalFetch } = require('../../lib/internal-request');

/** Ensure path starts with '/' */
const normalizePath = (p) => p.startsWith('/') ? p : `/${  p}`;

// 内置工具触达的端点全部挂在 /api 前缀下（routes/index.js 的 app.use('/api', ...)），
// 而调用方习惯写 '/clis' '/tools/exec' 等不带前缀的路径（MCP 侧 config.apiBase 自带 /api，
// 这里与之对齐）。幂等：已带 '/api' 前缀的路径（如 '/api/chat'）不再重复加。
const apiPath = (p) => {
  const norm = normalizePath(p);
  return norm === '/api' || norm.startsWith('/api/') ? norm : `/api${norm}`;
};

/**
 * Build a full URL with query parameters.
 * Both keys and values are URL-encoded.
 * Path is normalized to ensure it starts with '/'.
 */
function _query(params = {}) {
  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return query ? `?${query}` : '';
}

/**
 * Handle a non-OK response: try to extract error from JSON body,
 * fall back to HTTP status text.
 * @param {Response} resp
 * @returns {Promise<never>} Always throws
 */
async function throwOnError(resp) {
  let msg = `HTTP ${resp.status}`;
  try {
    const err = await resp.json();
    if (err && err.error) msg = err.error;
  } catch { /* non-JSON body — use default */ }
  throw new Error(msg);
}

/**
 * Fetch a GET endpoint and return parsed JSON.
 * @param {string} path - API path (e.g. "/clis")
 * @param {object} [params] - Query parameters
 * @returns {Promise<object>} Parsed response
 */
async function fetchGet(path, params) {
  // 带上进程内部调用凭据：端点据此区分「本进程回调」与「其它来源请求」
  const resp = await internalFetch(`${apiPath(path)}${_query(params)}`, { headers: internalHeaders() });
  if (!resp.ok) await throwOnError(resp);
  return resp.json();
}

/**
 * POST JSON body to an endpoint and return parsed JSON.
 * @param {string} path - API path (e.g. "/tools/write-file")
 * @param {object} body - JSON body
 * @returns {Promise<object>} Parsed response
 */
async function fetchPost(path, body) {
  const normalizedPath = apiPath(path);
  const resp = await internalFetch(normalizedPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body,
  });
  if (!resp.ok) await throwOnError(resp);
  return resp.json();
}

module.exports = { fetchGet, fetchPost };
