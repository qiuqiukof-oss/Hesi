/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Browser route group: /browser/evaluate (in-page JS execution).
//
// P2-11: this endpoint is an AUDIT boundary, NOT a security sandbox. The
// keyword blacklist only discourages obvious misuse and is trivially
// bypassable (window["fetch"], Function(), string splitting, etc.). It is
// kept for logging/audit only. We now make that explicit in the response and
// comments so callers do not mistake it for an isolation mechanism.
// ============================================================
const express = require('express');
const { browserManager } = require('./manager');
const { uidOf } = require('./identity');
const { sanitizeString, checkCLIQPage } = require('./helpers');
const { getAuthMode } = require('../../lib/config');

// Phase7 (P1-6)：browser/evaluate 是「页面内任意 JS 执行」端点（审计边界，非沙箱），
// 企业多用户模式下默认禁用——收敛被接管账号 / 低权角色的 RCE 面。
// 个人模式默认开（个人机器自用便利）；HESI_BROWSER_EVALUATE=1 可强制开启。
// 判断直接读 process.env（与 lib/config 的 AUTH_MODE 语义一致），便于运行时注入测试。
//
// 纵深加固（P2-2）：即便个人模式，若服务绑定到非回环地址（HOST=0.0.0.0 / 局域网 IP，
// 暴露到局域网或公网），evaluate 也默认禁用，仅 HESI_BROWSER_EVALUATE=1 显式放行——
// 避免同网段登录用户在受控浏览器里执行任意 JS 的 RCE 面。
function isBoundToLoopback() {
  const host = String(process.env.HOST || '').trim().toLowerCase();
  if (!host) return true; // 未显式绑定 → 默认回环
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0' || host.startsWith('127.');
}

function evaluateEnabled() {
  if (process.env.HESI_BROWSER_EVALUATE === '1') return true;
  const mode = getAuthMode();
  if (mode === 'enterprise') return false;
  if (!isBoundToLoopback()) return false;
  return true;
}

function createEvaluateRouter() {
  const router = express.Router();

  // ──────────────────────────────────────────────
  // POST /api/browser/evaluate — 在页面中执行 JS
  // Body: { expression: string }
  //
  // ⚠️ 审计边界（非安全沙箱）：
  //   - 最大表达式长度 2000 字符
  //   - 关键字黑名单仅用于"劝退"明显滥用，可被轻易绕过（如 window["fetch"]、Function()）
  //   - 仅做调用记录（审计），不构成安全隔离；切勿将该路由暴露给不可信客户端
  // ──────────────────────────────────────────────
  router.post('/browser/evaluate', async (req, res) => {
    try {
      // Phase7：企业模式默认禁用（审计边界端点收敛 RCE 面）；个人模式默认开。
      // 403 文案面向最终用户（经 AI 工具链转述），必须自带原因 + 开启方式。
      if (!evaluateEnabled()) {
        return res.status(403).json({
          success: false,
          code: 'evaluate-disabled-in-enterprise',
          error: '浏览器 JS 执行（browser/evaluate）在企业多用户模式下已默认禁用（安全策略）。',
          hint: '如需启用：请在服务端 .env 中设置 HESI_BROWSER_EVALUATE=1 后重启服务。',
        });
      }

      const { expression } = req.body;
      if (!expression || typeof expression !== 'string') {
        return res.status(400).json({ success: false, error: 'expression 参数必填' });
      }

      // ── 长度限制 ──
      if (expression.length > 2000) {
        return res.status(400).json({
          success: false,
          error: '表达式过长（最大 2000 字符）',
        });
      }

      // ── 禁止危险的关键字/模式（审计用途，非安全边界） ──
      const BLOCKED_PATTERNS = [
        /\bimport\s*[(\/]/i,
        /\brequire\s*[(\/]/i,
        /\bfetch\s*[(\/]/i,
        /\bXMLHttpRequest\b/i,
        /\bWebSocket\b/i,
        /\bnew\s+Function\b/i,
        /\bconstructor\b/,
        /__proto__/i,
        /\bimportScripts\b/i,
        /\bsharedWorker\b/i,
        /\bserviceWorker\b/i,
        /\bindexedDB\b/i,
        /\bopenDatabase\b/i,
      ];
      for (const pattern of BLOCKED_PATTERNS) {
        if (pattern.test(expression)) {
          console.warn(`[Browser] Blocked evaluate expression containing dangerous pattern: ${pattern}`);
          return res.status(400).json({
            success: false,
            error: '表达式中包含不允许的操作',
          });
        }
      }

      // ── 审计日志 ──
      console.log(`[Browser] evaluate: ${sanitizeString(expression.slice(0, 100))}${expression.length > 100 ? '...' : ''}`);

      const page = await browserManager.getActivePage(uidOf(req));

      // 🚨 Hesi 页面保护：禁止在 Hesi 管理页面上执行 JS
      const cliqCheck = await checkCLIQPage(page);
      if (cliqCheck.isCLIQ) {
        return res.status(400).json({
          success: false,
          error: 'Hesi 管理页面禁止操作',
          hint: '执行 JavaScript 可能会意外修改 Hesi 管理页面，导致 CDP 断开。请先用 browser_farm_create 创建新会话后再执行 browser_evaluate。',
          farmAction: 'browser_farm_create',
        });
      }

      const result = await page.evaluate((exp) => {
        try {
          // 沙箱化执行 — 在 eval 之前注入安全拦截
          const safeEval = function(expr) {
            // 再次检查（浏览器端二次防护）
            const blocked = [
              /\bimport\s*[(\/]/i, /\brequire\s*[(\/]/i,
              /\bfetch\s*[(\/]/i, /\bXMLHttpRequest\b/i,
              /\bWebSocket\b/i, /\bnew\s+Function\b/i,
              /\bconstructor\b/, /__proto__/i,
              /\bimportScripts\b/i,
            ];
            for (const p of blocked) {
              if (p.test(expr)) {
                throw new Error('Blocked: expression contains dangerous operation');
              }
            }
            return eval(expr);
          };
          return { success: true, value: safeEval(exp) };
        } catch (e) {
          return { success: false, error: e.message };
        }
      }, expression);
      res.json({
        success: true,
        expression: expression.slice(0, 50) + (expression.length > 50 ? '...' : ''),
        // 明确告知调用方：这不是安全沙箱，仅为审计/便利端点
        sandbox: false,
        securityNote: 'browser/evaluate is an AUDIT boundary, not a security sandbox. ' +
          'The expression runs in the page context and the keyword filter is bypassable ' +
          '(e.g. window["fetch"], Function()). Do not expose this route to untrusted clients.',
        result: typeof result === 'object' ? result : { success: true, value: result },
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

module.exports = createEvaluateRouter;
module.exports.evaluateEnabled = evaluateEnabled;
