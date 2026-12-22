/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 步骤风险分级（Phase 2「好用」）
//
// 现状：审批闸是二值的 —— 要么不问，要么 approvalPolicy='all' 每步都问。
// 每步都问 = 用户点到麻木，然后闭眼狂点"通过"，护栏形同虚设；
// 一步不问 = 出事才知道。真正需要的是「按危险程度区别对待」。
//
// 本模块只做**分级判定**，不做拦截决策 —— 拦不拦是 plan-policy 的事。
// 分级结果同时用于：① 审批卡片配色与措辞；② approvalPolicy='risky' 的选择性拦截；
// ③ 审计日志的风险字段。
//
// 判定完全基于命令文本的静态启发式：不执行、不联网、零副作用。
// 宁可高估（read 误判成 write 只是多问一句），不可低估。
// ============================================================
'use strict';

/** 风险档位，数值越大越危险；比较请用 riskRank() 而非字符串。 */
const RISK_LEVELS = ['read', 'write', 'network', 'sensitive'];

const RISK_META = {
  read: { rank: 0, label: '只读', hint: '不改变任何状态' },
  write: { rank: 1, label: '本地写入', hint: '会修改本机文件或仓库状态' },
  network: { rank: 2, label: '外部交互', hint: '会访问网络或影响远端' },
  sensitive: { rank: 3, label: '高危', hint: '可能造成不可逆损失' },
};

/** @param {string} level @returns {number} */
function riskRank(level) {
  return RISK_META[level] ? RISK_META[level].rank : 0;
}

// ── 规则表 ────────────────────────────────────────────────────
// 每条 { re, level, why }。按 sensitive → network → write 顺序匹配，
// 命中即取该级别（同级可累积多条 why）。

