/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 审批 / 拦截 / 安全策略（纯函数 + 懒加载 policy）
//
// 从 run-plan.js 拆出（阶段 1，2026-08-06）——安全核心逻辑集中于此，
// 可独立单测（此前的最大痛点：审批/拦截判定混在 2000+ 行执行器里无法覆盖）。
//
// 职责：forbidden / scope 越界拦截、敏感宿主写入护栏、审批闸、
// 命令形态判定（Track A 直执 vs Track B LLM）、运行时策略评估。
// ============================================================
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const { inScope, isForbidden } = require('./plan-to-workflow');
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { matchDenyPath, matchDenyCommand } = require('../../lib/policy-service');
// 命令路径 token 解析共享模块（2026-08-12 安全加固批次抽出，终端/CLI Agent 线复用）
const { isSystemPath, commandPathTokens } = require('../../lib/command-path-tokens');

/**
 * #34 真实前置拦截：scope_paths / forbidden（+ 权限档位）。
 * 返回 reason（被拦）或 null（放行）。
 *
 * 档位行为（tierCfg 由 lib/permission-tier.resolveTier 产出；不传 = 历史行为）：
 *  - default  ：forbidden + scope_paths 白名单（与 v0.8.5 逐字节一致）
 *  - deny     ：forbidden + **用户禁区黑名单**，不再强制 scope_paths（跨盘长任务可用）
 *  - open     ：仅 forbidden（plan 自带黑名单仍尊重，那是规划者显式声明的）
 *
 * 注意 forbidden 在任何档位都保留：它来自 plan 本身而非权限档位，
 * 关掉它等于让执行器无视自己写的红线。
 *
 * @param {object} plan
 * @param {object} step 含 action / verify
 * @param {string} [cwd] 工作目录（用于解析项目相对路径）
 * @param {object} [tierCfg] 权限档位配置（lib/permission-tier）
 */
function checkInterception(plan, step, cwd, tierCfg) {
  const candidate = [step.action, step.verify && step.verify.command]
    .filter(Boolean)
    .join(' ');
  if (isForbidden(plan, candidate)) {
    return { reason: `命中 forbidden 黑名单: ${candidate.slice(0, 100)}` };
  }

  const baseDir = cwd || process.cwd();
  const scopeCfg = tierCfg && tierCfg.scope ? tierCfg.scope : null;

  // 禁用区域档：用户禁区优先判定（默认放行 + 只拦禁区）
  const denyPaths = (scopeCfg && Array.isArray(scopeCfg.denyPaths)) ? scopeCfg.denyPaths : [];
  if (denyPaths.length) {
    for (const tok of commandPathTokens(candidate)) {
      const resolved = resolveProjectRelativePath(tok, baseDir);
      const rule = matchDenyPath(resolved, denyPaths, baseDir);
      if (rule) {
        return { reason: `命中用户禁区（禁用区域档）: ${tok}（规则 ${rule}）` };
      }
    }
  }

  // scope_paths 白名单仅在「默认档」（或未传档位配置）下强制
  const enforceScope = scopeCfg ? scopeCfg.enforceScopePaths !== false : true;
  const scopes = Array.isArray(plan.scope_paths) ? plan.scope_paths : [];
  if (enforceScope && scopes.length) {
    for (const tok of commandPathTokens(candidate)) {
      // 将「裸斜杠开头的项目相对路径」解析为基于 cwd 的绝对路径
      // 例如 /utils/registry-safe → {cwd}/utils/registry-safe
      // （LLM 常用 Unix 风格写项目内路径，但 commandPathTokens 会把它当绝对路径提取）
      const resolved = resolveProjectRelativePath(tok, baseDir);
      if (!inScope(plan, resolved)) {
        return { reason: `路径越界（不在 scope_paths 内）: ${tok}` };
      }
    }
  }
  return null;
}

