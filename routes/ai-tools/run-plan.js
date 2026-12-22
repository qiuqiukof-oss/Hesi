/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan 执行器（Phase 0 — 全自动闭环的"手脚"）
//
// 把通过 gate 的 plan 真正跑起来：
//   1. gatePlan 闸门（决策①）                 —— 不可机器验证即拒收
//   2. 非破坏性快照（git stash create 悬空 commit） —— 爆震半径容器
//   3. 逐步：
//        a. budget.tickRound()                 —— 经济/轮数预算
//        b. checkInterception()                —— #34 scope/forbidden 真实前置拦截
//        c. snapshotStep() 步前快照            —— 失败可 rollback 到上锚点
//        d. checkpoint 步 → resolveCheckpoint  —— 决策② 圆桌推导验收（roundtableFn 注入）
//        e. workflowManager 单步执行 + 轮询     —— 复用现有 DAG 引擎
//        f. 失败 → rollbackTo(本步快照)         —— 仅撤销本步改动
//   4. 闭环结束（最终快照，无分支切换）
//   5. runAcceptance() 跑验收命令              —— 机器可验证闭环
//   6. reflectPlan() → done/partial/diverged   —— #36 反思残差
//
// 解耦：roundtableFn 由调用方注入（路由层用 discuss.runRoundtable 包装），
//       便于单测 mock，避免本文件硬依赖 discuss.js。
// ============================================================

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createLogger } = require('../../lib/logger');
// Windows 命令输出字节解码：Track A 命令执行 stdout/stderr 在字节层正确还原 GBK→UTF-8
const { decodeCommandOutput } = require('../../lib/terminal-encoding');
const { gatePlan, resolveCheckpoint } = require('./plan-contract');
const { planToWorkflowTasks, } = require('./plan-to-workflow');
const { PlanBudget } = require('../../lib/plan-budget');
const { ReplanController } = require('../../lib/replan-controller');
// P2：Verifier 盲审 + 探索型双轨收敛（纯函数，见 lib/verifier.js / lib/exploration-verdict.js）
const { verifyItem, deltaList } = require('../../lib/verifier');
const { explorationVerdict } = require('../../lib/exploration-verdict');
// P4（做减法）：Track B 单步 ChatLLM 执行器抽到 routes/ai-tools/run-step-chatllm.js，
// 降低本文件体积。导出契约（runStepViaChatLLM 签名/行为）零变更。
const { runStepViaChatLLM } = require('./run-step-chatllm');

// M3：分级日志。步骤执行细节属 debug（HESI_LOG_LEVEL=debug / HESI_DEBUG=1 才输出），
// 降级 / 重试 / 未知 acceptance 等异常仍为 warn，默认级别下不再刷屏。
const log = createLogger('plan-exec');
// C9：命令失败模式看门狗（防死循环物理防线，跨任务共享单例）
const { sharedWatchdog } = require('../../lib/command-watchdog');
const { snapshotStep, rollbackTo, isRepo } = require('../../lib/plan-git');
// P2 审批分级 / 执行前预览 / 审批审计（三个都只做「附加信息」，不改变拦截判定）
const { classifyStepRisk } = require('../../lib/plan-risk');
const { buildStepPreview } = require('../../lib/plan-preview');
const { logApproval } = require('../../lib/plan-audit');
const { revisePlan: defaultRevisePlan } = require('./plan-from-nl');

// ── 步骤/结果输出落盘 + 断点续跑 state + TTL 清理（阶段 1 拆分，见 plan-store.js）──
const {
  resolvePlanOutputDir,
  
  writeStepOutput,
  writePlanSummary,
  writePlanState,
  readPlanState,
  clearPlanState,
  writePlanSnapshot,
  cleanupPlanOutputs,
} = require('./plan-store');
// ── 审批/拦截/安全策略（阶段 1 拆分，见 plan-policy.js）──
const {
  checkInterception,
  mergeCwdIntoScope,
  resolveProjectRelativePath,
  stepRequiresApproval,
  computeApprovalDecision,
  shouldExecDirectly,
  makeEvalCmd,
  
  isBackgroundStart,
  isNonIdempotentAction,
  evaluateStepSecurity,
} = require('./plan-policy');
// ── 三档权限中央决策（单一事实源，见 lib/policy-service.js）──
const { resolveTier } = require('../../lib/policy-service');
// ── URL 防护（批次B-4：http 验收 SSRF）──
const { validateUrl } = require('../../lib/url-guard');
// ── shell 平台适配（阶段 1 拆分，见 plan-shell.js）──
const {
  deriveWorkdir,
  resolveShell,
  maybeConvertToWslPath,
  rewriteForWindows,
} = require('./plan-shell');
// ── 复用 AI 助手已调好的 LLM 工具环（不重新实现）──
// nonStreamingChat = QCLI_TOOLS + executeToolCall + 3min 熔断 + pruneToolContext
// （与 /api/chat/tools、MCP ai_chat 同一套，踩坑调试好的核心）。
// 注意：chat 模块体量大（memory / context-window / tools / discuss 等），故延迟
// require，仅在 AI 助手步骤真正执行时才加载，避免拖慢 plan 模块加载与测试。

// Plan 步骤执行时使用的工具子集：剔除 agent_* 委派类工具，避免 LLM 在步骤内
// 递归把任务委派回外部 CLI agent（正是全自动 Phase 1 要绕开的路径）；其余本地
// 动作/文件/终端工具全保留 → 100% 复用 AI 助手管线。
const AGENT_DELEGATE_TOOLS = new Set([
  'agent_delegate', 'agent_start', 'agent_poll', 'agent_send', 'agent_cancel', 'agent_list', 'agent_callbacks',
]);
let _planStepToolsCache = null;
let _planStepToolsSubscribed = false;
function planStepTools() {
  if (!_planStepToolsCache) {
    const chatTools = require('../chat/tools');
    // P2 工具生态：插件工具在 PluginLoader 扫描阶段才注册。若继续用一次性缓存，
    // 先跑过一次 plan 的进程里，之后装的插件工具对 plan 步骤永远不可见。
    // 订阅只做一次 —— 放在缓存重建分支里会每次重建都追加一个订阅者（泄漏）。
    if (!_planStepToolsSubscribed && typeof chatTools.onToolsChanged === 'function') {
      _planStepToolsSubscribed = true;
      chatTools.onToolsChanged(() => { _planStepToolsCache = null; });
    }
    _planStepToolsCache = chatTools.QCLI_TOOLS
      .filter((t) => !AGENT_DELEGATE_TOOLS.has(t && t.function && t.function.name));
  }
  return _planStepToolsCache;
}

// ═══════════════════════════════════════════════════════════════════
// 文件名鲁棒性（"渲染"→"污染" 类误写防护，2026-08-08 增强）
//   阶段1：文件名/术语钉死——真实文件名一旦出现在工具结果(tool role)中即
//          被锁定，后续 LLM 调用注入"不可改写"提示，防止把专有词当语义词改写。
//   阶段2：执行兜底——检测到"文件不存在"类失败时，对目录真实文件名做编辑
//          距离模糊匹配，命中唯一近似则广播 file-hint 告警并注入重试提示。
// ═══════════════════════════════════════════════════════════════════

// 提取疑似文件名：含扩展名 / 或含中文的连续词（用于锁定真实文件名）
const FILENAME_RE = /[A-Za-z0-9_.\-\u4e00-\u9fa5]+\.[A-Za-z0-9]{1,12}|[\u4e00-\u9fa5][\u4e00-\u9fa5_.\-]{1,60}/g;
// "文件不存在"类失败信号
const NO_SUCH_FILE_RE = /(No such file|no such file or directory|系统找不到指定的文件|找不到文件|无法找到|路径不存在|does not exist|ENOENT)/i;

function extractFileNames(text) {
  if (!text) return [];
  const out = new Set();
  let m;
  FILENAME_RE.lastIndex = 0;
  while ((m = FILENAME_RE.exec(String(text))) !== null) {
    const t = m[0].trim();
    if (t.length >= 2) out.add(t);
  }
  return [...out];
}

// 阶段1：把提取的文件名并入 lockedTerms（跨步持久，限条目防 prompt 膨胀）
function pushLockedTerms(lockedTerms, names) {
  if (!lockedTerms || !Array.isArray(names)) return;
  for (const n of names) {
    if (lockedTerms.size >= 60) break;
    lockedTerms.add(n);
  }
}

// 阶段1：生成"不可改写术语"提示片段（无术语则返回空串）
function buildLockedTermsPrompt(lockedTerms) {
  if (!lockedTerms || lockedTerms.size === 0) return '';
  const list = [...lockedTerms].slice(0, 60).join('、');
  return `\n【不可改写术语】以下文件名/专有词是任务上下文中真实存在的，引用时须原样 copy，严禁音近/形近/语义改写（例如"渲染"≠"污染"）：\n${list}`;
}

// 编辑距离（自写，无新依赖）
function levenshtein(a, b) {
  a = String(a); b = String(b);
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[n];
}

// 阶段2：在 dir 真实文件中找 best 近似；返回唯一且距离≤阈值者，否则 null
function findClosestFile(name, dir) {
  if (!name || !dir) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return null; }
  const base = path.basename(String(name));
  if (!base) return null;
  let best = null; let bestDist = Infinity;
  for (const e of entries) {
    if (e === base) continue;
    const d = levenshtein(base, e);
    if (d < bestDist) { bestDist = d; best = e; }
  }
  if (!best) return null;
  // 中文短名更敏感：距离 ≤2 或 ≤长度 34% 视为近似
  const thr = Math.max(2, Math.floor(base.length * 0.34));
  if (bestDist > thr) return null;
  return { correctName: best, distance: bestDist };
}

// 阶段2：扫描单步执行结果，检测"文件名误写导致文件不存在"；返回提示对象或 null
function detectFileMismatch(exec, cwd) {
  if (!exec || !cwd) return null;
  const text = [exec.output, exec.error, exec.stack].filter(Boolean).map(String).join('\n');
  if (!NO_SUCH_FILE_RE.test(text)) return null;
  const TOKEN_RE = /[A-Za-z0-9_.\-\/\\\u4e00-\u9fa5]{2,}/g;
  const tokens = new Set();
  let m; TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(text)) !== null) tokens.add(m[0]);
  for (const tok of tokens) {
    const hit = findClosestFile(tok, cwd);
    if (hit) {
      return {
        wrongName: path.basename(tok),
        correctName: hit.correctName,
        suggestion: `检测到文件名疑似误写："${path.basename(tok)}" 在 ${cwd} 不存在；目录内最近似为 "${hit.correctName}"。请原样引用正确文件名，不要改写。`,
      };
    }
  }
  return null;
}

