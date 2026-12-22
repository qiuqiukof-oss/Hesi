/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// MCP Tool Capabilities — 能力标签与策略闸门判定（G8）
//
// 背景（修复的洞）：
//   mcp/security/index.js 原先用「硬编码工具名」判断是否要过命令策略：
//     if (toolName === "execute_cli" || toolName === "session_write") { ... }
//   任何**新增**的执行类工具（session_create 起 shell、workbuddy_execute 跑
//   业务 CLI、以及未来任何 *_exec / *_run 工具）都会**静默绕过**策略层。
//   典型的「加一个工具就漏一个口子」反模式。
//
// 本模块把判定改为「能力标签 + 通用推断」：
//   1) 显式登记表 TOOL_CAPS —— 已知工具的能力与承载命令的参数键；
//   2) 通用兜底 inferGate() —— 未登记的工具，按「参数键名（强信号）
//      + 工具名模式」推断是否属执行面，fail-closed 地套上策略闸门。
//
// 分级闸门（不同能力用不同强度，避免一刀切误杀）：
//   SHELL —— 原生 shell / CLI 命令串   → 完整 checkCommand（allowlist/blocklist 全套）
//   APP   —— 固定二进制的子命令        → checkCommand(profile:'destructiveOnly')
//                                        （只拦破坏性 blocklist，不套 allowlist，
//                                          否则 "jobs search" 这类业务子命令会被误杀）
//   CODE  —— 页面内 JS 求值            → 不套 shell 策略（语法域不同，套了全是误报），
//                                        仅打能力标签供审计
//   NET / FS / READ —— 仅标注，供审计与后续档位联动
//
// 硬核心（HARD_CORE，见 lib/permission-tier.js）：审计日志与鉴权在任何档位都不可卸，
// 本模块只决定「要不要过命令策略」，不决定「要不要记审计」。
// ============================================================

/** 能力标签常量。 */
const CAPS = Object.freeze({
  SHELL: 'shell',
  APP: 'app',
  CODE: 'code',
  NET: 'net',
  FS: 'fs',
  READ: 'read',
});

/**
 * 显式能力登记表。
 * - caps       ：该工具具备的能力标签（审计与 UI 展示用）
 * - shellArgs  ：承载「原生 shell 命令」的参数键（按序取第一个非空）
 * - appArgs    ：承载「固定二进制子命令」的参数键
 * @type {Record<string, {caps:string[], shellArgs?:string[], appArgs?:string[]}>}
 */
const TOOL_CAPS = Object.freeze({
  // ── 执行面 ──
  execute_cli: { caps: [CAPS.SHELL], shellArgs: ['command'] },
  // session_create 起一个持久 shell：cliId 就是要拉起的二进制（bash/node/…），
  // 原实现完全未过策略 → allowlist 模式下等于后门。
  session_create: { caps: [CAPS.SHELL], shellArgs: ['command', 'cliId'] },
  session_write: { caps: [CAPS.SHELL], shellArgs: ['input'] },
  session_signal: { caps: [CAPS.SHELL] },
  session_kill: { caps: [CAPS.SHELL] },
  session_resize: { caps: [CAPS.READ] },
  session_read: { caps: [CAPS.READ] },
  session_list: { caps: [CAPS.READ] },
  // 固定二进制 + 业务子命令，不是原生 shell → 只过破坏性 blocklist
  workbuddy_execute: { caps: [CAPS.APP], appArgs: ['command'] },

  // ── 浏览器面 ──
  browser_evaluate: { caps: [CAPS.CODE, CAPS.NET] },
  browser_navigate: { caps: [CAPS.NET] },
  browser_connect: { caps: [CAPS.NET] },
  browser_click: { caps: [CAPS.NET] },
  browser_type: { caps: [CAPS.NET] },
  browser_fill_forms: { caps: [CAPS.NET] },
  browser_screenshot: { caps: [CAPS.NET, CAPS.FS] },
  browser_network: { caps: [CAPS.NET, CAPS.READ] },
  browser_console: { caps: [CAPS.READ] },
  browser_info: { caps: [CAPS.READ] },
  browser_ping: { caps: [CAPS.READ] },
  browser_list_tabs: { caps: [CAPS.READ] },
  browser_switch_tab: { caps: [CAPS.NET] },
  browser_dom_snapshot: { caps: [CAPS.READ] },
  browser_dom_diff: { caps: [CAPS.READ] },
  browser_accessibility: { caps: [CAPS.READ] },
  browser_detect_forms: { caps: [CAPS.READ] },
  browser_farm_create: { caps: [CAPS.NET] },
  browser_farm_switch: { caps: [CAPS.NET] },
  browser_farm_close: { caps: [CAPS.NET] },
  browser_farm_list: { caps: [CAPS.READ] },

  // ── 注册表 / 预设 ──
  cli_discover: { caps: [CAPS.READ] },
  switch_preset: { caps: [CAPS.FS] },
});