/**
 * P4：将「运行目录（它所在目录）」与「工作区目录（git 仓库根）」合并进 plan.scope_paths 白名单（幂等）。
 *
 * 设计原则：白名单应覆盖 Plan 实际运行的实例目录与其项目工作区目录，独立于具体盘符/路径——
 * 不写死 H:/Hesi 之类。Plan 本来就跑在工作区内，把这两类目录追加进白名单既不削弱沙箱
 * （仍在用户声明的 scope 内），又能让 Plan 操作自己所在及所属的工作区，避免在副本/其他盘
 * 测试时被「路径越界」误拦。
 *
 * 追加项（按绝对路径去重）：
 *  ① process.cwd()（实例所在目录）；
 *  ② git 仓库顶（工作区目录，通常与 ① 重合；无关盘符，跨副本/跨盘自动适配）；
 *  ③ 环境变量 HESI_PLAN_SCOPE_EXTRA（逗号分隔的额外目录，用于「在 F 盘跑、也要写 H 盘源」
 *     这类跨盘测试副本等非硬编码扩展；不设置则不影响）。
 *
 * 约定：scope_paths 为空数组 → 调用方 inScope 本就不限制路径（保留原「不限制」语义），
 * 故仅当 scope_paths 非空时才追加。
 *
 * @param {object} plan 含 scope_paths 字段
 * @param {string} [cwd] Plan 实际运行目录（默认 process.cwd()）
 * @returns {object} 同一 plan 引用（已原地合并 scope_paths）
 */
function mergeCwdIntoScope(plan, cwd) {
  if (!plan || !Array.isArray(plan.scope_paths) || !plan.scope_paths.length) return plan;
  const base = cwd || process.cwd();
  const dirs = [base];
  // ② 工作区目录：git 仓库顶（非硬编码，跨盘副本自动适配）
  try {
    const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: base, encoding: 'utf8' });
    if (r.status === 0 && r.stdout && r.stdout.trim()) dirs.push(path.resolve(r.stdout.trim()));
  } catch { /* 无 git 环境时回退仅 cwd */ }
  // ③ 额外白名单（跨盘测试副本等）；不设置则不影响
  const extra = String(process.env.HESI_PLAN_SCOPE_EXTRA || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  for (const e of extra) dirs.push(e);
  // 去重追加
  for (const d of dirs) {
    const dr = path.resolve(d);
    const exists = plan.scope_paths.some((s) => {
      try { return path.resolve(String(s)) === dr; } catch { return false; }
    });
    if (!exists) plan.scope_paths.push(dr);
  }
  return plan;
}

/**
 * 解析可能的项目相对路径。
 * 若 tok 以 / 开头但无盘符、且不像系统根目录（/dev/, /proc/ 等），
 * 则视为「项目根相对路径」，去掉前导 / 后 join(cwd)。
 * 否则原样返回。
 *
 * @param {string} tok commandPathTokens 提取的路径 token
 * @param {string} baseDir 基准目录（通常是 git 仓库根或 cwd）
 * @returns {string} 解析后的路径
 */
function resolveProjectRelativePath(tok, baseDir) {
  // 仅处理：以 / 或 \ 开头（Unix 风格绝对路径写法）+ 无 Windows 盘符 + 不像 Unix 系统目录
  const startsWithSlash = tok.startsWith('/') || tok.startsWith('\\');
  const noDriveLetter = !/^[A-Za-z]:[\\/]/.test(tok);
  // 常见 Unix 系统根目录前缀（这些不是项目相对路径，不应重写）
  const SYSTEM_ROOTS = /^(\/|\\)(dev|proc|sys|tmp|var|etc|opt|srv|root|run|mnt|usr|sbin|bin|lib|home)(\/|\\|$)/i;
  const notSystemDir = !SYSTEM_ROOTS.test(tok);
  if (startsWithSlash && noDriveLetter && notSystemDir) {
    const stripped = tok.replace(/^[\\/]+/, ''); // 去掉前导 / 或 \
    if (stripped) {
      const joined = path.join(baseDir, stripped);
      // 统一为正斜杠：inScope 用 s+'/' 做前缀匹配，Windows path.join 产生反斜杠会导致匹配失败
      const normalized = joined.replace(/\\/g, '/');
      console.log(`[resolveProjectPath] ${tok} → ${normalized}（项目相对路径解析）`);
      return normalized;
    }
  }
  return tok;
}

/**
 * P2.6 审批闸：判断某步是否需要人工审批。
 *
 * 档位行为（tierCfg 不传 = 历史行为）：
 *  - default ：显式 requireApproval / approvalPolicy=all → 审批
 *  - deny    ：常规审批跳过；**命中用户禁区命令**仍强制审批
 *  - open    ：常规审批全跳过（禁区在此档无意义）
 * 无论哪档，宿主敏感写入护栏（detectSensitiveHostWrite）由调用方独立判定，
 * 是否生效取决于 tierCfg.approval.enforceSensitiveWrite。
 *
 * @param {object} plan
 * @param {object} step
 * @param {object} [tierCfg] 权限档位配置（lib/permission-tier）
 * @returns {boolean}
 */
