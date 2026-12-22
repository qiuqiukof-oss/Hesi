/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Permissions API —— 权限三档的「可见性」接口（Phase 5）
//
// 设计原则（维护者：显性设计优先）：档位不是隐式黑盒，用户必须能看见
//   ① 当前生效的是哪一档、图标/文案是什么；
//   ② 这一档具体放开/收紧了什么（作用域 / 审批 / 网络 / 频率 / 上下文）；
//   ③ 服务端 env 是否强制覆盖了我的选择（forcedByEnv）；
//   ④ env 追加了哪些我删不掉的禁区规则（管理员兜底，前端只读展示）。
//
// 本路由**不做持久化**：档位设置仍存浏览器 localStorage（qcli-permissions），
// 随每次 /api/chat 请求体上送 —— 与既有 personalization 一致，避免引入
// 第二套事实源。这里只提供「解析 + 描述」，服务端仍以请求体为准。
//
// 端点：
//   GET  /api/permissions/tiers    三档静态描述（面板渲染用）
//   POST /api/permissions/preview  传入一份 permissions → 返回生效后的完整画像
// ============================================================
const express = require('express');
const {
  TIER_IDS,
  resolveTier,
  resolveDenyList,
  describeTier,
  scopePolicy,
  approvalPolicy,
  ssrfPolicy,
  rateLimitPolicy,
  contextPolicy,
  HARD_CORE,
} = require('../lib/policy-service');
const { getWorkspace } = require('../lib/workspace');

// 单次提交的禁区规则上限（防超大 payload 拖垮匹配）
const MAX_RULES = 500;
const MAX_RULE_LEN = 500;

/**
 * 清洗前端提交的 permissions（白名单字段 + 长度上限）。
 * @param {any} raw
 * @returns {{mode:string, autoReview:boolean, fullAuto:boolean, denyList:{paths:string[],hosts:string[],commands:string[]}}}
 */
function sanitizePermissions(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const list = (v) => (Array.isArray(v) ? v : [])
    .map((s) => String(s == null ? '' : s).trim())
    .filter((s) => s && s.length <= MAX_RULE_LEN)
    .slice(0, MAX_RULES);
  const dl = p.denyList && typeof p.denyList === 'object' ? p.denyList : {};
  return {
    mode: typeof p.mode === 'string' ? p.mode : '',
    autoReview: p.autoReview !== false,
    fullAuto: p.fullAuto === true,
    denyList: { paths: list(dl.paths), hosts: list(dl.hosts), commands: list(dl.commands) },
  };
}

/**
 * 把 cfg 投影成前端可直接渲染的「这一档到底做了什么」。
 * @param {object} cfg
 * @returns {object}
 */
function projectPolicies(cfg) {
  const scope = scopePolicy(cfg);
  const approval = approvalPolicy(cfg);
  const net = ssrfPolicy(cfg);
  const rate = rateLimitPolicy(cfg);
  const ctx = contextPolicy(cfg);
  return {
    scope: {
      mode: scope.mode,
      // workspace=仅工作区内；denylist=默认放行仅拦禁区；open=不限
      denyPathCount: (scope.denyPaths || []).length,
    },
    approval: {
      policy: approval.policy,
      skipNormal: approval.skipNormal === true,
      enforceSensitiveWrite: approval.enforceSensitiveWrite !== false,
      denyCommandCount: (approval.denyCommands || []).length,
    },
    network: {
      blockInternal: net.blockInternal !== false,
      denyHostCount: (net.denyHosts || []).length,
    },
    rateLimit: rate,
    context: ctx,
  };
}

/**
 * Create the permissions router.
 * @returns {express.Router}
 */
function createRouter() {
  const router = express.Router();

  // ── 三档静态描述（面板渲染 + 对比表）──
  router.get('/permissions/tiers', (req, res) => {
    const tiers = TIER_IDS.map((id) => {
      const cfg = resolveTier({ mode: id }, { baseDir: getWorkspace() });
      return {
        id,
        ...describeTier(cfg),
        policies: projectPolicies(cfg),
      };
    });
    res.json({
      tiers,
      // 硬核心：任何档位都关不掉，前端明示给用户看，避免"开放档=完全裸奔"的误解
      hardCore: HARD_CORE ? Object.keys(HARD_CORE) : [],
      hardCoreLabels: ['云元数据端点', '鉴权中间件', '审计日志', '内容红线'],
      // 服务端是否用 env 强制锁档（锁了前端选择无效，UI 需置灰并提示）
      forcedTier: TIER_IDS.includes(String(process.env.HESI_PERM_TIER || '').toLowerCase())
        ? String(process.env.HESI_PERM_TIER).toLowerCase()
        : null,
    });
  });

  // ── 预览：传一份 permissions，返回真实生效画像 ──
  router.post('/permissions/preview', (req, res) => {
    const perms = sanitizePermissions(req.body && req.body.permissions);
    const fullAccess = req.body && req.body.fullAccess === true;
    const cfg = resolveTier(perms, { fullAccess, baseDir: getWorkspace() });

    // env 追加的禁区（管理员兜底，用户删不掉）：合并结果 − 用户提交部分
    const merged = resolveDenyList(perms.denyList);
    const envOnly = {
      paths: merged.paths.filter((r) => !perms.denyList.paths.includes(r)),
      hosts: merged.hosts.filter((r) => !perms.denyList.hosts.includes(r)),
      commands: merged.commands.filter((r) => !perms.denyList.commands.includes(r)),
    };

    res.json({
      shield: describeTier(cfg),
      tier: cfg.tier,
      rawMode: cfg.rawMode,
      forcedByEnv: cfg.forcedByEnv,
      // 服务端档位封顶：客户端自请求 open 被静默降级时，前端必须如实告知用户，
      // 杜绝「UI 显示开放档、后端实则按更保守档执行」的误导（见审查 P0-1 修复 #2）。
      // enforcedMaxTier 为服务端允许的最宽松档（诊断用），tierCapped 标记是否发生了降级。
      tierCapped: cfg.tierCapped === true,
      enforcedMaxTier: cfg.enforcedMaxTier,
      allowExternal: cfg.allowExternal,
      skipVerifiabilityGate: cfg.skipVerifiabilityGate,
      fullAccess: cfg.fullAccess,
      baseDir: cfg.baseDir,
      denyList: merged,
      envAppended: envOnly,
      policies: projectPolicies(cfg),
    });
  });

  return router;
}

module.exports = { createRouter, sanitizePermissions, projectPolicies };
