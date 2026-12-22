/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Permission Tier — 权限三档中央决策模块（单一事实源）
//
// 背景（.workbuddy/permission-toggle-plan.md）：
// 权限判定原先散落 6+ 模块（plan-policy / mcp-security / tools.js /
// browser-helpers / access-auth / pty-policy），各自硬编码常量，
// 无法统一切档。本模块把「档位 → 各维度策略」收敛为一处解析，
// 各消费方只读本模块产物，不再各写各的。
//
// 三档（维护者命名）：
//   default —— 默认档：当前保守行为，零行为变化（向后兼容基线）
//   deny    —— 禁用区域档：默认放行 + 用户维护禁区（反向思维，允许跨盘长任务）
//   open    —— 开放所有能力档：用户自己的机器全权，仅保留不可卸硬核心
//
// 不可卸硬核心（§3，任何档位强制生效）：
//   ① 云元数据 / 链路本地端点（见 lib/url-guard.js isLinkLocalHost）
//   ② 鉴权中间件 access-auth 始终生效
//   ③ 审计日志始终记录
//   ④ 内容政策红线（模型层，非文件系统开关，此处仅声明）
//
// ── 与方案草案的两处刻意偏差（安全优先，已核验现网行为）──
//  1) `fullAuto` 不再被提升为 open 档。核验 public/index.html:829 的文案是
//     「允许外部副作用，执行前强制快照」，语义是 allow_external，而非跳过审批。
//     若按草案把它映射成 open，会让**存量已勾选用户**在无感知下失去审批保护。
//     故 fullAuto 保持原义（cfg.allowExternal），档位只由 mode 决定。
//  2) 请求级 `fullAccess`（plan-full-access 复选框）只置 approval.skipNormal，
//     不关闭 enforceSensitiveWrite —— 与 plan-turn.js:318 现行
//     `fullAccess && !info.mandatory` 行为逐字节一致。
// ============================================================
'use strict';

const path = require('path');
const { getAuthMode } = require('./config');
const { commandPathTokens } = require('./command-path-tokens');
// 2026-08-16 Phase 4 G4：路径/命令匹配工具统一抽取（服务端单一事实源）
const { normPath, isAnchoredPattern, globToRegExp, matchDenyPath, matchDenyCommand } = require('./utils/path-utils');
// 2026-08-15 权限平衡方案阶段二 A：允许根集合统一走 path-guard + workspace.getSharedRoots
const { withinRoots: pgWithinRoots } = require('./path-guard');
const { getSharedRoots } = require('./workspace');

/** 合法档位 ID */
const TIER_IDS = ['default', 'deny', 'open'];

/**
 * 历史 mode 取值（v0.8.5 及之前前端下拉：ask/auto/strict）。
 * 这些值在后端从未被消费（死代码），因此一律映射到 default 档，
 * 保证升级后存量用户零行为变化。新前端改用 TIER_IDS。
 */
const LEGACY_MODE_MAP = {
  ask: 'default',
  auto: 'default',
  strict: 'default',
};