// Plan 步骤的 AI 助手系统提示：把自然语言步骤变成「用工具完成」的 agent 任务。
const PLAN_STEP_SYSTEM_PROMPT = `你正在执行一个自动化计划（Plan）中的某一个步骤。你拥有与「AI 助手」完全相同的工具能力（执行终端命令、读写文件、搜索代码等）。
要求：
1. 聚焦完成「步骤目标」，不要做与目标无关的事。
2. 优先用工具（exec_terminal / write_file / read_file 等）真实完成工作，而不是只描述方案。
3. 严格遵守给定的 scope_paths（仅可在白名单路径内操作）与 forbidden（禁止执行的命令/模式）；越界或命中黑名单会导致步骤失败。
4. 完成后，用简体中文一句话说明你做了什么、结果如何。不要输出多余的前言或总结。
5. 若某操作已执行失败，不要机械地重试完全相同的命令；重试必须更换参数或思路，并明确说明与上次尝试的差异。前序步骤的失败经验已包含在当前上下文（跨步继承）中，应从中学习、避免重复踩坑。
6. 文件名与专有词是不可变字符串：引用目录中真实存在的文件时，必须原样 copy 其文件名（含中文、扩展名、大小写），严禁音近/形近/语义改写（例如任务里的"渲染"相关文件绝不可写成"污染"）。若不确定文件名，先用工具列出目录再引用，不要凭记忆编造。`;

// ── 工具 ──
// ── 结果解析 / 失败分类（阶段 1 拆分，见 plan-result.js）──
const {
  parseVerifyFromSummary,
  
  classifyFailure,
  buildFailureContext,
  pickErrorLines,
  summarizeAttemptReason,
  planStepSig,
} = require('./plan-result');





// ── 单步工作流执行 + 轮询 ──

