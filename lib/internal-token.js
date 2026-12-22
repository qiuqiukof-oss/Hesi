/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Internal Token — 进程内「自调用」凭据
//
// 背景：部分内部工具（如 exec_terminal）会先在服务端用 lib/permission-tier
// 完成档位校验，再通过 HTTP 回调自己的 /api/tools/exec 落地执行，并透传
// 已判定的档位以避免重复拦截。若该档位仅凭请求体自称，任何本机进程都能
// 直接 POST { tier: 'open' } 跳过命令黑名单与工作区限制 —— 这是信任边界错误。
//
// 解决方式：进程启动时生成一次性随机 token，仅存在内存、不落盘、不进日志。
// 内部 HTTP 自调用（routes/ai-tools/internal-api.js）自动携带该头；
// 端点侧用 isInternalRequest() 判定，非内部调用一律按最低权限处理。
//
// 注意：这**不是**对外鉴权（对外鉴权仍由 lib/access-auth.js 负责），
// 只用于区分「本进程发起的回调」与「其它来源的请求」。
// ============================================================
'use strict';

const crypto = require('crypto');

/** 请求头名（小写，Node 的 req.headers 恒为小写键） */
const INTERNAL_HEADER = 'x-hesi-internal';

/** 进程级随机 token：每次启动都不同，重启即失效 */
const TOKEN = crypto.randomBytes(32).toString('hex');
const TOKEN_BUF = Buffer.from(TOKEN, 'utf8');

/**
 * 取内部调用 token（仅供本进程内的 HTTP 自调用使用）。
 * @returns {string}
 */
function getInternalToken() {
  return TOKEN;
}

/**
 * 判断请求是否来自本进程的内部自调用。
 * 使用定长比较避免时序侧信道。
 * @param {{headers?: Record<string, any>}} req
 * @returns {boolean}
 */
function isInternalRequest(req) {
  const got = req && req.headers ? req.headers[INTERNAL_HEADER] : undefined;
  if (typeof got !== 'string' || got.length !== TOKEN.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(got, 'utf8'), TOKEN_BUF);
  } catch {
    return false;
  }
}

/**
 * 内部自调用请求头（供 fetch 直接展开）。
 * @returns {Record<string,string>}
 */
function internalHeaders() {
  return { [INTERNAL_HEADER]: TOKEN };
}

module.exports = { INTERNAL_HEADER, getInternalToken, isInternalRequest, internalHeaders };