/** 读取正整数 env，缺省/非法时回退 */
function envInt(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 读取逗号分隔 env 列表 */
function envList(name) {
  return String(process.env[name] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ── 档位预设 ──
// 说明：default 档的数值全部取自现网**实际**运行值（非文档标称值），
// 已逐处核验：
//   rateLimit  → routes/chat/tools.js:103 `new TokenBucketMap(300, 100, 30_000)`
//   httpLoopbackMultiplier → rate-limiter.js loopbackMultiplier=10
//   context    → routes/chat/utils.js trimHistory(MAX_HISTORY_TOKENS=100000, tail 20)
//                + capToolRounds(keepRecentRounds=6, maxTokens=60000, maxToolResultChars=6000)
// 任何一处改动都必须同步回这里，否则 default 档不再等价于历史行为。
function buildPresets() {
  return {
    default: {
      label: '默认',
      shield: { icon: '🟡', text: '保守', tone: 'warn' },
      scope: {
        // workspace：沿用 plan.scope_paths 白名单 + forbidden 黑名单
        mode: 'workspace',
        enforceScopePaths: true,
        useDenyList: false,
      },
      approval: {
        skipNormal: false,
        enforceSensitiveWrite: true,
        useDenyCommands: false,
      },
      network: {
        blockInternal: true,
        useDenyHosts: false,
      },
      rateLimit: {
        toolMaxTokens: envInt('HESI_PERM_TOOL_TOKENS_DEFAULT', 300),
        toolRefillRate: envInt('HESI_PERM_TOOL_REFILL_DEFAULT', 100),
        toolRefillIntervalMs: envInt('HESI_PERM_TOOL_INTERVAL_MS', 30000),
        httpLoopbackMultiplier: envInt('HESI_PERM_HTTP_LOOPBACK_X_DEFAULT', 10),
      },
      context: {
        maxHistoryTokens: envInt('HESI_PERM_HISTORY_TOKENS_DEFAULT', 100000),
        historyTailKeep: envInt('HESI_PERM_HISTORY_TAIL_DEFAULT', 20),
        keepRecentRounds: envInt('HESI_PERM_ROUNDS_DEFAULT', 6),
        capMaxTokens: envInt('HESI_PERM_CAP_TOKENS_DEFAULT', 60000),
        maxToolResultChars: envInt('HESI_PERM_TOOL_CHARS_DEFAULT', 6000),
        tierLevel: 0,
        windowRatio: 0,
      },
    },

    deny: {
      label: '禁用区域',
      shield: { icon: '🟢', text: '自定义禁区', tone: 'ok' },
      scope: {
        // denylist：默认放行，只拦用户划定的禁区（反向思维）
        mode: 'denylist',
        enforceScopePaths: false,
        useDenyList: true,
      },
      approval: {
        // 常规审批跳过，命中禁区命令才问
        skipNormal: true,
        enforceSensitiveWrite: true,
        useDenyCommands: true,
      },
      network: {
        blockInternal: true,
        useDenyHosts: true,
      },
      rateLimit: {
        toolMaxTokens: envInt('HESI_PERM_TOOL_TOKENS_DENY', 600),
        toolRefillRate: envInt('HESI_PERM_TOOL_REFILL_DENY', 200),
        toolRefillIntervalMs: envInt('HESI_PERM_TOOL_INTERVAL_MS', 30000),
        httpLoopbackMultiplier: envInt('HESI_PERM_HTTP_LOOPBACK_X_DENY', 20),
      },
      context: {
        maxHistoryTokens: envInt('HESI_PERM_HISTORY_TOKENS_DENY', 200000),
        historyTailKeep: envInt('HESI_PERM_HISTORY_TAIL_DENY', 40),
        keepRecentRounds: envInt('HESI_PERM_ROUNDS_DENY', 12),
        capMaxTokens: envInt('HESI_PERM_CAP_TOKENS_DENY', 120000),
        maxToolResultChars: envInt('HESI_PERM_TOOL_CHARS_DENY', 12000),
        tierLevel: 1,
        windowRatio: 0,
      },
    },

    open: {
      label: '开放所有能力',
      shield: { icon: '🔴', text: '全开', tone: 'danger' },
      scope: {
        mode: 'open',
        enforceScopePaths: false,
        useDenyList: false,
      },
      approval: {
        skipNormal: true,
        enforceSensitiveWrite: false,
        useDenyCommands: false,
      },
      network: {
        // 放行回环/内网（Hesi 本机自测常需访问 127.0.0.1:4264）；
        // 链路本地/云元数据仍被 url-guard 硬核心拦截，与本开关无关。
        blockInternal: false,
        useDenyHosts: false,
      },
      rateLimit: {
        toolMaxTokens: envInt('HESI_PERM_TOOL_TOKENS_OPEN', 3000),
        toolRefillRate: envInt('HESI_PERM_TOOL_REFILL_OPEN', 1000),
        toolRefillIntervalMs: envInt('HESI_PERM_TOOL_INTERVAL_MS', 30000),
        httpLoopbackMultiplier: envInt('HESI_PERM_HTTP_LOOPBACK_X_OPEN', 100),
      },
      context: {
        // maxHistoryTokens 由模型窗口派生（window × windowRatio），
        // 未知窗口时回落到此保守值。
        maxHistoryTokens: envInt('HESI_PERM_HISTORY_TOKENS_OPEN', 400000),
        historyTailKeep: envInt('HESI_PERM_HISTORY_TAIL_OPEN', 60),
        keepRecentRounds: envInt('HESI_PERM_ROUNDS_OPEN', 20),
        capMaxTokens: envInt('HESI_PERM_CAP_TOKENS_OPEN', 240000),
        maxToolResultChars: envInt('HESI_PERM_TOOL_CHARS_OPEN', 20000),
        tierLevel: 2,
        windowRatio: 0.9,
      },
    },
  };
}

/**
 * 不可卸硬核心 —— 任何档位强制生效，无 UI/配置可关闭。
 * 变更此对象等同于降低产品安全底线，必须经单测锁定（test/permission-tier.test.mjs）。
 */
const HARD_CORE = Object.freeze({
  /** 云元数据 / 链路本地端点永不放行（实现见 lib/url-guard.js isLinkLocalHost） */
  blockCloudMetadata: true,
  /** 鉴权中间件 lib/access-auth.js 始终挂载 */
  authAlwaysOn: true,
  /** 审计日志始终写入（open 档也留痕，便于事后追溯） */
  auditAlwaysOn: true,
  /** 内容政策红线由模型层强制，不属文件系统开关 */
  contentPolicyImmutable: true,
});

// ── 禁区匹配（2026-08-16 Phase 4 G4：实现统一移至 ./utils/path-utils.js，此处仅消费）──

// ── 档位解析 ──

/**
 * 归一化档位 ID（兼容历史 ask/auto/strict）。
 * @param {string} [mode]
 * @returns {'default'|'deny'|'open'}
 */
function normalizeTier(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (TIER_IDS.includes(m)) return /** @type {any} */ (m);
  if (LEGACY_MODE_MAP[m]) return /** @type {any} */ (LEGACY_MODE_MAP[m]);
  return 'default';
}

/** 合并用户禁区与服务端 env 禁区（env 为管理员追加，用户不可删） */
function resolveDenyList(userDeny) {
  const src = userDeny && typeof userDeny === 'object' ? userDeny : {};
  const pick = (v) => (Array.isArray(v) ? v.map((s) => String(s || '').trim()).filter(Boolean) : []);
  return {
    paths: [...pick(src.paths), ...envList('HESI_PERM_DENY_PATHS')],
    hosts: [...pick(src.hosts), ...envList('HESI_PERM_DENY_HOSTS')],
    commands: [...pick(src.commands), ...envList('HESI_PERM_DENY_COMMANDS')],
  };
}

/**
 * 解析个性化权限 → 统一档位配置对象。
 *
 * @param {object|null} [permissions] 前端 `qcli-permissions`：
 *        { mode?: string, autoReview?: boolean, fullAuto?: boolean, denyList?: object }
 * @param {object} [opts]
 * @param {boolean} [opts.fullAccess] 请求级「允许完全访问」复选框（仅置 skipNormal）
 * @param {string}  [opts.baseDir]    禁区路径匹配基准目录
 * @returns {object} cfg（冻结前的可读配置对象）
 */
function resolveTier(permissions, opts = {}) {
  const perms = permissions && typeof permissions === 'object' ? permissions : {};
  // 服务端强制档位（运维兜底，优先级最高）
  const forced = String(process.env.HESI_PERM_TIER || '').trim().toLowerCase();
  // 服务端档位封顶：客户端不得自提比 maxTier 更宽松的档（仅针对 open 档 RCE 升级路径）。
  // 默认值：企业多用户模式强制 default（堵死客户端自请求 open）；本地/个人模式保留 open 自由度。
  const maxRaw = String(process.env.HESI_PERM_TIER_MAX || '').trim().toLowerCase();
  const maxTier = TIER_IDS.includes(maxRaw)
    ? maxRaw
    : (getAuthMode() === 'enterprise' ? 'default' : 'open');

  let tier;
  let capped = false;
  if (TIER_IDS.includes(forced)) {
    tier = forced;
  } else {
    const clientMode = normalizeTier(perms.mode);
    if (clientMode === 'open' && maxTier !== 'open') {
      tier = maxTier; // 封顶：open 降级到服务端允许的最宽松档
      capped = true;
    } else {
      tier = clientMode;
    }
  }

  // §3.3 档位封顶补洞：企业多用户下，非 admin 即使自请 deny/open 档也强制回落
  // default，堵死「deny 档 cwd 不设防 → 可 cat /etc/passwd / cd C:\Windows」的越界面。
  // 服务端显式强制档位（HESI_PERM_TIER）仍优先（运维兜底，人人一致）。
  if (opts.role && opts.role !== 'admin' && !TIER_IDS.includes(forced)) {
    tier = 'default';
    capped = true;
  }

  const preset = buildPresets()[tier];
  const denyList = resolveDenyList(perms.denyList);
  const fullAccess = opts.fullAccess === true;

  const cfg = {
    tier,
    label: preset.label,
    shield: { ...preset.shield },
    forcedByEnv: TIER_IDS.includes(forced),
    /** 服务端档位封顶生效（客户端自请求 open 被降级） */
    tierCapped: capped,
    /** 服务端允许的最宽松档（诊断用） */
    enforcedMaxTier: maxTier,
    /** 原始 mode 值（诊断用；历史值 ask/auto/strict 会被折叠到 default） */
    rawMode: perms.mode || '',
    /** fullAuto = 允许外部副作用（plan.allow_external），**不**等于跳过审批 */
    allowExternal: perms.fullAuto === true,
    /** autoReview=false → 跳过 gatePlan 可验证性闸门 */
    skipVerifiabilityGate: perms.autoReview === false,
    fullAccess,
    denyList,
    baseDir: opts.baseDir || process.cwd(),
    scope: { ...preset.scope, denyPaths: preset.scope.useDenyList ? denyList.paths : [] },
    approval: {
      ...preset.approval,
      // 请求级 fullAccess 只放宽常规审批，敏感写入护栏不受影响（与现行行为一致）
      skipNormal: preset.approval.skipNormal || fullAccess,
      denyCommands: preset.approval.useDenyCommands ? denyList.commands : [],
    },
    network: { ...preset.network, denyHosts: preset.network.useDenyHosts ? denyList.hosts : [] },
    rateLimit: { ...preset.rateLimit },
    context: { ...preset.context },
    hardCore: HARD_CORE,
  };
  return cfg;
}

// ── 面向消费方的策略投影 ──

/**
 * 文件系统作用域策略。
 * @param {object} cfg resolveTier 产物
 * @returns {{mode:string, enforceScopePaths:boolean, denyPaths:string[], baseDir:string}}
 */
function scopePolicy(cfg) {
  const c = cfg || resolveTier(null);
  return {
    mode: c.scope.mode,
    enforceScopePaths: c.scope.enforceScopePaths,
    denyPaths: c.scope.denyPaths || [],
    baseDir: c.baseDir,
  };
}

/**
 * 从命令文本抽取疑似「绝对路径」token（供禁用区域档路径禁区匹配）。
 * 覆盖 Windows 盘符路径与常见类 Unix 绝对路径前缀；不含相对路径
 * （相对路径天然落在工作区内，不是越界风险）。仅用于 denylist 模式的辅助扫描。
 * @param {string} [text]
 * @returns {string[]}
 */
function _cmdPathTokens(text) {
  if (!text) return [];
  const tokens = String(text).split(/[\s"'|;`&<>]+/).filter(Boolean);
  const absRe = /^(?:[A-Za-z]:[\\/]|[\\/](?:usr|etc|var|home|tmp|Users|Desktop|Documents|opt|root|srv|mnt|data)[\\/])/;
  return tokens.filter((t) => absRe.test(t));
}

/**
 * 终端 / 工具执行作用域判定（纯函数，供 exec_terminal 与 /tools/exec 消费）。
 * 仅处理「文件系统作用域（cwd / 路径）」；命令黑名单（evaluateAiExec）与禁区命令
 * 由调用方另行判定，保持关注点分离。
 *
 * 档位行为：
 *  - default(workspace) ：限制在 workspace 内（与 routes/tools.js safeResolve 逐字节一致）
 *  - deny(denylist)     ：默认放行，仅拦用户禁区路径（cwd + 命令中绝对路径 token）
 *  - open               ：不限
 *
 * @param {object} cfg resolveTier 产物
 * @param {object} opts { command, cwd, workspace }
 * @returns {{allowed:boolean, reason?:string, resolvedCwd:string}}
 */
function execScopeDecision(cfg, opts) {
  const c = cfg || resolveTier(null);
  const workspace = path.resolve((opts && opts.workspace) || process.cwd());
  const rawCwd = (opts && opts.cwd) || '';
  const resolvedCwd = rawCwd ? path.resolve(workspace, rawCwd) : workspace;
  const mode = (c.scope && c.scope.mode) || 'workspace';

  if (mode === 'open') return { allowed: true, resolvedCwd };

  if (mode === 'denylist') {
    const denyPaths = (c.scope && c.scope.denyPaths) || [];
    if (denyPaths.length) {
      // cwd 本身
      const hitCwd = matchDenyPath(resolvedCwd, denyPaths, workspace);
      if (hitCwd) {
        return { allowed: false, reason: `命中用户禁区（禁用区域档）: ${hitCwd}`, resolvedCwd };
      }
      // 命令中的绝对路径 token（如 echo x > C:/Users/Bob/Desktop/secret）
      for (const tok of _cmdPathTokens(opts && opts.command)) {
        const isAbs = path.isAbsolute(tok) || tok.startsWith('/') || tok.startsWith('\\');
        const resolved = isAbs ? path.resolve(tok) : path.resolve(workspace, tok);
        const hit = matchDenyPath(resolved, denyPaths, workspace);
        if (hit) {
          return { allowed: false, reason: `命中用户禁区（禁用区域档）: ${hit}`, resolvedCwd };
        }
      }
    }
    return { allowed: true, resolvedCwd };
  }

  // workspace（默认档）：限制在允许根集合内（全局工作区 + 团队共享区，与 safeResolve 一致）
  const roots = [workspace, ...getSharedRoots()];
  const inside = (t) => pgWithinRoots(roots, t);
  if (!inside(resolvedCwd)) {
    const shared = getSharedRoots();
    return {
      allowed: false,
      reason: `路径越界：执行目录 ${resolvedCwd} 超出允许范围（工作区 ${workspace}${shared.length ? ` / 共享区 ${shared.join('、')}` : ''}。请切换到禁用区域档 / 开放档放开）`,
      resolvedCwd,
    };
  }
  // P1-A（2026-08-12 安全加固）：命令文本里的绝对路径 token 也必须落在允许根集合内，
  // 否则 `cat /etc/passwd`、`echo x > /var/www/secret` 这类命令可绕过 cwd 钳制越界读写文件。
  // commandPathTokens 已排除系统路径（/tmp、/usr/bin 等）与相对路径，仅返回需校验的文件系统绝对路径。
  // includeRedirectTargets: true —— 执行面必须连重定向目标（> /abs/path、2>/abs/path）一起校验；
  // Plan 兼容档默认排除重定向目标（plan-agent-selection.test.mjs 已锁定），此处执行面不沿用。
  const cmd = opts && opts.command;
  if (cmd) {
    for (const tok of commandPathTokens(cmd, { includeRedirectTargets: true })) {
      // 跨平台：Unix 风格绝对路径（以 "/" 或 "\" 开头但无盘符）在 Windows 上 path.isAbsolute 为假，
      // 若直接 path.resolve(workspace, tok) 会被误并入工作区；显式视为绝对路径（必在允许根外）。
      const isAbs = path.isAbsolute(tok) || tok.startsWith('/') || tok.startsWith('\\');
      const resolved = isAbs ? path.resolve(tok) : path.resolve(workspace, tok);
      if (!inside(resolved)) {
        return {
          allowed: false,
          reason: `命令包含允许范围外绝对路径：${tok}（执行面受工作区/共享区限制，请改用范围内的相对路径）`,
          resolvedCwd,
        };
      }
    }
  }
  return { allowed: true, resolvedCwd };
}

/**
 * 审批策略。
 * @param {object} cfg
 * @returns {{skipNormal:boolean, enforceSensitiveWrite:boolean, denyCommands:string[]}}
 */
function approvalPolicy(cfg) {
  const c = cfg || resolveTier(null);
  return {
    skipNormal: c.approval.skipNormal,
    enforceSensitiveWrite: c.approval.enforceSensitiveWrite,
    denyCommands: c.approval.denyCommands || [],
  };
}

/**
 * 网络出站策略（喂给 lib/url-guard.validateUrl）。
 * @param {object} cfg
 * @returns {{blockInternal:boolean, denyHosts:string[]}}
 */
function ssrfPolicy(cfg) {
  const c = cfg || resolveTier(null);
  return {
    blockInternal: c.network.blockInternal,
    denyHosts: c.network.denyHosts || [],
  };
}

/**
 * 工具调用频率策略。
 * @param {object} cfg
 * @returns {{toolMaxTokens:number, toolRefillRate:number, toolRefillIntervalMs:number, httpLoopbackMultiplier:number}}
 */
function rateLimitPolicy(cfg) {
  const c = cfg || resolveTier(null);
  return { ...c.rateLimit };
}

/**
 * 上下文限额策略。
 * @param {object} cfg
 * @param {object} [runtime]
 * @param {number} [runtime.effectiveContext] 模型有效窗口（open 档按 windowRatio 派生上限）
 * @returns {{maxHistoryTokens:number, historyTailKeep:number, keepRecentRounds:number, capMaxTokens:number, maxToolResultChars:number, tierLevel:number}}
 */
function contextPolicy(cfg, runtime = {}) {
  const c = cfg || resolveTier(null);
  const out = { ...c.context };
  const win = Number(runtime.effectiveContext);
  if (Number.isFinite(win) && win > 0) {
    // 模型有效窗口内可安全留给「历史 + 工具轮总量」的封顶：
    //   窗口 − 单次输出上限(maxOutputTokens) − 系统/记忆/技能/工具/附件安全余量。
    // 任何档位都不得超出此封顶，否则上游报 context length exceeded。
    const maxOutput = Math.min(32768, Math.floor(win * 0.8)); // 与 ContextWindowManager.maxOutputTokens 一致
    const SAFETY = Math.max(2000, Math.floor(win * 0.05));
    const ceiling = Math.max(0, win - maxOutput - SAFETY);
    if (out.windowRatio > 0) {
      // 开放档：按模型窗口派生更大上限（window × ratio），但绝不超出窗口封顶
      const derived = Math.floor(win * out.windowRatio);
      out.maxHistoryTokens = Math.min(derived, ceiling);
      out.capMaxTokens = Math.min(derived, ceiling);
    } else {
      // default/deny 档：固定上限也可能超过小模型窗口，统一封顶防溢出
      out.maxHistoryTokens = Math.min(out.maxHistoryTokens, ceiling);
      out.capMaxTokens = Math.min(out.capMaxTokens, ceiling);
    }
  }
  delete out.windowRatio;
  return out;
}

/**
 * 前端「盾牌」状态条数据。
 * @param {object} cfg
 * @returns {{tier:string, label:string, icon:string, text:string, tone:string, denyCount:number, forcedByEnv:boolean, hardCore:string[]}}
 */
function describeTier(cfg) {
  const c = cfg || resolveTier(null);
  const denyCount = (c.denyList.paths.length + c.denyList.hosts.length + c.denyList.commands.length);
  return {
    tier: c.tier,
    label: c.label,
    icon: c.shield.icon,
    text: c.shield.text,
    tone: c.shield.tone,
    denyCount,
    forcedByEnv: c.forcedByEnv,
    hardCore: ['云元数据端点', '鉴权中间件', '审计日志', '内容红线'],
  };
}

module.exports = {
  TIER_IDS,
  LEGACY_MODE_MAP,
  HARD_CORE,
  normalizeTier,
  resolveTier,
  resolveDenyList,
  scopePolicy,
  execScopeDecision,
  approvalPolicy,
  ssrfPolicy,
  rateLimitPolicy,
  contextPolicy,
  describeTier,
  matchDenyPath,
  matchDenyCommand,
  globToRegExp,
  isAnchoredPattern,
  normPath,
  // 测试可见：预设构造（env 变化后需重新构造，故导出函数而非常量）
  buildPresets,
};