const POLL_MS = 1000;
// 单步执行超时：默认 10 分钟，env HESI_PLAN_STEP_TIMEOUT_MS 可调
// （复杂任务按复杂度动态调整；总时长由每步累计，无整体硬顶）。
const STEP_TIMEOUT_MS = (() => {
  const v = Number(process.env.HESI_PLAN_STEP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 10 * 60 * 1000;
})();





/**
 * 直执模式：对「命令型」步骤（action 是可执行 shell 命令）绕过 agentPool，
 * 直接用 child_process.execSync 执行，避免无 Agent 时整步 FAILED。
 *
 * 判定标准复用 isPossibleCommand()（已知命令名 / 含 shell 元字符）。
 * 通过 resolveShell() 自动选择最佳 shell（Windows 下优先 bash）。
 *
 * 多行命令（含裸换行但非 heredoc）会自动写入临时脚本执行，避免换行被当命令分隔符。
 *
 * @param {object} step  plan.steps[i]（含 action）
 * @param {string} [cwd] 工作目录
 * @returns {{ status: string, output: string }}
 */
/**
 * 直执模式：对「命令型」步骤（action 是可执行 shell 命令）绕过 agentPool，
 * 用 child_process.spawn 异步执行，并增量把 stdout/stderr 通过 onChunk 推流，
 * 支持 shouldAbort()/AbortSignal 在用户断开时立即杀掉子进程（决策③真流式 + 决策①取消生效）。
 *
 * 判定标准复用 isPossibleCommand()；通过 resolveShell() 自动选择最佳 shell。
 * 多行命令（含裸换行但非 heredoc）自动写入临时脚本执行。
 *
 * @param {object} step  plan.steps[i]（含 action）
 * @param {string} [cwd] 工作目录
 * @param {object} [opts]
 * @param {Function} [opts.onChunk]   (chunk: string, stream: 'stdout'|'stderr') => void  增量输出
 * @param {Function} [opts.shouldAbort] () => boolean  用户中止轮询
 * @param {AbortSignal} [opts.signal]  中止信号
 * @returns {Promise<{status: string, output: string}>}
 */
async function execStepDirectly(step, cwd, opts = {}) {
  const { onChunk, shouldAbort, signal } = opts;
  const action = String(step.action || '').trim();
  if (!action) return { status: 'error', output: '步骤 action 为空' };
  // 占位符步骤 → 返回 error（LLM 未能生成有效内容，不应静默通过）
  if (step.type === 'skip' || step._isPlaceholder) {
    log.debug('[execStepDirectly] 占位符步骤（LLM 输出为空）:', (step.goal || '').slice(0, 60));
    return {
      status: 'error',
      output: `⚠️ LLM 未能为此步骤生成可执行内容（goal/action 均为占位符「${step.goal || '?'}」）。` +
        `这通常意味着模型输出不稳定或 API 配置有误。请检查模型设置后重试，或尝试切换更强大的模型。`,
    };
  }
  try {
    const { spawn, execSync, execFileSync } = require('child_process');
    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const { shell, isWsl } = resolveShell();
    const effectiveCwd = cwd || process.cwd();

    // ── 构建执行选项（含 WSL 路径转换）──
    const baseOpts = {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: STEP_TIMEOUT_MS,
    };
    const execOpts = { ...baseOpts, cwd: effectiveCwd };

    // PATH 丰富：确保 shell 自身的 bin 目录在 PATH 中
    if (shell !== 'cmd.exe' && (shell.includes('/') || shell.includes('\\'))) {
      const enrichedEnv = { ...process.env };
      const shellDir = path.dirname(shell);
      const shellParent = path.dirname(shellDir);
      const shellRoot = path.dirname(shellParent);
      const extraPaths = [shellDir];
      const candidates = [
        path.join(shellRoot, 'mingw64', 'bin'),
        path.join(shellRoot, 'mingw32', 'bin'),
        path.join(shellRoot, 'bin'),
      ];
      for (const c of candidates) {
        if (!extraPaths.includes(c) && fs.existsSync(c)) extraPaths.push(c);
      }
      const currentPath = enrichedEnv.PATH || '';
      const existing = new Set(currentPath.split(';').map((p) => p.toLowerCase().replace(/\\/g, '/')));
      const toAdd = extraPaths.filter((p) => !existing.has(p.toLowerCase().replace(/\\/g, '/')));
      if (toAdd.length > 0) {
        enrichedEnv.PATH = `${toAdd.join(';')};${currentPath}`;
        execOpts.env = enrichedEnv;
        log.debug('[execStepDirectly] PATH 已丰富 (+', toAdd.length, '个目录):', toAdd.join(', '));
      }
    }

    if (isWsl) {
      const wslCwd = maybeConvertToWslPath(shell, effectiveCwd);
      if (wslCwd !== effectiveCwd) {
        execOpts.cwd = wslCwd;
        log.debug('[execStepDirectly] WSL cwd 转换:', effectiveCwd, '→', wslCwd);
      }
    }
    log.debug('[execStepDirectly]', JSON.stringify({
      shell, isWsl, cwd: effectiveCwd, actionPreview: action.slice(0, 200),
      actionLength: action.length, hasNewline: action.includes('\n'),
      isMultiline: action.includes('\n'), execViaTempScript: action.includes('\n'),
    }));

    // ── spawn 执行器（异步 + 增量 + 中止）──
    const runSpawn = (cmd, args, spawnOpts) => new Promise((resolve) => {
      if (shouldAbort && shouldAbort()) { resolve({ code: null, killed: true, output: '' }); return; }
      // backgroundGraceMs：后台启动命令（node xxx &> log &）的宽限——主 shell 退出后
      // 后台孙进程仍持有管道时 close 永不触发；宽限到点视为「启动成功」放养进程。
      const { backgroundGraceMs = 0, ...restOpts } = spawnOpts || {};
      let child;
      let manuallyKilled = false;
      try {
        child = spawn(cmd, args, { ...restOpts, timeout: STEP_TIMEOUT_MS });
      } catch (spawnErr) {
        resolve({ code: null, killed: false, error: spawnErr.message, output: '' });
        return;
      }
      const acc = { out: '', err: '' };
      const onData = (buf, stream) => {
        const s = decodeCommandOutput(buf);
        if (stream === 'stdout') acc.out += s; else acc.err += s;
        if (onChunk) { try { onChunk(s, stream); } catch { /* 忽略渲染层异常 */ } }
      };
      if (child.stdout) child.stdout.on('data', (d) => onData(d, 'stdout'));
      if (child.stderr) child.stderr.on('data', (d) => onData(d, 'stderr'));
      child.on('error', (e) => { acc.err += `\n[spawn error] ${e.message}`; });
      // 进程树强杀（Windows: taskkill /T；POSIX: 负 pid 杀进程组）
      const killTree = (pid) => {
        try {
          if (process.platform === 'win32') {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
          } else {
            try { process.kill(-pid, 'SIGKILL'); } catch { if (child) child.kill('SIGKILL'); }
          }
        } catch { /* 进程可能已退出 */ }
      };
      const watch = setInterval(() => {
        if (shouldAbort && shouldAbort() && child && !child.killed) {
          manuallyKilled = true;
          killTree(child.pid);
        }
      }, 200);
      let onAbort = null;
      if (signal && typeof signal.addEventListener === 'function') {
        onAbort = () => {
          manuallyKilled = true;
          if (child && !child.killed) killTree(child.pid);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      let settled = false;
      // ⚠️ 兜底：spawn 的 timeout 只杀「直接子进程」——若命令内启动后台进程
      // （node server.js & 等）且孙进程持有 stdout/stderr 管道，close 事件永不触发，
      // 步骤会永久 running（维护者实测「跑不完」根因）。此处做 Promise 级竞速强制收尾。
      const forceMs = backgroundGraceMs || (STEP_TIMEOUT_MS + 3000);
      const forceTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearInterval(watch);
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
        if (backgroundGraceMs) {
          // 后台启动模式：shell 已退出但后台进程持有管道 → 视为启动成功，放养进程
          if (child && !child.killed) { try { child.unref(); } catch { /* ignore */ } }
          resolve({ code: 0, background: true, killed: false, timedOut: false, output: `${acc.out}${acc.err ? `\n${acc.err}` : ''}`.slice(0, 5000) });
        } else {
          if (child && !child.killed) killTree(child.pid);
          resolve({ code: null, killed: true, timedOut: true, output: `${acc.out}${acc.err ? `\n${acc.err}` : ''}`.slice(0, 5000) });
        }
      }, forceMs);
      child.on('close', (code, sig) => {
        if (settled) return;
        settled = true;
        clearInterval(watch);
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
        clearTimeout(forceTimer);
        // spawn timeout 默认发 SIGTERM（killed=true, 非手动）；abort 用 SIGKILL（manuallyKilled）
        const killed = manuallyKilled || sig === 'SIGKILL';
        const timedOut = !manuallyKilled && sig === 'SIGTERM';
        const output = `${acc.out}${acc.err ? `\n${acc.err}` : ''}`.slice(0, 5000);
        resolve({ code, killed, timedOut, output });
      });
    });

    // 安全读取临时脚本内容（失败时回传）；finally 才 unlink，catch 时仍可读
    const safeReadTmpScript = (f) => { try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };

    // 把 spawn 结果（非 0 退出）转成与旧 execSync catch 一致的失败对象
    const buildExecError = (code, output, { isMultiline, tmpFile }) => {
      const failedScript = isMultiline ? safeReadTmpScript(tmpFile) : '';
      return {
        status: 'error',
        output: [
          `命令执行失败（exit code ${code ?? '?'}，shell=${shell}${isMultiline ? ', via-temp-script' : ''}）`,
          `cwd: ${effectiveCwd}`,
          `命令: ${action.slice(0, 300)}`,
          output ? `输出:\n${output.slice(0, 2000)}` : null,
          failedScript ? `脚本内容:\n${failedScript.slice(0, 3000)}` : null,
        ].filter(Boolean).join('\n'),
      };
    };

    const isMultiline = action.includes('\n');
    let tmpFile = null;
    let out;

    // ── MSYS 风格路径 → Windows 绝对路径（Node fs 不认 /tmp、/c/ 前缀）──
    // 例：/tmp/foo → %TEMP%/foo（MSYS /tmp = Windows TEMP，已验证与服务 TMP 一致）；
    //     /c/foo → C:\foo；其他 /xxx 保持原样（相对路径由 path.resolve 处理）。
    const msysToWinPath = (p) => {
      const s = String(p || '').trim();
      if (!s) return s;
      if (s === '/tmp' || s.startsWith('/tmp/')) {
        return path.join(os.tmpdir(), s.slice(4).replace(/^[/\\]+/, ''));
      }
      const m = s.match(/^\/([a-zA-Z])\/(.*)$/);
      if (m) return path.join(`${m[1].toUpperCase()}:\\`, m[2].replace(/\//g, '\\'));
      return s;
    };

    // ── heredoc 文件写入：Node.js 原生 fs（绕过 cat 依赖，同旧逻辑）──
    const heredocWriteMatch = action.match(
      /^cat\s+>\s*['"]?([^'"\s]+)['"]?\s*<<\s*['"]?(\w+)['"]?\s*([\s\S]*?)\s*\2\s*$/
    );
    if (heredocWriteMatch) {
      const heredocTarget = heredocWriteMatch[1].trim();
      const heredocContent = heredocWriteMatch[3];
      if (heredocTarget && !heredocTarget.startsWith('/dev/') && heredocTarget !== 'NUL') {
        const targetFullPath = path.resolve(effectiveCwd, msysToWinPath(heredocTarget));
        const targetDir = path.dirname(targetFullPath);
        log.debug('[execStepDirectly] heredoc 文件写入（Node.js 原生）:', heredocTarget);
        try {
          fs.mkdirSync(targetDir, { recursive: true });
          fs.writeFileSync(targetFullPath, heredocContent, 'utf8');
          const size = Buffer.byteLength(heredocContent, 'utf8');
          log.debug('[execStepDirectly] 文件写入成功:', heredocTarget, `(${size} bytes)`);
          return { status: 'done', output: `已写入 ${heredocTarget}（${size} bytes）` };
        } catch (writeErr) {
          log.warn('[execStepDirectly] Node.js 文件写入失败，回退到 shell 执行:', writeErr.message);
        }
      }
    }

    // ── 文件写入预检：自动创建目标文件的父目录（同旧逻辑）──
    const fileWriteMatch = action.match(/(?:cat|echo|tee|cp|mv)\s+(?:['"]?[^>'"`\s]+['"]?\s*)*(?:>|>>)\s*['"]?([^'"\s]+)['"]?/i)
      || action.match(/cat\s+['"]?([^'"\s]+)['"]?\s*<<\s*/i);
    if (fileWriteMatch && fileWriteMatch[1]) {
      let targetPath = fileWriteMatch[1].trim();
      targetPath = targetPath.split(/\s/)[0];
      if (targetPath && !targetPath.startsWith('/dev/') && targetPath !== 'NUL') {
        const targetFullPath = path.resolve(effectiveCwd, msysToWinPath(targetPath));
        const targetDir = path.dirname(targetFullPath);
        if (!fs.existsSync(targetDir)) {
          log.debug('[execStepDirectly] 自动创建父目录:', targetDir, '(目标文件:', targetPath, ')');
          try {
            fs.mkdirSync(targetDir, { recursive: true });
            log.debug('[execStepDirectly] 父目录创建成功');
          } catch (mkdirErr) {
            log.warn('[execStepDirectly] 父目录创建失败（继续执行原命令）:', mkdirErr.message);
          }
        }
      }
    }

    try {
      if (isMultiline) {
        if (shell === 'cmd.exe') {
          // 无 bash 可用 → PowerShell 执行 .ps1
          tmpFile = path.join(os.tmpdir(), `hesi-step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.ps1`);
          fs.writeFileSync(tmpFile, action, 'utf8');
          log.debug('[execStepDirectly] 多行命令已写入 PowerShell 临时脚本:', tmpFile);
          const r = await runSpawn('powershell.exe', [
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpFile,
          ], execOpts);
          if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
          if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
          out = r.output;
        } else if (isWsl) {
          tmpFile = path.join(os.tmpdir(), `hesi-step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`);
          // Plan E：多行临时脚本启用 set -e（与单行一致），避免中间命令失败被掩盖
          fs.writeFileSync(tmpFile, `set -e\n${action}`, 'utf8');
          const wslScript = maybeConvertToWslPath(shell, tmpFile);
          // WSL 语法预检（同真实 bash 分支）
          try {
            execSync('cmd.exe', ['/c', 'bash', '-n', wslScript], { ...execOpts, stdio: ['ignore', 'ignore', 'pipe'] });
          } catch (syntaxErr) {
            const scriptContent = safeReadTmpScript(tmpFile);
            return {
              status: 'error',
              output: [
                `Shell 脚本语法预检失败（WSL bash -n）：${String(syntaxErr.stderr || syntaxErr.message).trim().slice(0, 500)}`,
                `脚本路径: ${tmpFile}`,
                `脚本内容:\n${scriptContent.slice(0, 3000)}`,
                `建议：检查单引号/双引号与 heredoc 定界符是否配对闭合。`,
              ].join('\n'),
            };
          }
          log.debug('[execStepDirectly] WSL 多行临时脚本:', tmpFile, '→', wslScript);
          const r = await runSpawn('cmd.exe', ['/c', 'bash', wslScript], execOpts);
          if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
          if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
          out = r.output;
        } else {
          // 真实 Git Bash / MSYS2 等：直接 spawn 临时脚本
          tmpFile = path.join(os.tmpdir(), `hesi-step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`);
          // Plan E：多行临时脚本启用 set -e（与单行 `set -e; ${action}` 一致），
          // 避免中间命令失败（如 chmod 127）被后续成功命令掩盖 → 步骤误判完成
          fs.writeFileSync(tmpFile, `set -e\n${action}`, 'utf8');
          log.debug('[execStepDirectly] 多行命令已写入临时脚本:', tmpFile);
          try {
            execFileSync(shell, ['-n', tmpFile], { ...execOpts, stdio: ['ignore', 'ignore', 'pipe'] });
          } catch (syntaxErr) {
            const scriptContent = safeReadTmpScript(tmpFile);
            return {
              status: 'error',
              output: [
                `Shell 脚本语法预检失败（${shell} -n）：${String(syntaxErr.stderr || syntaxErr.message).trim().slice(0, 500)}`,
                `脚本路径: ${tmpFile}`,
                `脚本内容:\n${scriptContent.slice(0, 3000)}`,
                `建议：检查单引号/双引号与 heredoc 定界符是否配对闭合。`,
              ].join('\n'),
            };
          }
          log.debug('[execStepDirectly] 执行方式: spawn(', shell, ',', tmpFile, ')');
          const r = await runSpawn(shell, [tmpFile], execOpts);
          if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
          if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
          out = r.output;
        }
      } else {
        // 单行命令直执
        if (shell === 'cmd.exe') {
          const finalAction = rewriteForWindows(action, shell);
          const r = await runSpawn(finalAction, [], { ...execOpts, shell: 'cmd.exe' });
          if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
          if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
          out = r.output;
        } else if (isWsl) {
          tmpFile = path.join(os.tmpdir(), `hesi-step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`);
          // Plan E：单行临时脚本同样启用 set -e（WSL 分支经 bash 执行）
          fs.writeFileSync(tmpFile, `set -e\n${action}\n`, 'utf8');
          const wslScript = maybeConvertToWslPath(shell, tmpFile);
          log.debug('[execStepDirectly] WSL 单行→临时脚本:', tmpFile, '→', wslScript);
          const r = await runSpawn('cmd.exe', ['/c', 'bash', wslScript], execOpts);
          if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
          if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
          if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
          out = r.output;
        } else {
          // 真实 bash/sh：正常 spawn（shell 选项走 set -e）
          // 后台启动命令（node xxx &> log & 等）→ backgroundGraceMs 宽限：主 shell 退出后
          // 后台孙进程持有管道导致 close 永不触发，宽限到点视为启动成功放养（根治「跑不完」）
          const isBg = isBackgroundStart(action);
          if (isBg) log.debug('[execStepDirectly] 后台启动命令 → backgroundGraceMs 宽限模式');
          const r = await runSpawn(`set -e; ${action}`, [], { ...execOpts, shell, backgroundGraceMs: isBg ? 15000 : 0 });
          if (r.background) {
            // 后台启动成功（进程放养中），步骤视为完成
            out = r.output || '后台进程已启动（detached 放养，输出重定向到命令指定位置）';
          } else {
            if (r.timedOut) return { status: 'error', output: `命令执行超时（超过 ${STEP_TIMEOUT_MS}ms）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
            if (r.killed) return { status: 'aborted', output: `执行已被取消（用户断开）\n命令: ${action.slice(0, 200)}\n${r.output.slice(0, 1000)}` };
            if (r.error) return { status: 'error', output: `命令启动失败: ${r.error}` };
            if (r.code !== 0) return buildExecError(r.code, r.output, { isMultiline, tmpFile });
            out = r.output;
          }
        }
      }
    } finally {
      // 清理临时脚本
      if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch { /* ignore */ } }
    }
    return { status: 'done', output: String(out).slice(0, 5000) };
  } catch (e) {
    return { status: 'error', output: `直执异常: ${e.message}`, stack: e.stack || null };
  }
}




async function runSingleTask(wf, task) {
  let startJson;
  try {
    startJson = JSON.parse(await wf.start(`plan-step-${task.id}`, [task], { maxConcurrency: 1 }));
  } catch (e) {
    return { status: 'error', output: `workflow start 异常: ${e.message}`, stack: e.stack || null };
  }
  if (!startJson.ok) return { status: 'error', output: startJson.error || 'start failed' };
  const wfId = startJson.workflowId;
  const t0 = Date.now();
  while (Date.now() - t0 < STEP_TIMEOUT_MS) {
    let st;
    try {
      st = JSON.parse(await wf.status(wfId));
    } catch (e) {
      return { status: 'error', output: `workflow status 异常: ${e.message}` };
    }
    if (!st.ok) return { status: 'error', output: st.error || 'status failed' };
    const t = (st.tasks || []).find((x) => x.id === task.id);
    if (t && ['completed', 'failed', 'skipped'].includes(t.status)) {
      return { status: t.status, output: t.output || '', error: t.error || '' };
    }
    await new Promise((r) => { setTimeout(r, POLL_MS); });
  }
  return { status: 'timeout', output: '' };
}

/**
 * 轨道 B（Agent 型步骤）：复用 AI 助手已调好的 LLM 工具环执行。
 * 不重新实现流式/工具调用——直接调 nonStreamingChat（QCLI_TOOLS + executeToolCall
 * + 3min 熔断 + pruneToolContext），仅剔除 agent_* 委派工具避免递归回外部 agent。
 *
 * @param {object} task   planToWorkflowTasks 产出的 task
 * @param {object} step   plan.steps[i]
 * @param {object} plan   原始 plan（取 scope_paths/forbidden 作约束提示）
 * @param {object} runtime { apiKey, provider, baseUrl, model }
 * @param {{ broadcastFn?: Function, sessionId?: string }} [extra]
 * @returns {Promise<{ status: string, output: string }>}
 */
// ── 验收执行（机器可验证闭环） ──
// 注：Track B 单步 ChatLLM 执行器 runStepViaChatLLM 已抽到 routes/ai-tools/run-step-chatllm.js
// （P4 做减法），本文件通过顶部 `require('./run-step-chatllm')` 取回并保持导出契约不变。

// ── P0-1：验收 / DoD 命令的异步执行器 ──
// 原来 runAcceptance / runDodVerification 用 execFileSync 同步执行验收命令：
// 命令跑完前**整个事件循环冻结**——一条慢验收（npm test、集成脚本、构建）
// 足以让 Hesi 停止响应所有请求（SSE 心跳断、WS ping 超时、其他用户对话卡死）。
// 且 execFileSync 这两处未设 timeout，挂起命令可无限期占用主线程。
// 改为 spawn + Promise：不阻塞事件循环，并补上超时强杀兜底（Windows 走
// taskkill /T 杀进程树，避免孙进程残留）。
// 约定：本函数**不抛异常**，统一返回 { code, stdout, stderr, timedOut, error }，
// 由调用方按各自语义判定通过与否。
const VERIFY_TIMEOUT_MS = Number(process.env.HESI_VERIFY_TIMEOUT_MS) || 5 * 60 * 1000;

function execCapture(cmd, args, opts = {}) {
  const { timeout = VERIFY_TIMEOUT_MS, ...rest } = opts;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { ...rest, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, error: e.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let spawnError = '';
    let settled = false;
    let timer = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(payload);
    };
    if (child.stdout) child.stdout.on('data', (d) => { stdout += decodeCommandOutput(d); });
    if (child.stderr) child.stderr.on('data', (d) => { stderr += decodeCommandOutput(d); });
    child.on('error', (e) => { spawnError = e.message; });
    timer = setTimeout(() => {
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          child.kill('SIGKILL');
        }
      } catch { /* 进程可能已退出 */ }
      finish({ code: null, stdout, stderr, timedOut: true, error: `执行超时（超过 ${timeout}ms）` });
    }, timeout);
    child.on('close', (code) => {
      finish({
        code,
        stdout,
        stderr,
        timedOut: false,
        error: spawnError || (code === 0 ? '' : `命令退出码 ${code}`),
      });
    });
  });
}

/**
 * 跑 plan.acceptance 里的机器可验证项，返回通过情况。
 * command/script 走 child_process；http 走原生 fetch（node18+）。
 * @param {object} plan
 * @param {{ cwd?: string }} [opts]
 */
function runAcceptance(plan, opts = {}) {
  const acc = Array.isArray(plan && plan.acceptance) ? plan.acceptance : [];
  const cwd = opts.cwd || process.cwd();
  const results = acc.map(async (a) => {
    const base = { id: a.id || '?', kind: a.kind, command: a.command || a.expect || '' };
    if ((a.kind === 'command' || a.kind === 'script') && typeof opts.securityCheck === 'function') {
      if (!opts.securityCheck(a.command)) {
        return { ...base, pass: false, error: '被运行时策略拦截（HESI_PLAN_RUNTIME_INTERCEPT）', blocked: true };
      }
    }
    try {
      if (a.kind === 'command' || a.kind === 'script') {
        const { shell: accShell } = resolveShell();
        const isCmd = accShell === 'cmd.exe';
        const finalCmd = isCmd ? rewriteForWindows(a.command, accShell) : a.command;

        // PATH 丰富（与 execStepDirectly 一致）
        const accOpts = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
        if (!isCmd && (accShell.includes('/') || accShell.includes('\\'))) {
          const fs2 = require('fs');
          const path2 = require('path');
          const shellDir = path2.dirname(accShell);
          const shellParent = path2.dirname(shellDir);
          const shellRoot = path2.dirname(shellParent);
          const extraPaths = [shellDir];
          [path2.join(shellRoot, 'mingw64', 'bin'), path2.join(shellRoot, 'bin')].forEach(c => {
            if (fs2.existsSync(c) && !extraPaths.includes(c)) extraPaths.push(c);
          });
          const existing = new Set((process.env.PATH || '').split(';').map(p => p.toLowerCase().replace(/\\/g, '/')));
          const toAdd = extraPaths.filter(p => !existing.has(p.toLowerCase().replace(/\\/g, '/')));
          if (toAdd.length > 0) {
            accOpts.env = { ...process.env, PATH: `${toAdd.join(';')  };${  process.env.PATH || ''}` };
          }
        }

        // P0-1：异步执行（原 execFileSync 会冻结事件循环直到验收命令跑完）
        const r = await execCapture(isCmd ? 'cmd.exe' : accShell, isCmd ? ['/c', finalCmd] : ['-c', finalCmd], accOpts);
        if (r.code !== 0) {
          // 与旧 execFileSync 抛错→外层 catch 的语义一致（pass:false），
          // 但额外回传 stdout/stderr，便于 Executor 按输出定位失败原因。
          return {
            ...base,
            pass: false,
            error: r.error || `命令退出码 ${r.code}`,
            output: `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.slice(0, 500),
          };
        }
        const out = r.stdout;
        const pass = !a.expect || out.includes(a.expect);
        return { ...base, pass, output: String(out).slice(0, 500) };
      }
      if (a.kind === 'http') {
        // 简易 GET + expect 命中（AbortController 做超时）。
        // 批次B-4（审查v4 #9）：http 验收 URL 过 validateUrl（默认 blockInternal）——
        // LLM 生成的验收 URL 不得打内网/云元数据端点（SSRF）。
        const url = String(a.command || '').trim();
        const v = validateUrl(url, { blockInternal: true });
        if (!v.valid) return { ...base, pass: false, error: `http 验收 URL 被防护拒绝: ${v.error}` };
        if (!/^https?:\/\//.test(url)) return { ...base, pass: false, error: 'http 验收需合法 URL' };
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 10000);
          const res = await fetch(url, { signal: controller.signal });
          const body = await res.text();
          clearTimeout(timer);
          const pass = res.ok && (!a.expect || body.includes(a.expect));
          return { ...base, pass, output: body.slice(0, 500) };
        } catch (e) {
          return { ...base, pass: false, error: e.message };
        }
      }
      if (a.kind === 'manual') {
        // 人工验收无法自动判定 → 默认通过（用户可在 UI 上手动确认/拒绝）
        return { ...base, pass: true, output: `(人工验收: ${a.description || a.command || '待确认'})`, manual: true };
      }
      // 兜底：未知 kind（含 undefined/null/空）→ 视为 manual 默认通过
      // LLM 常遗漏 kind 字段，sanitizePlan 应已修复，但运行时再兜底一次
      log.warn(`[runAcceptance] 未知 kind="${a.kind}"，按 manual 处理: ${a.description || a.command || '?'}`);
      return { ...base, pass: true, output: `(人工验收: ${a.description || a.command || '待确认'})`, manual: true };
    } catch (e) {
      return { ...base, pass: false, error: e.message };
    }
  });
  // 同步/异步归一
  return Promise.all(results).then((rs) => {
    // 空验收列表 → 视为全部通过（无验收项不构成失败理由）
    const allPass = rs.length === 0 || rs.every((r) => r.pass);
    return { results: rs, allPass };
  });
}

// ── P2：DoD（Definition of Done）盲审补充判定 ──
// plan.dod 存在时对每项做二值判定：
//   - functional / quality：执行 check 命令取原始输出（与 runAcceptance 同 shell 解析）
//   - semantic：evidence 路径必须真实存在（fs 检查），否则判缺失
// 产出 delta list（可机读缺失清单），供 Executor 按单修；有缺失 → 验收不过。
async function runDodVerification(plan, cwd) {
  const dod = Array.isArray(plan && plan.dod) ? plan.dod : [];
  if (dod.length === 0) return null;
  const outputs = new Map();
  // P0-1：改 for…of 顺序 await（原 map + execFileSync 会冻结事件循环）。
  // 保持顺序执行而非 Promise.all：DoD 检查命令常有副作用（构建产物、端口占用），
  // 并发会互相踩踏，与原同步语义保持一致。
  const normalized = [];
  for (const d of dod) {
    const copy = { ...d };
    const key = copy.id || copy.check || copy.question || '';
    if ((copy.type === 'functional' || copy.type === 'quality') && copy.check) {
      // 执行检查命令（真实输出，与 runAcceptance 同款 shell）
      const { shell } = resolveShell();
      const isCmd = shell === 'cmd.exe';
      const r = await execCapture(isCmd ? 'cmd.exe' : shell, isCmd ? ['/c', copy.check] : ['-c', copy.check], { cwd });
      // 非零退出也保留 stdout，由 Verifier 判定兜底（与旧 catch 分支一致）
      outputs.set(key, String(r.stdout || ''));
    } else if (copy.type === 'semantic' && copy.evidence) {
      // semantic：evidence 是断言路径（如 tests/auth.spec.ts:42），取路径部分检查存在性
      const ev = String(copy.evidence);
      const p = ev.split(':')[0].trim();
      copy.evidence = (p && fs.existsSync(path.resolve(cwd, p))) ? ev : null; // 不存在 → null → Verifier 判缺失
    } else {
      outputs.set(key, '');
    }
    normalized.push(copy);
  }
  // 扁平 dod 包成单 item 交给 Verifier
  const item = { id: '__dod__', name: 'DoD', dod: normalized };
  const r = verifyItem(item, { outputs, artifacts: [] });
  return { delta: deltaList([r]), pass: r.pass };
}

// ── 反思残差（#36） ──

/**
 * 根据逐步结果与验收，判定闭环状态。
 * @returns {{ status: 'done'|'partial'|'diverged', reason?: string, stepsDone: number, stepsTotal: number, acceptancePassRate: number|null, budget?: object }}
 */
function reflectPlan(plan, stepResults, budget, acceptance, opts) {
  const total = stepResults.length;
  const done = stepResults.filter((s) => s.status === 'done').length;
  const blocked = stepResults.filter((s) => s.status === 'blocked');
  const fatal = stepResults.filter((s) =>
    ['loop', 'budget', 'timeout', 'rejected'].includes(s.status)
  );
  const diverged =
    blocked.some((b) => b.needsAcceptance) || fatal.length > 0;

  let status;
  let reason;
  if (total === 0) {
    status = 'rejected';
    reason = '无步骤被执行（plan 为空或被闸门拒收）';
  } else if (diverged) {
    status = 'diverged';
    reason = fatal.length
      ? `执行异常需人工干预: ${fatal[0].reason || fatal[0].status}`
      : '存在需人工补充 acceptance 的 checkpoint 断点';
  } else if (done === total) {
    status = 'done';
  } else {
    status = 'partial';
    reason = `部分步骤未完成（done=${done}/${total}）`;
  }

  let acceptancePassRate = null;
  if (acceptance) {
    const n = acceptance.results.length;
    acceptancePassRate = n ? acceptance.results.filter((r) => r.pass).length / n : null;
    // 验收结果仅作为信息展示，不阻塞最终状态
    // （LLM 生成的验收命令常依赖用户环境不一定有的工具如 tsc，
    //   真实失败不应将 done 降级为 partial）
    // 若需严格验收模式，可通过 opts.strictAcceptance 开启
    if (opts && opts.strictAcceptance && status === 'done' && !acceptance.allPass) {
      status = 'partial';
      reason = '步骤全部完成，但机器验收未全部通过（严格模式）';
    }
    // P2：确定性判定（DoD 盲审 / 探索型收敛）失败 → 强制 partial（不依赖 strictAcceptance）
    const deterministicFail = (acceptance.results || []).some((r) =>
      (r.id === '__dod__' || r.id === '__exploration__') && r.pass !== true);
    if (deterministicFail && status === 'done') {
      status = 'partial';
      reason = '步骤完成，但 DoD 盲审/探索型收敛未通过';
    }
  }

  const out = { status, reason, stepsDone: done, stepsTotal: total, acceptancePassRate };
  if (budget) out.budget = { rounds: budget.rounds, tokens: budget.tokens };
  return out;
}

// ── 主入口 ──

/**
 * 执行一个通过合约的 plan。
 * @param {object} plan
 * @param {object} opts
 * @param {string} [opts.cwd]                 git 仓库根（无则降级为无快照执行）
 * @param {Function} [opts.roundtableFn]      async ({question,transcript,rounds}) => ({kind,command,expect}|null)
 * @param {object} [opts.workflowManager]     workflow-manager 实例（start/status）
 * @param {object} [opts.budget]              覆盖 plan.budget（测试注入）
 * @param {boolean} [opts.dryRun]             不真正跑 workflow（仅校验/快照演示）
 * @param {boolean} [opts.runAcceptance]      结束后跑验收（默认 true；dryRun 时强制 false）
 * @param {Function} [opts.onStep]            async (ev) => {} 逐步事件（UI 流式）
 * @param {Function} [opts.shouldAbort]       () => boolean 人工中止
 * @param {string} [opts.execId]              执行实例 ID（审批闸关联用）
 * @param {Function} [opts.requestApproval]   async (req)=>boolean 审批闸：暂停等待人工决议（true=通过 / false=驳回）
 * @param {string} [opts.executorAgentId]     步骤默认执行方：'ai'（默认，复用 AI 助手 LLM 工具环）或外部 CLI agent id（走旧 agentPool 回退）。每步可用 step.agentId 覆盖。
 * @param {object} [opts.permissions]         个性化「权限设置」下钻：
 *        { mode?: 'ask'|'auto'|'strict', autoReview?: boolean, fullAuto?: boolean }
 *        - autoReview=false → 跳过 gatePlan 可验证性闸门（危险，默认开启）
 *        - fullAuto=true     → 置 plan.allow_external=true（开启外部副作用，Phase 1 运行时拦截消费）
 *        - mode 当前仅落库，chat Agent HITL 留 Phase 1
 * @returns {Promise<{ ok: boolean, status: string, branch: string|null, steps: object[], reflection: object }>}
 */
/**
 * M4/C1 失败分类 / C2 失败上下文 / C4 无进展早停签名 / C5 一句话失败摘要：
 * 已随阶段 1 拆分至 plan-result.js（本文件 require + re-export，见文件头）。
 */
async function runPlan(plan, opts = {}) {
  const cwd = opts.cwd;
  // 文件名鲁棒性（阶段1）：跨步持久的真实文件名锁定集合，贯穿 runOneAttempt→runStepViaChatLLM
  const lockedTerms = new Set();
  const wf = opts.workflowManager;
  const roundtableFn = opts.roundtableFn;
  const onStep = typeof opts.onStep === 'function' ? opts.onStep : () => {};
  const dryRun = !!opts.dryRun;
  const runAcc = opts.runAcceptance !== false && !dryRun;

  // P4：自动将「运行目录(它所在目录)」+「工作区目录(git 仓库根)」纳入 scope_paths 白名单。
  // 设计原则：白名单应覆盖 Plan 实际运行的实例目录与其项目工作区目录，独立于具体盘符/路径；
  // 不写死 H:/Hesi。Plan 本来就跑在工作区内，追加这两类目录既不削弱沙箱，又避免在
  // 副本/其他盘（如 F:/Hesi-0.8.3）测试时被「路径越界」误拦。跨盘测试副本还可用
  // 环境变量 HESI_PLAN_SCOPE_EXTRA 追加额外白名单目录。
  mergeCwdIntoScope(plan, cwd);

  // P2 断点续跑：开跑即落计划快照。
  // writePlanSummary 只在收尾时写 plan.json，而真正需要续跑的场景（进程被杀 /
  // 断电 / 崩溃）恰恰跑不到收尾 —— 那时盘上只有 state 没有 plan，续不了。
  writePlanSnapshot(opts.execId || null, plan);

  // 个性化权限下钻（来自 /api/plan/execute 的 body.permissions）
  const perms = opts.permissions || null;
  if (perms && perms.fullAuto) plan.allow_external = true; // 开启外部副作用（Phase 1 运行时拦截消费）
  const skipGate = !!(perms && perms.autoReview === false);
  // 三档权限中央解析（lib/permission-tier 单一事实源）：
  //  - mode 决定档位（default/deny/open；历史 ask/auto/strict 折叠到 default）
  //  - fullAuto 仅 = allow_external（**不**提档，避免存量用户无感失去审批保护）
  //  - fullAccess（请求级"完全访问"复选框）仅置 approval.skipNormal，敏感写入护栏不受影响
  //  - tierCfg 透传给 runOneAttempt，驱动 checkInterception / stepRequiresApproval / 敏感写入护栏
  const tierCfg = resolveTier(perms, { fullAccess: opts.fullAccess === true, baseDir: cwd, role: opts.role });

  // 决策①：可验证性闸门
  const gate = skipGate ? { ok: true } : gatePlan(plan);
  if (!gate.ok) {
    const ev = { status: 'rejected', reason: gate.reason, missing: gate.missing };
    await onStep(ev);
    return {
      ok: false,
      status: 'rejected',
      branch: null,
      missing: gate.missing,
      steps: [ev],
      reflection: reflectPlan(plan, [ev], null, null),
    };
  }

  // ── P0 终止机制：冻结 acceptance + 预算，创建确定性收敛判断器 ──
  // 原则：执行者不得自判完成、不得改写自己的验收标准。gatePlan 通过后把
  // acceptance hash 与预算副本冻结，修订产出若篡改 → ESCALATE。
  const runStartedAt = Date.now();
  const frozenAccHash = Array.isArray(plan.acceptance) && plan.acceptance.length
    ? crypto.createHash('sha256').update(JSON.stringify(plan.acceptance)).digest('hex')
    : null;
  const controller = new ReplanController({ accHash: frozenAccHash, budgetFrozen: plan.budget || opts.budget || null });
  let stopKind = null;   // 终止信号（STALL/OSCILL/DRIFT/ESCALATE/STALLED）
  let stopReason = '';   // 终止原因（供 SSE/报告展示）

  // ── ② 反思重规划环：熔断/diverged 时自动修订重跑，上限 maxRetries ──
  const maxRetries = Number.isFinite(Number(opts.maxRetries)) && opts.maxRetries >= 0 ? opts.maxRetries : 0;
  const plannerRuntime = opts.plannerRuntime || null;
  const reviseFn = typeof opts.revisePlanFn === 'function' ? opts.revisePlanFn : defaultRevisePlan;

  let currentPlan = plan;
  let lastBody = null;
  const attempts = [];
  let fatalReason = null;
  let noProgress = false;
  let lastPlanSig = null;
  let reviseFailed = false; // autoReplan 修订抛异常 → 终止且明确标记 rejected
  let reviseErrMsg = ''; // 修订异常原文，用于区分「LLM 超时」与「Plan 真的没救」
  let lastStallHint = null; // B2：最近一次 STALL 原因，作为换思路重试提示注入下一步
  // B2：STALL 降级重试的**硬性次数上限**（默认 1）。设 0 即恢复「STALL 立即终止」旧行为。
  // 有上限才不违背「无进展早停防烧 token」的原始设计意图。
  let stallRetries = 0;
  const _stallMaxEnv = Number(process.env.HESI_PLAN_STALL_RETRY_MAX);
  const STALL_RETRY_MAX = Number.isFinite(_stallMaxEnv) && _stallMaxEnv >= 0 ? _stallMaxEnv : 1;
  // C6：同一 runPlan（同 execId）内，首次已审批的步骤在重试时复用审批结论，不再重复弹窗打扰。
  const runOpts = Object.assign({}, opts, { approvedSteps: new Set() });
  // P0-2：断点续跑——从 state.json 回放审批缓存
  if (typeof opts.initApprovedStepIds === 'function') {
    const cachedIds = opts.initApprovedStepIds();
    if (Array.isArray(cachedIds)) cachedIds.forEach((id) => runOpts.approvedSteps.add(id));
  }
  for (let attempt = 0; ; attempt++) {
    const body = await runOneAttempt(currentPlan, { cwd, wf, roundtableFn, onStep, dryRun, runAcc, skipGate, tierCfg, lockedTerms, opts: runOpts });
    lastBody = body;
    const st = body.reflection.status;
    // P1：diverged（需人工审批的 checkpoint / fatal 步骤异常）→ terminal，
    // 不再自动修订重跑（autoReplan 修不了「等人工介入」的场景）
    const terminal = st === 'done' || st === 'rejected' || st === 'diverged';
    const failureKind = terminal ? 'terminal' : classifyFailure(body);
    // C5：记录每轮轨迹（轮次 / 状态 / 失败原因），供前端「重试时间线」展示
    attempts.push({
      n: attempt + 1,
      planId: currentPlan.id,
      status: st,
      kind: failureKind,
      reason: terminal ? '' : summarizeAttemptReason(body).slice(0, 300),
      // C8 失败指纹：失败步骤的 {命令, 状态, 输出摘要} + 时间——落盘后重启可查失败历史
      failures: (body.results || []).filter((r) => ['failed', 'error', 'blocked', 'timeout', 'rejected'].includes(r.status))
        .map((r) => {
          const step = (currentPlan.steps || []).find((s) => s.id === r.id);
          return {
            id: r.id,
            status: r.status,
            action: (step && step.action || '').slice(0, 200),
            output: (r.output || '').slice(0, 200),
          };
        }),
      ts: Date.now(),
    });
    // C8：每轮把 attempts（含失败指纹）落盘到 state.json——重启后第一步读 state
    // 就知道「这条命令失败过几次、为什么」，不再从零重蹈失败路径
    if (opts && opts.execId) {
      try {
        const prev = readPlanState(opts.execId) || {};
        writePlanState(opts.execId, { ...prev, attempts: attempts.slice() });
      } catch { /* 落盘失败不影响主流程 */ }
    }
    if (terminal) break;
    // C1：致命性失败（权限/语法/逻辑）→ 重试无意义，直接失败（避免「假装修好」）
    if (failureKind === 'fatal') {
      fatalReason = '检测到致命性失败（权限不足 / 语法错误 / 逻辑错误），自动重试无意义，请手动修正 Plan';
      break;
    }
    if (attempt >= maxRetries) break;
    // P0：确定性收敛判定（零 LLM）——取代「仅靠 maxRetries + 单步签名」的兜底。
    // 每轮用「plan 签名 + 步骤状态序列（近似地面变化）+ 验收通过率」判定，
    // 检测 STALL（原地重复）/ OSCILL（A→B→A）/ DRIFT（计划漂移）/ ESCALATE（篡改或预算耗尽）。
    const verdict = controller.decide({
      planHash: planStepSig(currentPlan),
      gitDiff: JSON.stringify((lastBody.results || []).map((r) => `${r.id || r.stepId || '?'}:${r.status}`)),
      // 硬收敛用 reflectPlan 综合判定（steps + acceptance），而非 acceptancePassRate 单值——
      // 后者在「步骤失败但验收命令恰好通过」时误判 DONE（测试实证）。
      acceptanceAllPass: lastBody.reflection && lastBody.reflection.status === 'done',
      acceptanceResults: null,
      accHash: Array.isArray(currentPlan.acceptance) && currentPlan.acceptance.length
        ? crypto.createHash('sha256').update(JSON.stringify(currentPlan.acceptance)).digest('hex')
        : null,
      budget: currentPlan.budget || opts.budget,
      elapsedMs: Date.now() - runStartedAt,
    });
    let stallDowngraded = false;
    if (verdict.v !== 'CONTINUE') {
      // B2：STALL（原地重复）降级为「告警 + 有限次换思路重试」，不立刻停整 plan；
      // 把判定原因作为 retryHint 注入下一步执行提示，配合 B1 前序上下文与 B4 anti-loop 提示合力换思路。
      //
      // 「有限」是硬纪律：默认只给 1 次机会（HESI_PLAN_STALL_RETRY_MAX 可调，0 = 恢复旧行为立即停）。
      // 换思路后仍 STALL → 硬停。这样既让 anti-loop 提示有生效窗口，又保住「无进展早停防烧 token」
      // 的原始语义（绝不跑满 maxRetries 空转）。OSCILL/DRIFT/ESCALATE 仍为硬终止（更强信号）。
      if (verdict.v === 'STALL' && stallRetries < STALL_RETRY_MAX && attempt < maxRetries) {
        stallRetries += 1;
        stallDowngraded = true;
        lastStallHint = verdict.why || '原地重复（连续两轮状态相同）';
        log.warn(`[runPlan] STALL 降级重试 ${stallRetries}/${STALL_RETRY_MAX}：${lastStallHint}`);
        // LOOP 可观测性（P1/P2）广播约定（弊3·强耦合）：前端 Plan 控制台状态条与聊天徽标
        // 完全依赖这些 loop-status 广播驱动。若未来新增 LOOP 自愈类型（如新的降级/换路策略），
        // 必须在此同步补一条 loop-status 广播（自定义 phase 文案），否则该动作在用户侧"沉默"
        // —— 不会被任何状态条/徽标呈现。维持此处与前端 phase 分支的一致性由开发纪律保证。
        if (typeof opts.broadcastFn === 'function') {
          opts.broadcastFn({
            type: 'loop-status',
            phase: 'stall-degrade',
            attempt: attempt + 1,
            stallRetries,
            maxStall: STALL_RETRY_MAX,
            degraded: true,
            text: `🔁 STALL 降级重试 ${stallRetries}/${STALL_RETRY_MAX} · 换思路重试`,
          });
        }
      } else {
        stopKind = verdict.v;
        stopReason = verdict.why || '';
        break;
      }
    }
    // B2：把 STALL 重试提示 + 文件名误写建议（阶段2）透传给下一步；正常推进则清空，避免提示残留。
    const fileHint = Array.isArray(body && body.fileHints) && body.fileHints.length ? body.fileHints.join('；') : null;
    runOpts.retryHint = [stallDowngraded ? lastStallHint : null, fileHint].filter(Boolean).join('；') || null;
    let revised = null;
    try { revised = await reviseFn(currentPlan, body, plannerRuntime, buildFailureContext(body)); }
    catch (e) {
      revised = null;
      reviseFailed = true;
      reviseErrMsg = (e && e.message) ? String(e.message) : '';
      log.warn('[runPlan] autoReplan 修订失败:', reviseErrMsg);
    }
    if (!revised) break;
    // 标记上一轮已触发修订（供前端展示「已修订」）
    attempts[attempts.length - 1].revised = true;
    // C4：无进展早停——连续修订产出的 Plan 结构完全相同则判定死循环，停止以避免烧 token。
    // B2 例外：本轮是 STALL 降级重试时放行一次——Plan 结构虽同，但执行侧上下文已变
    // （B1 前序失败指纹继承 + B4 换思路提示注入），值得给一次不同结果的机会。
    // 放行受 STALL_RETRY_MAX（默认 1）硬限，不会退化成无限空转。
    const sig = planStepSig(revised);
    if (lastPlanSig !== null && sig === lastPlanSig) {
      if (stallDowngraded) {
        log.warn('[runPlan] C4 无进展早停：因 B2 STALL 降级（已注入换思路提示）放行本次，仍无进展则终止');
      } else {
        noProgress = true;
        break;
      }
    }
    lastPlanSig = sig;
    currentPlan = revised;
  }

  // 若因 autoReplan 修订失败（而非正常收敛/达上限）终止且未完成 → 明确标记 rejected，
  // 避免前端把「修订异常中断」误显示为 partial（部分成功）误导用户。
  let finalStatus = lastBody.reflection.status;
  let finalReason = undefined;
  // P1：diverged 终止时给出明确原因（需人工介入），避免 reason 悬空
  if (finalStatus === 'diverged') {
    finalReason = lastBody.reflection.reason || '执行偏离预期（diverged），需人工介入';
  }
  if (reviseFailed && finalStatus !== 'done' && finalStatus !== 'rejected') {
    finalStatus = 'rejected';
    // 区分「LLM 超时/不可达」与「Plan 真的没救」：前者笼统报「无法自动优化」会误导用户
    // 去改本来没问题的 Plan（实测本地小模型改写 Plan 常超过默认 5 分钟）。
    if (/timeout|abort|超时|ECONNREFUSED|fetch failed/i.test(reviseErrMsg)) {
      const { LLM_BRIDGE_TIMEOUT_MS } = require('../../lib/memory/llm-bridge');
      finalReason = `autoReplan 修订未完成：调用大模型超时或不可达（当前上限 ${Math.round(LLM_BRIDGE_TIMEOUT_MS / 1000)}s）。`
        + 'Plan 本身未必有问题——请调大环境变量 HESI_LLM_API_TIMEOUT_MS，或改用更快的模型后重试。'
        + `原始错误：${reviseErrMsg}`;
    } else {
      finalReason = `autoReplan 修订失败：Plan 无法自动优化，请手动调整 Plan 或重试${reviseErrMsg ? `（${reviseErrMsg}）` : ''}`;
    }
  }
  if (fatalReason && finalStatus !== 'done' && finalStatus !== 'rejected') {
    finalStatus = 'rejected';
    finalReason = fatalReason;
  }
  if (noProgress && finalStatus !== 'done' && finalStatus !== 'rejected') {
    finalStatus = 'rejected';
    finalReason = '自动重试未产生新方案（连续修订无进展），已停止以避免死循环';
  }
  // P0：确定性收敛信号终止（STALL/OSCILL/DRIFT/ESCALATE/STALLED）
  // DONE 是成功信号（防御分支：terminal break 前被 decide 判到）→ 视为 done，不是失败
  if (stopKind && finalStatus !== 'done' && finalStatus !== 'rejected') {
    if (stopKind === 'DONE') {
      finalStatus = 'done';
      finalReason = stopReason || '验收全部通过';
    } else {
      finalStatus = 'rejected';
      finalReason = `收敛判定终止（${stopKind}）：${stopReason || '已停止以避免无限循环'}。`;
    }
  }
  const finalResult = {
    ok: finalStatus === 'done' || (finalStatus === 'partial' && !reviseFailed),
    status: finalStatus,
    // partial 等未走赋值分支的状态：兜底用 reflectPlan 的 reason（如 DoD/探索型缺答原因）
    reason: finalReason || (lastBody && lastBody.reflection && lastBody.reflection.reason) || null,
    branch: lastBody.branch,
    steps: lastBody.results,
    reflection: lastBody.reflection,
    attempts,
    revised: attempts.length > 1,
    // P0：确定性收敛信号（前端可展示终止原因）
    stopKind: stopKind || null,
    stopReason: stopReason || null,
  };
  // P4-4：最终结果落盘（execId 来自 opts）
  writePlanSummary((opts && opts.execId) || null, plan, finalResult);
  // P2：整个计划成功收尾后清掉断点状态。否则 state 长期留存，
  // ① 同 execId 再执行会被"全部已完成"全量跳过；② /resumable 列表被
  // 早已完成的运行刷屏。失败/中断则保留 —— 那才是要续跑的。
  if (finalStatus === 'done' && opts && opts.execId) clearPlanState(opts.execId);
  return finalResult;
}

// ── 单次尝试：开分支 → 逐步执行 → 验收 → 反思 ──
async function runOneAttempt(plan, ctx) {
  // Plan C：cwd 设为可变——每步执行后若命令含顶层 cd，则作为后续步骤的 cwd 延续
  let { cwd, wf, roundtableFn, onStep, dryRun, runAcc, opts, tierCfg, lockedTerms } = ctx;
  const haveGit = !!cwd && isRepo(cwd);
  const branch = null; // P4-1：取消 auto 分支，runPlan 全程留在用户当前分支；branch 仅保留返回字段兼容
  const interceptEnabled = !!(plan.runtimeIntercept || (opts && opts.runtimeIntercept) || process.env.HESI_PLAN_RUNTIME_INTERCEPT === '1');
  const evalCmd = interceptEnabled ? makeEvalCmd() : null;

  const budget = new PlanBudget(opts.budget || plan.budget || {});
  // 关键修复（维护者定位）：外部 CLI 执行 Agent 的 id 只进了 executorAgentId（用于轨道派发判断），
  // 却没被注入 task.agentId，导致 runSingleTask→agentPool.start(undefined) 找不到 Agent。
  // 这里把 executorAgentId 作为 defaultAgentId 的兜底注入；step.agentId 仍优先。'ai' 时无副作用（轨道 B 不消费 task.agentId）。
  const tasks = planToWorkflowTasks(plan, { defaultAgentId: (opts && (opts.defaultAgentId || opts.executorAgentId)) || undefined });
  const results = [];
  const stepFileHints = []; // 阶段2：累积本 attempt 内检测到的文件名误写建议
  const rounds = (plan.budget && plan.budget.maxRounds) || 3;

  // P4-5（P0-2）：断点续跑——跳过已完成的步骤
  //
  // P2 修正：原实现用 `resumeFrom = completedStepIds.length`，即按「已完成条数」
  // 定位下一步。一旦 plan 被 autoReplan 修订过（步骤增删/重排），条数就对不上
  // 真实进度，会静默跳过没跑过的步骤 —— 属于会造成实际损害的错位。
  // 现改为：① 先用 planStepSig 校验计划指纹，不一致直接从头跑；
  //         ② 一致时按步骤 id 逐个匹配「连续已完成前缀」，遇到第一个未完成即停。
  let resumeFrom = 0;
  const _resumeExecId = (opts && opts.execId) || null;
  if (_resumeExecId) {
    const _st = readPlanState(_resumeExecId);
    const _done = _st && Array.isArray(_st.completedStepIds) ? _st.completedStepIds : null;
    if (_done && _done.length) {
      const _sigNow = planStepSig(plan);
      if (_st.planSig && _st.planSig !== _sigNow) {
        console.warn(`[plan-resume] ${_resumeExecId} 计划已变更（指纹不符），忽略断点从头执行`);
      } else {
        const _doneSet = new Set(_done);
        while (resumeFrom < tasks.length && _doneSet.has(tasks[resumeFrom].id)) resumeFrom++;
        // 恢复 budget 余量
        if (_st.budget && typeof _st.budget.remainingRounds === 'number') {
          budget.remainingRounds = _st.budget.remainingRounds;
        }
        // 恢复审批缓存
        if (Array.isArray(_st.approvalCache) && opts && typeof opts.initApprovedStepIds === 'function') {
          opts.initApprovedStepIds(_st.approvalCache);
        }
        if (resumeFrom > 0) console.log(`[plan-resume] ${_resumeExecId} 从第 ${resumeFrom + 1} 步继续（已跳过 ${resumeFrom} 个已完成步骤）`);
      }
    }
  }

  // B1：跨步上下文累积数组（同一 runOneAttempt 内跨步骤继承），每个 attempt reset。
  let stepContextMessages = null;

  for (let i = resumeFrom; i < tasks.length; i++) {
    const task = tasks[i];
    const step = plan.steps[i] || {};
    const ev = { index: i, id: task.id, goal: task.label, status: 'start', cwd };

    // 人工中止
    if (typeof opts.shouldAbort === 'function' && opts.shouldAbort()) {
      ev.status = 'aborted';
      ev.reason = '人工中止';
      results.push(ev);
      await onStep(ev);
      break;
    }

    // 预算轮数
    const tick = budget.tickRound();
    if (!tick.ok) {
      ev.status = 'budget';
      ev.reason = tick.reason;
      results.push(ev);
      await onStep(ev);
      break;
    }

    // #34 真实前置拦截（tierCfg 驱动档位行为：default 强制 scope_paths / deny 走用户禁区 / open 仅 forbidden）
    const intercept = checkInterception(plan, step, cwd, tierCfg);
    if (intercept) {
      ev.status = 'blocked';
      ev.reason = intercept.reason;
      results.push(ev);
      await onStep(ev);
      if (!step.on_fail || step.on_fail === 'stop') break;
      continue;
    }

    // ── 幂等校验（序1/C10）──
    // resume 恢复时，第一个待重跑的步骤可能已「部分执行」（中断点恰在附近）。
    // 若命令不可重入（git commit / >> 追加 / INSERT 等），重跑 = 重复副作用 →
    // 跳过并警告，请人工确认；而非盲目重跑。
    if (_resumeExecId && i === resumeFrom && resumeFrom > 0 && isNonIdempotentAction(step.action)) {
      ev.status = 'skipped';
      ev.reason = '不可重入命令（中断恢复时该步骤可能已部分执行），跳过以避免重复副作用；请人工确认后手动处理';
      results.push(ev);
      await onStep(ev);
      if (!step.on_fail || step.on_fail === 'stop') break;
      continue;
    }

    // ④ 运行时逐工具强制拦截（接 mcp/security/policy.evaluateAiExec）
    // 注意：仅对「直执模式」（轨道 A）生效——AI 聊天管线（轨道 B）内部已有
    // executeToolCall 工具级安全检查，不需要双重拦截。
    const stepAgent = step.agentId || (opts && opts.executorAgentId) || null;
    const useAi = !stepAgent || stepAgent === 'ai';
    const runtime = (opts && opts.plannerRuntime) || null;
    const hasLLM = !!(runtime && runtime.apiKey);
    const willUseChatPipeline = useAi && hasLLM;
    if (evalCmd && !willUseChatPipeline) {
      const secReason = evaluateStepSecurity(step, evalCmd);
      if (secReason) {
        ev.status = 'blocked';
        ev.reason = secReason;
        results.push(ev);
        await onStep(ev);
        if (!step.on_fail || step.on_fail === 'stop') break;
        continue;
      }
    }

    // 步前快照（失败可 rollback）
    let snapSha = null;
    if (haveGit) {
      try {
        snapSha = snapshotStep(cwd, `plan: step ${i + 1} ${task.label}`, plan.scope_paths);
      } catch { /* 忽略 */ }
    }
    ev.snapshot = snapSha;

    // 决策②：checkpoint 软断点 → 圆桌推导验收
    let effectiveStep = step;
    if (step.checkpoint) {
      const cp = await resolveCheckpoint(plan, step, { rounds, roundtableFn });
      ev.checkpoint = cp;
      if (!cp.ok) {
        ev.status = 'blocked';
        ev.reason = cp.reason;
        ev.needsAcceptance = cp.needsAcceptance;
        results.push(ev);
        await onStep(ev);
        if (!step.on_fail || step.on_fail === 'stop') break;
        continue;
      }
      if (cp.derivedVerify) effectiveStep = { ...step, verify: cp.derivedVerify };
    }

    // 决策③（P2.6 审批闸）+ Plan B 宿主敏感写入护栏
    // 综合判定（lib/permission-tier + plan-policy.computeApprovalDecision 单一事实源）：
    //  - requiresApproval：常规审批需求（显式 requireApproval / approvalPolicy=all / 命中禁区命令），
    //    受档位 approval.skipNormal 控制（开放档/完全访问 → 跳过常规）。
    //  - mandatory：强制审批（不可被 fullAccess 跳过）。来源：①宿主敏感写入护栏，
    //    受档位 approval.enforceSensitiveWrite 控制（开放档放行，默认档/禁用区域档强制）；
    //    ②命中用户禁区命令（禁用区域档），永远强制。
    const { requiresApproval, mandatory: mandatoryApproval, sensitiveWrite, denyHit } =
      computeApprovalDecision(plan, step, cwd, tierCfg);
    if (requiresApproval || mandatoryApproval) {
      ev.status = 'await-approval';
      ev.requiresApproval = true;
      ev.mandatoryApproval = mandatoryApproval;
      // P2 审批分级 + 执行前预览：给审批卡片提供「值不值得停下来看」的判据。
      // 纯附加字段，不改变是否拦截 —— 拦截仍由 computeApprovalDecision 决定。
      const _risk = classifyStepRisk(step, { sensitiveWrite, denyHit });
      const _preview = buildStepPreview(step, { cwd, riskLevel: _risk.level });
      // 注意：不要占用 ev.risk —— 前端历史上按「字符串」渲染它，塞对象会变成
      // [object Object]。结构化信息走独立字段。
      ev.riskInfo = { level: _risk.level, label: _risk.label, hint: _risk.hint, reasons: _risk.reasons };
      ev.preview = _preview.lines;
      // 审批卡片原因：敏感写入 / 禁区命令命中，二选一或叠加
      if (sensitiveWrite) {
        ev.approvalNotice =
          `⚠️ 此命令将写入宿主项目根敏感文件 ${sensitiveWrite.target}（执行器 cwd 为项目根，` +
          `LLM 可能误以为在其它目录）。请确认这是你的本意——误操作会覆盖重要配置或破坏仓库。`;
      }
      if (denyHit) {
        ev.denyHit = denyHit;
        const extra = sensitiveWrite ? '；' : '';
        ev.approvalNotice = `${ev.approvalNotice || ''}${extra}命中用户禁区命令（禁用区域档）：${denyHit}（默认放行 + 仅拦禁区，此命令被强制拦截待审）`;
      }
      await onStep(ev); // 通知前端出闸门卡片
      const _auditBase = {
        execId: opts && opts.execId, stepId: task.id, goal: task.label,
        action: step.action, cwd, riskLevel: _risk.level, riskReasons: _risk.reasons,
        mandatory: mandatoryApproval, preview: _preview.lines,
      };
      let approved = true;
      let _decision = 'auto-approved';
      const approvedSteps = opts && opts.approvedSteps;
      // C6：同一 runPlan 内重试时，复用首次审批结论，不再重复打扰
      if (approvedSteps && approvedSteps.has(task.id)) {
        approved = true;
        _decision = 'cached';
      } else if (typeof opts.requestApproval === 'function') {
        logApproval({ ..._auditBase, decision: 'requested' });
        approved = await opts.requestApproval({
          execId: opts.execId,
          index: i,
          id: task.id,
          goal: task.label,
          action: step.action,
          risk: step.risk || (sensitiveWrite ? `写入宿主项目根敏感文件 ${sensitiveWrite.target}` : null),
          riskLevel: _risk.level,
          riskLabel: _risk.label,
          riskReasons: _risk.reasons,
          preview: _preview.lines,
          mandatory: mandatoryApproval,
        });
        _decision = approved ? 'approved' : 'rejected';
      }
      logApproval({ ..._auditBase, decision: _decision });
      if (approved && approvedSteps) approvedSteps.add(task.id);
      if (!approved) {
        ev.status = 'rejected';
        ev.reason = '人工驳回（审批闸）';
        ev.requiresApproval = false;
        results.push(ev);
        await onStep(ev);
        break;
      }
      ev.status = 'start'; // 审批通过，继续
      ev.requiresApproval = false;
      // 体验优化（维护者实测反馈）：后台启动类步骤（node xxx &> log & 等）执行期间
      // 无增量输出，宽限 10-15s 内前端「无反应」——带 notice 让用户知道在干活
      if (isBackgroundStart(step.action || '')) {
        ev.notice = '后台启动服务并执行测试（进程放养），输出约 10-15 秒后显示…';
      }
    }

    // 真正执行（双轨：命令型直执 / Agent 型走 workflow / skip 占位符）
    let exec;
    if (dryRun) {
      exec = { status: 'skipped', output: '(dryRun)' };
    } else if (step.type === 'skip' || step._isPlaceholder) {
      // 占位符步骤（LLM 输出为空，sanitizePlan 填充的假数据）→ 标记 error 而非静默 done
      log.debug(`[runPlan] 占位符步骤 ${step.id}（LLM 输出为空）: "${(step.goal || '').slice(0, 60)}"`);
      exec = {
        status: 'error',
        output: `⚠️ LLM 未能为此步骤生成可执行内容（goal/action 均为占位符「${step.goal || '?'}」）。` +
          `这通常意味着模型输出不稳定或 API 配置有误。请检查模型设置后重试，或尝试切换更强大的模型。`,
      };
    } else if (shouldExecDirectly(task, step)) {
      // 轨道 A：直执模式 — action 是 shell 命令，绕过 agentPool
      // P3：改用 spawn 异步执行 + 增量推流（onChunk→broadcastFn step_chunk）+ 断开即杀（shouldAbort/signal）
      exec = await execStepDirectly(step, cwd, {
        onChunk: typeof opts.broadcastFn === 'function'
          ? (chunk, stream) => opts.broadcastFn({ type: 'step_chunk', stepId: task.id, stream, chunk })
          : undefined,
        shouldAbort: typeof opts.shouldAbort === 'function' ? opts.shouldAbort : undefined,
        signal: opts.signal,
      });
    } else {
      // 轨道 B：Agent 型步骤（自然语言指令）
      // useAi / hasLLM / runtime / stepAgent 已在上方安全检查处计算，直接复用
      if (willUseChatPipeline) {
        // 默认（圆桌式）：复用 AI 助手 LLM 工具环——AI 助手为本地推理方，
        // 通过已调好的 nonStreamingChat（QCLI_TOOLS+executeToolCall+熔断）完成步骤。
        // LOOP 可观测性（P1/P2）：Agent 型步骤且携带前序消息 → 跨步继承发生。
        // 广播约定同上（弊3）：新增自愈类型须在此补 loop-status，否则前端不呈现。
        if (stepContextMessages && typeof opts.broadcastFn === 'function') {
          opts.broadcastFn({
            type: 'loop-status',
            phase: 'cross-step',
            stepIndex: (typeof i === 'number' ? i : undefined),
            crossStepFrom: (typeof i === 'number' ? i : undefined),
            text: '🔗 跨步继承前序上下文（避免从零重蹈失败）',
          });
        }
        exec = await runStepViaChatLLM(task, step, plan, runtime, {
          broadcastFn: (opts && opts.broadcastFn) || null,
          sessionId: opts && opts.execId,
          priorMessages: stepContextMessages, // B1：跨步继承上一步消息数组
          retryHint: (opts && opts.retryHint) || null, // B2：STALL 重试提示
          lockedTerms: lockedTerms || null, // 阶段1：文件名锁定集合（跨步持久）
        });
        // B1：把本轮消息数组累积给下一步（仅 Agent 型步骤有 messages 可继承）
        if (exec && exec.messages && Array.isArray(exec.messages)) {
          stepContextMessages = exec.messages;
        }
      } else if (stepAgent && stepAgent !== 'ai' && wf) {
        // 外部 CLI agent 执行：**默认禁用**（v0.7.0 CLI Agent 隔离安全设计）——
        // opencode 等外部 agent 自主执行，其实际命令不受 Hesi 运行时拦截
        // （evaluateStepSecurity）/审批闸约束（审批只拦「是否执行此步」，拦不住
        // agent 内部自主行为），且每步启动 23-35s。
        // 仅显式设 HESI_PLAN_ALLOW_CLI_EXECUTOR=1 才放行（极端场景兜底开关）。
        if (process.env.HESI_PLAN_ALLOW_CLI_EXECUTOR === '1') {
          exec = await runSingleTask(wf, { ...task, verify: effectiveStep.verify, checkpoint: !!effectiveStep.checkpoint });
        } else {
          exec = {
            status: 'skipped',
            output: '(CLI Agent 执行已禁用：执行阶段仅 AI 助手（安全设计）。如需显式放行设 HESI_PLAN_ALLOW_CLI_EXECUTOR=1)',
          };
        }
      } else {
        exec = { status: 'skipped', output: '(no LLM runtime / no workflowManager)' };
      }
    }

    // 阶段2：文件名误写兜底——exec 输出含"文件不存在"信号时，对 cwd 真实文件名做
    // 编辑距离匹配，命中唯一近似则广播 file-hint 告警并收集建议（经 retryHint 触发自检重试）。
    const _fileHint = detectFileMismatch(exec, cwd);
    if (_fileHint) {
      stepFileHints.push(_fileHint.suggestion);
      if (typeof opts.broadcastFn === 'function') {
        opts.broadcastFn({
          type: 'file-hint',
          wrongName: _fileHint.wrongName,
          correctName: _fileHint.correctName,
          text: _fileHint.suggestion,
        });
      }
    }

    ev.status = exec.status === 'completed' ? 'done' : exec.status;
    ev.output = exec.output || '';
    ev.stack = exec.stack || null;

    // P4-4：步骤输出落盘（execId 为流程级 ID，stepId 为步骤级 id）
    writeStepOutput((opts && opts.execId) || null, task.id, ev.output, ev.stack);

    // P3：命令执行被用户取消（断开连接）→ 标记 aborted，不再当 error 回滚
    if (exec.status === 'aborted' || (typeof opts.shouldAbort === 'function' && opts.shouldAbort())) {
      ev.status = 'aborted';
      ev.reason = '用户取消（断开连接）';
    }

    // C9：命令失败模式看门狗——同一命令 10 分钟内失败 ≥3 次 → 升级人工介入（防死循环）
    if (['failed', 'error', 'timeout', 'blocked'].includes(ev.status) && step.action) {
      const wd = sharedWatchdog.record(step.action, false);
      if (wd.escalate) {
        ev.status = 'blocked';
        ev.reason = `看门狗：命令「${String(step.action).slice(0, 60)}」${Math.round(wd.windowMs / 60000)} 分钟内失败 ${wd.failCount} 次，自动升级人工介入（疑似死循环）`;
        ev.watchdogEscalated = true;
        // LOOP 可观测性（P1/P2）：广播看门狗升级人工介入。
        // 广播约定同上（弊3）：新增自愈类型须在此补 loop-status，否则前端不呈现。
        if (typeof opts.broadcastFn === 'function') {
          opts.broadcastFn({
            type: 'loop-status',
            phase: 'watchdog',
            watchdog: 'blocked',
            text: `⚠️ 看门狗升级人工介入（同命令 ${wd.failCount} 次失败）`,
          });
        }
      }
    } else if (ev.status === 'done' && step.action) {
      sharedWatchdog.record(step.action, true); // 成功清零（恢复正常信号）
    }

    // 连续重复熔断
    const loop = budget.checkLoop(`${task.id}:${ev.status}`);
    if (!loop.ok) {
      ev.status = 'loop';
      ev.reason = loop.reason;
    }

    results.push(ev);

    // P4-5（P0-2）：步骤收尾后写断点状态（供 resume 跳过已完成步骤）
    //
    // P2 修正：原来这段写在 `results.push(ev)` 之前，filter 的是「不含当前步」的
    // results —— 第 1 步跑完时 completedStepIds 恒为空，断点整整滞后一步，
    // 首步永远白跑。现移到 push 之后，且在熔断降级之后取最终 status。
    // dryRun 把每一步都记成 skipped —— 若照写断点，一次"预演"就会给真实执行
    // 留下全量"已完成"痕迹，下次续跑直接跳光所有步骤。预演不留断点。
    if ((ev.status === 'done' || ev.status === 'skipped') && !dryRun && opts && opts.execId) {
      writePlanState(opts.execId, {
        execId: opts.execId,
        // planSig：续跑时用来判断计划是否被改过（改过就不能按 id 前缀跳步）
        planSig: planStepSig(plan),
        completedStepIds: results.filter((r) => r.status === 'done' || r.status === 'skipped').map((r) => r.id),
        budget: { remainingRounds: budget.remainingRounds },
        approvalCache: opts.approvedSteps ? Array.from(opts.approvedSteps) : [],
      });
    }

    await onStep(ev);

    // Plan C：cwd 延续——本步命令中的顶层 cd 作为后续步骤的 cwd（仅目录真实存在时生效）
    const nextCwd = deriveWorkdir(step.action, cwd);
    if (nextCwd) cwd = nextCwd;

    // P3：用户取消（断开连接）→ 立即中止后续步骤，不做错误回滚
    if (ev.status === 'aborted') break;

    // 失败 → 回滚到本步快照（仅撤销本步改动）
    if (ev.status === 'failed' || ev.status === 'error') {
      if (haveGit && snapSha) {
        try { rollbackTo(cwd, snapSha); } catch { /* 忽略 */ }
      }
      if (!step.on_fail || step.on_fail === 'stop') break;
    }
    if (['loop', 'budget', 'timeout', 'aborted'].includes(ev.status)) break;
  }

  // 闭环：最终快照（stash create，悬空审计锚点，不切分支、不动工作树）
  if (haveGit) {
    try { snapshotStep(cwd, 'plan: final', plan.scope_paths); } catch { /* 忽略 */ }
  }

  // 验收（机器可验证闭环）
  let acceptance = null;
  if (runAcc) {
    try {
      const accOpts = { cwd: cwd || process.cwd() };
      if (evalCmd) accOpts.securityCheck = (c) => evalCmd(c);
      acceptance = await runAcceptance(plan, accOpts);
    } catch {
      acceptance = null;
    }
  }

  // ── P2：探索型任务双轨收敛（mode=exploration → 不跑验收命令，改用「下游可决策」判据）──
  if (plan && plan.mode === 'exploration' && Array.isArray(plan.questions)) {
    const ev = explorationVerdict({
      questions: plan.questions,
      answers: Array.isArray(plan.answers) ? plan.answers : [],
      round: 1,
      maxRounds: (plan.budget && plan.budget.maxRounds) || 0,
    });
    acceptance = {
      results: [{
        id: '__exploration__',
        kind: 'manual',
        pass: ev.v === 'CONVERGED',
        // CONVERGED → 通过；CONTINUE/ESCALATE → 缺失必需答案（附缺答清单）
        error: ev.v === 'CONVERGED' ? undefined : `探索型收敛未达成（${ev.v}）：缺 ${(ev.missingRequired || []).length} 个必需问题可溯答案`,
        output: JSON.stringify({ verdict: ev.v, missing: (ev.missingRequired || []).map((m) => m.text), futureWork: (ev.futureWork || []).map((f) => f.text) }),
      }],
      allPass: ev.v === 'CONVERGED',
    };
  }

  // ── P2：Verifier 盲审补充——plan.dod 存在时逐项二值判定，有缺失 → 验收不过 ──
  try {
    const dodResult = await runDodVerification(plan, cwd || process.cwd());
    if (dodResult && !dodResult.pass) {
      if (!acceptance || !Array.isArray(acceptance.results)) acceptance = { results: [], allPass: true };
      acceptance.results.push({
        id: '__dod__',
        kind: 'manual',
        pass: false,
        error: `DoD 缺失 ${dodResult.delta.length} 项`,
        output: JSON.stringify(dodResult.delta).slice(0, 500),
      });
      acceptance.allPass = false;
    }
  } catch { /* DoD 判定失败不阻断主流程 */ }

  const reflection = reflectPlan(plan, results, budget, acceptance);
  return { branch, results, reflection, fileHints: stepFileHints };
}



module.exports = {
  runPlan,
  runStepViaChatLLM, // B1/B4：跨步上下文继承 + anti-loop 提示注入（单测用）；抽到 run-step-chatllm.js 后仍从此导出
  planStepTools, // P4：供 run-step-chatllm.js 复用（循环引用安全，懒取）
  PLAN_STEP_SYSTEM_PROMPT, // P4：供 run-step-chatllm.js 复用（循环引用安全，懒取）
  parseVerifyFromSummary,
  checkInterception,
  runAcceptance,
  reflectPlan,
  stepRequiresApproval,
  evaluateStepSecurity,
  execStepDirectly,
  shouldExecDirectly,
  resolvePlanOutputDir,
  readPlanState,
  clearPlanState,
  writePlanState,
  cleanupPlanOutputs,
  resolveShell,
  rewriteForWindows,
  resolveProjectRelativePath,
  mergeCwdIntoScope,
  pickErrorLines,
  summarizeAttemptReason,
  // 文件名鲁棒性（2026-08-08）：导出供单测验证"渲染"→"污染"类误写防护
  extractFileNames,
  pushLockedTerms,
  buildLockedTermsPrompt,
  levenshtein,
  findClosestFile,
  detectFileMismatch,
  _forTest: { resolvePlanOutputDir, writeStepOutput, writePlanSummary, planStepTools },
};