function stepRequiresApproval(plan, step, tierCfg) {
  const ap = tierCfg && tierCfg.approval ? tierCfg.approval : null;
  // 禁区命令永远问（禁用区域档的核心语义：默认放行、禁区拦截）
  if (ap && Array.isArray(ap.denyCommands) && ap.denyCommands.length) {
    const candidate = [step && step.action, step && step.verify && step.verify.command]
      .filter(Boolean).join(' ');
    if (matchDenyCommand(candidate, ap.denyCommands)) return true;
  }
  if (ap && ap.skipNormal) return false;
  if (step && step.requireApproval === true) return true;
  if (plan && plan.approvalPolicy === 'all') return true;
  // P2 审批分级：'risky' = 只拦「外部交互 / 高危」两档，只读与本地写入直接放行。
  // 'all' 每步都问会把用户点到麻木，然后闭眼狂点通过 —— 护栏形同虚设；
  // 'risky' 让打扰落在真正值得停一下的地方。这是**纯新增**档位，
  // 不改变任何既有 policy 的行为（不设 = 维持原样）。
  if (plan && plan.approvalPolicy === 'risky') {
    const { classifyStepRisk, riskRank } = require('../../lib/plan-risk');
    if (riskRank(classifyStepRisk(step).level) >= riskRank('network')) return true;
  }
  return false;
}

/**
 * 返回命中的禁区命令规则（供 UI/审批卡片展示原因）。
 * @param {object} step
 * @param {object} [tierCfg]
 * @returns {string|null}
 */
function stepDenyCommandHit(step, tierCfg) {
  const ap = tierCfg && tierCfg.approval ? tierCfg.approval : null;
  if (!ap || !Array.isArray(ap.denyCommands) || !ap.denyCommands.length) return null;
  const candidate = [step && step.action, step && step.verify && step.verify.command]
    .filter(Boolean).join(' ');
  return matchDenyCommand(candidate, ap.denyCommands);
}

/**
 * 综合判定某步的「审批需求」（纯函数，供 run-plan.js 审批闸消费，便于单测）。
 *
 * 返回：
 *  - requiresApproval ：常规审批需求（显式 requireApproval / approvalPolicy=all / 命中禁区命令）。
 *    受档位 approval.skipNormal 控制（开放档/完全访问 → 跳过常规）。
 *  - mandatory         ：强制审批（不可被 fullAccess/always-allow 跳过）。两种来源：
 *      ① 宿主敏感写入护栏（detectSensitiveHostWrite），受档位 approval.enforceSensitiveWrite 控制
 *         （开放档 enforceSensitiveWrite=false → 放行；默认档/禁用区域档 → 强制）；
 *      ② 命中用户禁区命令（禁用区域档），永远强制。
 *  - sensitiveWrite / denyHit ：命中的具体原因（供审批卡片展示）。
 *
 * 历史行为（tierCfg 不传）：requiresApproval 仅看显式/approvalPolicy；mandatory 恒等于敏感写入命中（保守）。
 *
 * @param {object} plan
 * @param {object} step
 * @param {string} [cwd]
 * @param {object} [tierCfg]
 * @returns {{requiresApproval:boolean, mandatory:boolean, sensitiveWrite:object|null, denyHit:string|null}}
 */
function computeApprovalDecision(plan, step, cwd, tierCfg) {
  const requiresApproval = stepRequiresApproval(plan, step, tierCfg);
  const sensitiveWrite = detectSensitiveHostWrite(plan, step, cwd);
  // 敏感写入护栏默认开启（历史保守行为）；仅当档位显式置 enforceSensitiveWrite=false（开放档）时放行。
  const enforceSensitiveWrite = tierCfg ? (tierCfg.approval && tierCfg.approval.enforceSensitiveWrite !== false) : true;
  const denyHit = stepDenyCommandHit(step, tierCfg);
  const mandatory = (!!sensitiveWrite && enforceSensitiveWrite && !stepRequiresApproval(plan, step, tierCfg)) || !!denyHit;
  return { requiresApproval, mandatory, sensitiveWrite, denyHit };
}