const SENSITIVE_RULES = [
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+/i, why: '递归/强制删除' },
  { re: /\b(rmdir\s+\/s|del\s+\/[sq])/i, why: 'Windows 递归删除' },
  { re: /Remove-Item[^|]*-Recurse/i, why: 'PowerShell 递归删除' },
  { re: /\bgit\s+push\b[^|]*(--force|-f)\b/i, why: 'git 强推（可覆盖远端历史）' },
  { re: /\bgit\s+reset\s+--hard\b/i, why: 'git 硬重置（丢弃未提交改动）' },
  { re: /\bgit\s+clean\b[^|]*-[a-z]*f/i, why: 'git clean 强制清理未跟踪文件' },
  { re: /\b(mkfs|fdisk|diskpart|format)\b/i, why: '磁盘格式化/分区' },
  { re: /\b(shutdown|reboot|halt)\b/i, why: '关机/重启' },
  { re: /\bsudo\b/i, why: '提权执行' },
  { re: /\bchmod\s+(-R\s+)?777\b/i, why: '放开全部权限' },
  { re: /\b(taskkill\s+\/f|kill\s+-9)\b/i, why: '强杀进程' },
  { re: /\b(DROP|TRUNCATE)\s+(TABLE|DATABASE)\b/i, why: '删库/清表' },
  { re: /\bDELETE\s+FROM\b(?![\s\S]*\bWHERE\b)/i, why: '无 WHERE 的 DELETE' },
  { re: /(^|[\s/\\'"])(\.env|id_rsa|id_ed25519|\.npmrc|\.pypirc)($|[\s'"])/i, why: '触及凭据/密钥文件' },
  { re: /\bcurl\b[^|]*\|\s*(ba)?sh\b/i, why: '下载即执行（curl | sh）' },
  { re: /\bnpm\s+publish\b/i, why: '发布到公共仓库' },
];

const NETWORK_RULES = [
  { re: /\b(curl|wget|http|https):?\b/i, why: '发起 HTTP 请求' },
  { re: /\bgit\s+(push|pull|fetch|clone|remote)\b/i, why: 'git 远端操作' },
  { re: /\b(npm|pnpm|yarn)\s+(i|install|add|update|ci)\b/i, why: '拉取 npm 依赖' },
  { re: /\bpip3?\s+install\b/i, why: '拉取 Python 依赖' },
  { re: /\b(ssh|scp|sftp|rsync)\b/i, why: '远程主机访问' },
  { re: /\bdocker\s+(push|pull|login)\b/i, why: 'Docker 镜像仓库交互' },
  { re: /\bgh\s+(release|pr|repo|api)\b/i, why: 'GitHub API 调用' },
];

const WRITE_RULES = [
  { re: />>?\s*[^\s|&>]+/, why: '输出重定向到文件' },
  { re: /\b(rm|del|unlink)\b/i, why: '删除文件' },
  { re: /\b(mv|move|ren|rename)\b/i, why: '移动/重命名' },
  { re: /\b(cp|copy|xcopy|robocopy)\b/i, why: '复制文件' },
  { re: /\b(mkdir|touch|tee)\b/i, why: '创建文件/目录' },
  { re: /\bsed\s+-i\b/i, why: '就地编辑文件' },
  { re: /\b(Set-Content|Add-Content|New-Item|Out-File)\b/i, why: 'PowerShell 写文件' },
  { re: /\bgit\s+(commit|add|checkout|merge|rebase|stash|tag|revert|apply|restore)\b/i, why: '改变仓库状态' },
  { re: /\b(npm|pnpm|yarn)\s+run\b/i, why: '执行脚本（可能产出/改写文件）' },
  { re: /\b(make|cargo\s+build|go\s+build|mvn|gradle)\b/i, why: '构建产物写盘' },
];

function collect(rules, text) {
  const why = [];
  for (const r of rules) if (r.re.test(text)) why.push(r.why);
  return why;
}

/**
 * 判定单个步骤的风险档位。
 *
 * @param {object} step plan 步骤（用 action / verify.command 作为判据）
 * @param {object} [ctx]
 * @param {object|null} [ctx.sensitiveWrite] plan-policy.detectSensitiveHostWrite 的结果
 * @param {string|null} [ctx.denyHit] 命中的用户禁区命令
 * @returns {{level:string, rank:number, label:string, hint:string, reasons:string[]}}
 */
function classifyStepRisk(step, ctx = {}) {
  const parts = [
    step && step.action,
    step && step.verify && (typeof step.verify === 'string' ? step.verify : step.verify.command),
  ].filter((s) => typeof s === 'string' && s);
  const text = parts.join(' ; ');

  let reasons = [];
  let level = 'read';

  // 上游护栏命中的，直接顶格 —— 它们比文本启发式更权威。
  if (ctx.sensitiveWrite) {
    level = 'sensitive';
    reasons.push(`写入宿主敏感文件 ${ctx.sensitiveWrite.target || ctx.sensitiveWrite.basename || ''}`.trim());
  }
  if (ctx.denyHit) {
    level = 'sensitive';
    reasons.push(`命中禁区命令：${ctx.denyHit}`);
  }
  // 步骤自带的显式风险声明（plan 生成时 LLM 标注）也不能忽略
  if (step && step.requireApproval === true && level === 'read') level = 'write';

  if (text) {
    const sens = collect(SENSITIVE_RULES, text);
    if (sens.length) { level = 'sensitive'; reasons = reasons.concat(sens); }
    else {
      const net = collect(NETWORK_RULES, text);
      const wr = collect(WRITE_RULES, text);
      if (net.length) {
        if (riskRank('network') > riskRank(level)) level = 'network';
        reasons = reasons.concat(net, wr);
      } else if (wr.length) {
        if (riskRank('write') > riskRank(level)) level = 'write';
        reasons = reasons.concat(wr);
      }
    }
  }

  const meta = RISK_META[level];
  return {
    level,
    rank: meta.rank,
    label: meta.label,
    hint: meta.hint,
    reasons: [...new Set(reasons)].slice(0, 6),
  };
}

/**
 * 给整个 plan 打分：取最高档，并统计各档步骤数（用于执行前总览）。
 * @param {object} plan
 * @returns {{level:string, label:string, counts:Record<string,number>, steps:Array}}
 */
function classifyPlanRisk(plan) {
  const steps = (plan && Array.isArray(plan.steps) ? plan.steps : []).map((s) => {
    const r = classifyStepRisk(s);
    return { id: s.id, goal: s.goal, level: r.level, reasons: r.reasons };
  });
  const counts = { read: 0, write: 0, network: 0, sensitive: 0 };
  let top = 'read';
  for (const s of steps) {
    counts[s.level] = (counts[s.level] || 0) + 1;
    if (riskRank(s.level) > riskRank(top)) top = s.level;
  }
  return { level: top, label: RISK_META[top].label, counts, steps };
}

module.exports = { RISK_LEVELS, RISK_META, riskRank, classifyStepRisk, classifyPlanRisk };