// 强信号参数键：出现即视为承载命令串（无论工具名叫什么）
const STRONG_CMD_KEYS = Object.freeze(['command', 'cmd', 'shell', 'script', 'commandline', 'command_line']);
// 弱信号参数键：需配合「执行类工具名」才判定
const WEAK_CMD_KEYS = Object.freeze(['input', 'args', 'argv']);
// 执行类工具名模式
const EXEC_NAME_RE = /(^|_)(exec|execute|run|spawn|shell|terminal|cli|session)(_|$)/i;

/**
 * 从 args 中按键列表取第一个非空字符串。
 * @param {object} args
 * @param {readonly string[]} keys
 * @returns {string}
 */
function pickArg(args, keys) {
  if (!args || typeof args !== 'object') return '';
  for (const k of keys) {
    const v = args[k];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v.join(' ');
  }
  return '';
}

/**
 * 未登记工具的通用推断（fail-closed）。
 * 只要参数里带强信号命令键，或（弱信号键 + 执行类工具名），就套完整 shell 闸门。
 * @param {string} toolName
 * @param {object} args
 * @returns {{profile:'shell'|null, text:string, key:string}}
 */
function inferGate(toolName, args) {
  if (!args || typeof args !== 'object') return { profile: null, text: '', key: '' };
  const lowerKeys = Object.keys(args).map((k) => [k, k.toLowerCase()]);

  for (const [orig, low] of lowerKeys) {
    if (STRONG_CMD_KEYS.includes(low)) {
      const text = pickArg(args, [orig]);
      if (text) return { profile: 'shell', text, key: orig };
    }
  }
  if (EXEC_NAME_RE.test(toolName || '')) {
    for (const [orig, low] of lowerKeys) {
      if (WEAK_CMD_KEYS.includes(low)) {
        const text = pickArg(args, [orig]);
        if (text) return { profile: 'shell', text, key: orig };
      }
    }
  }
  return { profile: null, text: '', key: '' };
}

/**
 * 解析一次工具调用的能力与应施加的策略闸门。
 *
 * @param {string} toolName
 * @param {object} [args]
 * @returns {{caps:string[], gate:{profile:'shell'|'app', text:string, key:string}|null, inferred:boolean}}
 *   gate=null 表示无需过命令策略（只读 / 纯网络 / 页面 JS）。
 */
function resolveToolCaps(toolName, args) {
  const entry = TOOL_CAPS[toolName];

  if (entry) {
    const shellText = pickArg(args, entry.shellArgs || []);
    if (shellText) {
      const key = (entry.shellArgs || []).find((k) => args && typeof args[k] === 'string' && args[k].trim()) || '';
      return { caps: entry.caps.slice(), gate: { profile: 'shell', text: shellText, key }, inferred: false };
    }
    const appText = pickArg(args, entry.appArgs || []);
    if (appText) {
      const key = (entry.appArgs || []).find((k) => args && typeof args[k] === 'string' && args[k].trim()) || '';
      return { caps: entry.caps.slice(), gate: { profile: 'app', text: appText, key }, inferred: false };
    }
    return { caps: entry.caps.slice(), gate: null, inferred: false };
  }

  // 未登记 → 通用推断，宁可多拦一次也不留静默后门
  const g = inferGate(toolName, args);
  if (g.profile) {
    return { caps: [CAPS.SHELL], gate: { profile: 'shell', text: g.text, key: g.key }, inferred: true };
  }
  return { caps: [], gate: null, inferred: true };
}

module.exports = { CAPS, TOOL_CAPS, resolveToolCaps, inferGate, pickArg };