/**
 * Plan B 写入护栏（根治 P0-A：cwd 恒为项目根导致的「误写宿主敏感文件」）。
 *
 * 当某步命令把文件写入「宿主项目根下的敏感文件」（.env / 密钥 / 包清单 / Agent 配置等）
 * 且未在 step 上显式标记 requireApproval 时，判定为「疑似误写」——
 * 因为 cwd 是项目根，LLM 往往以为自己在 /tmp 切换的目录里。
 * 返回 { target, basename } 表示命中的敏感写入（须强制审批，不可被 always-allow 跳过）；否则 null。
 *
 * @param {object} plan
 * @param {object} step 含 action / verify
 * @param {string} [cwd] 工作目录（项目根）
 */
// 敏感扩展名：dotenv / 密钥 / 证书
const SENSITIVE_HOST_RE = /\.(env|local|key|pem|p12|pfx|crt|cer|keystore|pfx)$/i;
// 敏感文件名（精确匹配，小写）
const SENSITIVE_HOST_NAMES = new Set([
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
  'agents.md', 'claude.md', 'memory.md', '.gitignore',
]);
function detectSensitiveHostWrite(plan, step, cwd) {
  const candidate = [step.action, step.verify && step.verify.command].filter(Boolean).join(' ');
  if (!candidate) return null;
  const baseDir = (cwd || process.cwd()).replace(/\\/g, '/');
  // 宽松切词：按空白/引号/重定向/管道/分号拆分，覆盖 `>`、`>>`、`cat >`、重定向目标等
  const rawTokens = candidate.split(/[\s"'|;>&]+/).filter(Boolean);
  for (const raw of rawTokens) {
    let t = raw.replace(/^[0-9&]?>+/, '').replace(/^<+/, ''); // 剥离重定向符号
    t = t.replace(/^["']|["']$/g, ''); // 剥离引号
    if (!t || /[<>|&;(){}]/.test(t)) continue;
    if (!/[A-Za-z0-9._\-/\\]/.test(t)) continue;
    const abs = path.isAbsolute(t) ? t : path.resolve(baseDir, t);
    const norm = abs.replace(/\\/g, '/');
    // 仅关心项目根内（含直接落在根目录）的写入
    if (norm !== baseDir && !norm.startsWith(`${baseDir}/`)) continue;
    const base = path.basename(norm).toLowerCase();
    if (SENSITIVE_HOST_NAMES.has(base) || SENSITIVE_HOST_RE.test(base)) {
      return { target: norm, basename: base };
    }
  }
  // npm init / npm init -y 必然写出 package.json
  if (/\bnpm\s+init\b/.test(candidate)) {
    return { target: path.resolve(baseDir, 'package.json').replace(/\\/g, '/'), basename: 'package.json' };
  }
  return null;
}

/**
 * 判断任务是否应走「直执模式」（绕过 agentPool）。
 * 条件：task.task（即 step.action）是可执行命令 OR 步骤显式声明 type:'command'。
 */
function shouldExecDirectly(task, step) {
  // type:'command' 只是 LLM 的"建议标签"，不能盲信——LLM 可能给自然语言步骤误标 command。
  // 因此即使 type=command，仍需验证 action 内容确实像可执行命令（含 shell 元字符或已知命令名）。
  // 真正的 shell 命令走轨道 A（execSync 直执）；自然语言/模糊指令走轨道 B（AI LLM 管线）。
  const action = String(task && task.task || '').trim();
  const typeTag = step && step.type;
  const result = (typeTag === 'command' && isPossibleCommand(action)) || isPossibleCommand(action);
  // 诊断日志：确认判定结果与输入（稳定后可移除）
  console.log('[shouldExecDirectly]', JSON.stringify({ action: action.slice(0, 120), typeTag, result }));
  return result;
}

// ── 运行时策略评估（懒加载 policy，避免耦合与测试污染）──
let _policyMod = undefined;
function makeEvalCmd() {
  if (_policyMod === undefined) {
    try { _policyMod = require('../../lib/policy-service'); } catch { _policyMod = null; }
  }
  if (!_policyMod || typeof _policyMod.evaluateAiExec !== 'function') return () => true; // 降级放行
  return (cmd) => { try { return _policyMod.evaluateAiExec(cmd).allowed !== false; } catch { return true; } };
}

const SHELL_METACHAR = /[;&|`$()<>#\n\r]/;
const KNOWN_BASE = /^(rm|dd|mkfs|shutdown|reboot|halt|poweroff|chmod|chown|kill|pkill|sudo|su|reg|format|diskpart|fdisk|curl|wget|node|node\.exe|python|python3|npm|npx|sh|bash|cmd|powershell|git|docker|kubectl|ls|cat|echo|cp|mv|mkdir|touch|sed|awk|grep|find|tar|zip|unzip|gh|cargo|go|make|cmake|gcc|clang|ruby|perl|php|java|tsc|eslint|prettier)\b/i;

function isPossibleCommand(s) {
  if (!s) return false;
  if (SHELL_METACHAR.test(s)) return true;
  const trimmed = s.trim();
  // ── 可执行脚本路径识别（P3）──
  // 裸路径如 /tmp/jwt-demo-verify/test.sh、./run.sh、build.ps1 没有 shell 元字符，
  // 也不命中 KNOWN_BASE → 原逻辑会误判为「自然语言」而走 Track B（LLM 工具循环，
  // 慢且烧 token，实测 s6 因此卡 279s）。这里显式识别脚本扩展名 → 直接走 Track A 真执行。
  if (/^\.{0,2}\/?\S+\.(sh|bash|bat|cmd|ps1)(\s|$)/i.test(trimmed)) return true;
  const base = trimmed.split(/\s+/)[0] || '';
  return KNOWN_BASE.test(base);
}

// ── 后台启动命令检测 ──
// 目的：识别「启动常驻进程并立即返回」的步骤（node server.js &> log &、xxx & disown、
// cmd /c start xxx 等）。这类命令的 spawn close 可能因后台孙进程持有管道而永不触发
// （维护者实测「跑不完」根因），需走 backgroundGraceMs 宽限路径：到点视为启动成功、放养进程。
function isBackgroundStart(action) {
  const s = String(action || '');
  if (!s) return false;
  // &> 重定向 + 后台（node xxx &> log &）／裸 & 后跟 echo $!/disown/cat log／cmd start／行尾 &
  return /&\s*>|\&\s*echo\s+\$!|&\s*disown\b|&\s*cat\s+\S+\.log\b|(^|[;&|]\s*)start\s+["'\w]|\S+.*&\s*$/.test(s);
}

// ── 幂等校验（序1/C10）：判断命令是否可重入 ──
// 目的：断点续跑（resume）时，中断点那一步可能已「部分执行」——若命令不可重入
// （如 git commit 已提交、>> 已追加），重跑会产生重复副作用。命中不可重入模式 →
// 跳过并警告，请人工确认，而不是盲目重跑。
// 策略：只拦「明确不可重入」的模式（保守放行，避免误伤安全命令）。
const NON_IDEMPOTENT_ACTION_RE = new RegExp([
  /(^|[;&|]|\|\||&&)\s*git\s+(commit|push|merge|rebase|reset\s+--hard|clean\s+-[a-z]*f)/i, // git 写历史/远程
  /(^|[;&|]|\|\||&&)\s*(cat|echo|printf)\s+.*(\s|^)>>/i,                                     // 追加写
  /\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET\b/i,                                                // 数据库写
  /\bcurl\b.*(-X\s+POST|-d\s)|\b(wget|iwr)\b/i,                                                // 网络 POST（有副作用）
  /\bnpm\s+publish\b|\bdocker\s+(build|push|tag)\b/i,                                         // 发布/构建
  /\bgit\s+commit\b/i,
].map((r) => r.source).join('|'), 'i');

/** @param {string} action @returns {boolean} true=不可重入（重跑有重复副作用风险） */
function isNonIdempotentAction(action) {
  if (!action || typeof action !== 'string') return false;
  return NON_IDEMPOTENT_ACTION_RE.test(action);
}

function evaluateStepSecurity(step, evalCmd) {
  const cand = [];
  const action = step && step.action;
  if (isPossibleCommand(action)) cand.push(action);
  const vcmd = step && step.verify && step.verify.command;
  if (vcmd) cand.push(vcmd);
  for (const c of cand) {
    if (!evalCmd(c)) return `运行时策略拦截（policy.evaluateAiExec 拒绝）: ${String(c).slice(0, 100)}`;
  }
  return null;
}

module.exports = {
  isSystemPath,
  checkInterception,
  mergeCwdIntoScope,
  resolveProjectRelativePath,
  stepRequiresApproval,
  stepDenyCommandHit,
  computeApprovalDecision,
  detectSensitiveHostWrite,
  shouldExecDirectly,
  makeEvalCmd,
  isPossibleCommand,
  isBackgroundStart,
  isNonIdempotentAction,
  evaluateStepSecurity,
};
