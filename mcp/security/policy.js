/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Policy — command and filesystem security policy engine
//
// Loads optional .cli-q-policy.json from project root or
// QCLI_POLICY_PATH. Provides:
// - Command allowlist/blocklist
// - Filesystem path sandbox
// - Session limits
// ============================================================
const fs = require("fs");
const path = require("path");
const config = require("../config");
// H1 符号链接逃逸：文件路径校验统一走 path-guard（realpath + 前缀复判）
const { resolveAndCheck } = require("../../lib/path-guard");
// Phase 1:事件总线 —— checkCommand / evaluateAiExec 返回前广播检查结果（只 emit 不拦截）
const bus = require("../../lib/event-bus");

// ── Default policy ──
// SECURITY: the engine defaults to `blocklist` mode with a curated set of
// destructive commands. Previously the default was `permissive` (allow-all),
// which meant the policy layer was effectively a no-op unless an operator
// hand-wrote a policy file. Now a fresh install blocks the most dangerous
// operations out of the box; operators can still opt into `permissive` or
// `allowlist` mode (or trim the blocklist) via .cli-q-policy.json.
//
// Blocklist entries are matched two ways:
//   1. Plain token  -> exact command name, or `command.startsWith(entry + ' ')`
//   2. /regex/ form -> `new RegExp(inner, 'i').test(command)` (substring match)
const DEFAULT_POLICY = {
  commands: {
    allowlist: [],
    blocklist: [
      // Disk / partition destruction
      'mkfs', 'mkfs.ext2', 'mkfs.ext3', 'mkfs.ext4', 'mkfs.xfs', 'mkfs.vfat', 'mkfs.ntfs',
      'dd', 'shred', 'wipefs', 'parted', 'fdisk', 'cfdisk', 'sfdisk', 'mkswap', 'swapon',
      // Power / init
      'shutdown', 'reboot', 'halt', 'poweroff', 'init',
      // Windows disk format
      'format',
      // Recursive forced deletes of root / wildcards / home
      '/^rm\\s+-rf\\s+\\//',
      '/^rm\\s+-rf\\s+\\*\\/?/',
      '/^rm\\s+-rf\\s+~\\/?/',
      // Raw device writes via redirection
      '/>\\s*\\/dev\\//',
      // Fork bomb
      '/:\\(\\)\\s*\\{.*\\};/',
      // World-unreadable chmod/chown -R 0
      '/^chmod\\s+-R\\s+0+\\s/',
      '/^chown\\s+-R\\s+0+\\s/',
      // ── Hesi 全局 / 服务器系统：服务控制、账户、持久化、源码篡改、依赖投毒（CLI Agent 防御 L2）──
      // 这些命令即便经 agent 进程内的 bash 工具发出（绕不开 L1 引擎时），也由 §5 交互终端
      // 与 agent 通道的 checkCommand(destructiveOnly) 兜底拦截；默认 blocklist 模式即生效。
      '/^systemctl\\b/',
      '/^service\\s+\\S+\\s+(stop|start|restart|enable|disable)\\b/',
      '/^sc\\s+(stop|start|config|create|delete|query)\\b/',
      '/^net\\s+(stop|start|user|localgroup)\\b/',
      '/^crontab\\b/',
      '/^schtasks\\b/',
      '/^at\\b/',
      '/^useradd\\b/', '/^usermod\\b/', '/^userdel\\b/', '/^passwd\\b/',
      '/^git\\s+push\\b/', '/^git\\s+reset\\s+--hard\\b/', '/^git\\s+checkout\\s+--\\s+\\./', '/^git\\s+clean\\s+-fdx\\b/',
      '/^npm\\s+publish\\b/', '/^npm\\s+install\\s+-g\\b/', '/^pip\\s+install\\s+--user\\b/',
      '/^(icacls|cacls|takeown|attrib)\\b/',
      '/^docker\\b.*(-v\\s*\\/|-v\\s*[^\\s]+:\\/|--privileged|--cap-add|--net=host)\\b/',
    ],
    mode: "blocklist", // 'permissive' | 'allowlist' | 'blocklist'
  },
  filesystem: {
    allowedPaths: ["."],
    blockExtensions: [],
  },
  sessions: {
    maxSessions: config.maxSessions,
    sessionTtlMs: config.sessionTtlMs,
  },
};

/**
 * Match a single allow/block entry against a command string.
 * @param {string} entry — plain token or `/regex/` form
 * @param {string} command — full command string
 * @returns {boolean}
 */
function matchesEntry(entry, command) {
  if (entry.startsWith('/') && entry.endsWith('/') && entry.length > 2) {
    try {
      return new RegExp(entry.slice(1, -1), 'i').test(command);
    } catch {
      return false;
    }
  }
  const cmdName = command.trim().split(/\s+/)[0];
  return cmdName === entry || command === entry || command.startsWith(`${entry  } `);
}

// ── AI-exec command policy (stricter, agent-facing) ──
// Used by routes/tools.js and the AI terminal tool, where a (potentially
// autonomous) agent runs commands. Threat model: prompt injection via tool
// output (web_fetch, an untrusted file read, etc.) could trick the agent into
// running hostile commands.
//
// The ALLOWLIST is the PRIMARY gate: any base command not on the list is
// rejected. This closes the "arbitrary binary execution" hole — including
// classic indirection like `sh -c "..."`, `bash -c "..."`, `node -e "..."`,
// `python -c "..."`, since `sh`/`bash`/`node`(with -e)/`python`(with -c) are
// either absent from the list or matched by the destructive DENY below.
//
// Shell features (pipes `|`, `&&`, redirection, `$()`) are PRESERVED by default
// so the agent can do real coding work (e.g. `npm run build && npm test`,
// `git log --since="$(date)"`). A SECONDARY destructive-pattern DENY-list
// catches the worst ops even for allowed bases, and also blocks destructive
// leaves hidden inside `$(...)` / backtick substitution.
//
// Phase3 (链式命令分段校验)：allowlist 校验作用于**链式的每一段**，而非仅首命令。
// 旧实现只取首个 base 查 allowlist，导致 `npm run build && nc -e /bin/sh` 这类借首命令
// 放行、后续任意二进制（不在 allowlist 也不在 deny）逃过管控。现按引号感知切分
// `&&`/`||`/`|`/`|&`/`&`/`;` 为子命令，逐段查 allowlist + deny。
//
// Set HESI_AI_EXEC_STRICT=1 for MAXIMUM lockdown: no shell, metachar ban,
// execFile-only (breaks pipe/chain workflows — only for high-trust-reduction
// scenarios). Extend the allowlist at runtime via HESI_AI_EXEC_ALLOW (csv).
//
// NOTE: regex entries below must NOT include a trailing flag — matchesEntry()
// applies the 'i' flag itself and only recognizes `/.../` as a regex.
const AI_EXEC_ALLOWLIST = new Set([
  // shells-as-base are intentionally ABSENT (sh/bash/cmd/powershell base => blocked)
  'ls', 'dir', 'cat', 'type', 'echo', 'pwd', 'cd', 'cls', 'clear', 'head', 'tail', 'wc', 'nl',
  'sort', 'uniq', 'cut', 'tr', 'tee', 'grep', 'egrep', 'fgrep', 'sed', 'awk', 'jq',
  'node', 'node.exe', 'python', 'python3', 'pip', 'pip3', 'npm', 'npx', 'yarn', 'pnpm',
  'bun', 'deno', 'git', 'cargo', 'go', 'rustc', 'make', 'cmake', 'gcc', 'g++', 'clang',
  'clang++', 'ruby', 'perl', 'php', 'java', 'javac', 'tsc', 'eslint', 'prettier', 'biome',
  'curl', 'wget', 'find', 'xargs', 'diff', 'patch', 'tar', 'unzip', 'zip', 'gzip', 'gunzip',
  'brotli', 'docker', 'kubectl', 'ps', 'pgrep', 'top', 'htop', 'netstat', 'ss', 'ping',
  'env', 'printenv', 'which', 'where', 'command', 'stat', 'file', 'read', 'test', 'tree',
  'less', 'more', 'mkdir', 'touch', 'cp', 'mv', 'rmdir', 'chmod', 'date', 'whoami', 'id',
  'uname', 'df', 'du', 'free', 'iconv', 'xxd', 'base64', 'openssl', 'sqlite3', 'psql',
  'mysql', 'redis-cli', 'gh', 'dotnet', 'swift', 'ktlint', 'goimports',
]);

/** Operator extension: comma-separated extra allowed base commands. */
function aiExecAllowExtra() {
  const raw = process.env.HESI_AI_EXEC_ALLOW;
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// Secondary destructive deny — applies even to allowed bases.
const AI_EXEC_DENY = [
  // code-exec indirection (base 'node'/'python' allowed, but -e/-c must be blocked)
  '/(^|\\s)(node|node\\.exe)\\s+(-e|--eval|\\/e\\s)/',
  '/(^|\\s)(python|python3)\\s+(-c|--command)\\b/',
  '/(^|\\s)(perl|ruby)\\s+-e\\b/',
  '/(^|\\s)(sh|bash|cmd|powershell|pwsh)\\s+(-c|-Command|-enc|-e)\\b/',
  // destructive ops (base names also omitted from allowlist — double covered)
  '/(^|\\s)(rm|del|deltree|rd\\s)\\b/',
  '/(^|\\s)(dd\\s+if=|mkfs\\.|shutdown|reboot|halt|poweroff|init\\s+(0|6))\\b/',
  '/(^|\\s)(format|diskpart|fdisk|cipher\\s+\\/w)\\b/',
  '/(^|\\s)(chmod\\s+777|chown\\s|chmod\\s+-R\\s+0+|chown\\s+-R\\s+0+)\\b/',
  '/(^|\\s)(kill\\s+-9|pkill\\s+-9|taskkill\\s+\\/f)\\b/',
  '/(^|\\s)(nmap|masscan|zmap)\\s/',
  '/(^|\\s)(curl|wget)[^|]*\\|\\s*(ba)?sh\\b/',
  '/(^|\\s)(curl|wget)\\s+.*(?:miner|coin|crypt)\\b/',
  '/:\\(\\)\\s*\\{.*\\};/',
  '/(^|\\s)(sudo|su\\s)\\b/',
  '/(^|\\s)(reg\\s+(delete|add|import))\\s/',
  '/(^|\\s)(takeown|icacls|cacls|attrib)\\s/',
  // command substitution / backticks carrying a destructive leaf
  '/\\$\\([^)]*(rm|dd|mkfs|shutdown|reboot|del|deltree)\\b/',
  '/`[^`]*\\b(rm|dd|mkfs|shutdown|reboot|del|deltree)\\b[^`]*`/',
  // P1-B（2026-08-12）：云元数据 / 链路本地端点命令拦截（所有档位终端执行生效，含 CLI Agent 面）
  '/(169\\.254\\.169\\.254|metadata\\.google\\.internal|169\\.254\\.170\\.2)/',
  '/(curl|wget|iwr|invoke-webrequest)\\b.*(169\\.254\\.|fe80::)/',
  // P2-B（2026-08-12）：docker/podman 宿主挂载 / 提权逃逸（docker 在白名单内，须靠 deny 兜住）
  '/(docker|podman)\\s+(run|exec|create)\\b.*(-v\\s*[\\/\\\\]|--privileged\\b|-device\\b)/',
  // 批次C-1（审查v4 #7a）：docker --mount type=bind,source=/ 宿主根挂载（-v 形态之外的逃逸）
  '/(docker|podman)\\s+(run|exec|create)\\b.*--mount\\s+type\\s*=\\s*bind\\s*,\\s*source\\s*=\\s*[A-Za-z]?:?\\s*[\\/\\\\]/',
  // 批次C-1（审查v4 #7b）：kubectl 写操作（exec 可对集群 pod RCE）——保留只读 get/logs/describe
  '/(^|\\s)kubectl\\s+(exec|run|apply|create|replace|patch|delete|edit|rollout|scale|port-forward)\\b/',
  // P3-3（2026-08-12）：rmdir 递归删除（/s /q）漏拦修复（rm\b 在 "rmdir" 中无词边界，旧 deny 漏网）
  '/(^|\\s)rmdir\\b.*(\\/s|\\/q)\\b/',

];

/** Extract the base command name (basename if given as an absolute path). */
function aiExecBaseOf(command) {
  const first = (command || '').trim().split(/\s+/)[0] || '';
  return (first.split(/[\\/]/).pop() || '').toLowerCase();
}

// 只读枚举命令：这类命令若带「工作区外的绝对路径参数」即构成对系统目录/整盘的枚举
// 逃逸（如 `ls /usr/bin` 列出 400+ 系统二进制、`find /` 扫全盘）。它们 base 名在
// AI_EXEC_ALLOWLIST 内（agent 编码需要 ls/find 等），但**绝对路径参数**必须禁——否则
// 非 admin 的 AI 终端也能借系统命令目录枚举整个 OS（即「白名单没生效」的暴露面）。
// 注：此豁免只拦「枚举」，不拦「执行」——`git`/`npm`/`node`/`python` 等命令本身不带
// /usr/bin 参数，照常放行；`cat /etc/passwd` 一类由 execScopeDecision 的工作区越界判定兜底。
const AI_EXEC_ENUM_COMMANDS = new Set(['ls', 'dir', 'tree', 'find', 'where', 'which', 'type', 'compgen']);

/**
 * 判断一段子命令是否含「绝对路径参数」（类 Unix /x 或 Windows C:\x / X:/x）。
 * 仅看参数（跳过 base），相对路径（./src、../x）不算。
 * @param {string} seg
 * @returns {boolean}
 */
function segmentHasAbsPathArg(seg) {
  const args = seg.trim().split(/\s+/).slice(1);
  for (const a of args) {
    if (/^(\/|[A-Za-z]:[\\/])/.test(a)) return true;
  }
  return false;
}

/**
 * 引号感知地把一条链式命令切成子命令段。
 * 分隔符（仅当未处于引号/反引号内时生效）：`&&` `||` `|&` `|` `&` `;`。
 * 引号内的 `;`/`&&`/`|` 等一律不当分隔符（如 `echo "a && b"` 是单段）。
 * 重定向 `>`/`<` 并非分隔符，随所在段一起保留。
 * @param {string} command
 * @returns {string[]}
 */
function splitShellSegments(command) {
  const segs = [];
  let cur = '';
  let quote = null; // "'" | '"' | '`'
  const n = command.length;
  let i = 0;
  while (i < n) {
    const c = command[i];
    if (quote) {
      cur += c;
      // 批次C-2（审查v4 #7c）：quote 内 `\` 转义下一个字符（`\"` 是字面引号，
      // 不结束 quote）——否则 `echo "a\"b"` 的 `\"` 会被误判为 quote 结束导致分段错乱。
      if (c === '\\' && i + 1 < n) {
        cur += command[i + 1];
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      cur += c;
      i++;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      if (cur.trim()) segs.push(cur);
      cur = '';
      i += 2;
      continue;
    }
    if (c === '|' || c === '&' || c === ';') {
      if (cur.trim()) segs.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) segs.push(cur);
  return segs;
}

/**
 * 提取命令替换内嵌段：`$(...)` 与反引号 `` `...` `` 内的命令文本。
 * 批次C-2（审查v4 #7c）：evaluateAiExec 只校验外层段 base，`echo "$(ls /etc)"` 的
 * 内嵌 `ls /etc` 此前不参与 allowlist/枚举/deny 校验——递归校验堵住该绕行面。
 * @param {string} seg
 * @returns {string[]}
 */
function extractCommandSubstitutions(seg) {
  const out = [];
  const n = seg.length;
  let i = 0;
  while (i < n) {
    if (seg[i] === '$' && seg[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      let buf = '';
      while (j < n && depth > 0) {
        if (seg[j] === '(') depth++;
        else if (seg[j] === ')') { depth--; if (depth === 0) break; }
        if (depth > 0) buf += seg[j];
        j++;
      }
      const inner = buf.trim();
      if (inner) out.push(inner);
      i = j + 1;
    } else if (seg[i] === '`') {
      let j = i + 1;
      let buf = '';
      while (j < n && seg[j] !== '`') { buf += seg[j]; j++; }
      const inner = buf.trim();
      if (inner) out.push(inner);
      i = j + 1;
    } else {
      i++;
    }
  }
  return out;
}

/**
 * Evaluate a command for the AI-exec (autonomous agent) profile.
 * @param {string} command
 * @param {number} [depth] 内嵌命令递归深度（防无限嵌套）
 * @param {string} [tier]  档位：'open' 时跳过严格校验（仅 local 模式 open 档可达）
 * @returns {{ allowed: boolean, reason?: string, mode?: 'shell'|'strict', base?: string, args?: string[] }}
 */
function evaluateAiExec(command, depth = 0, tier) {
  // open 档（仅 local 模式 maxTier='open' 时可达）：跳过 aiExec 严格 allowlist
  // 注意：open 档不经过 bus.emit（审计事件），因 open 档语义 = 完全放行，无需逐条审计
  if (tier === 'open') {
    return { allowed: true, mode: 'shell', base: aiExecBaseOf(command), args: [] };
  }
  const result = evaluateAiExecInternal(command, depth);
  bus.emit('policy:ai-exec-checked', { command, result });
  return result;
}

function evaluateAiExecInternal(command, depth = 0) {
  if (depth > 4) return { allowed: false, reason: 'command substitution nesting too deep' };
  const trimmed = (command || '').trim();
  if (!trimmed) return { allowed: false, reason: 'Empty command' };
  const strict = process.env.HESI_AI_EXEC_STRICT === '1';
  const allow = new Set([...AI_EXEC_ALLOWLIST, ...aiExecAllowExtra()]);

  // Phase3: 引号感知分段，逐段校验 base 在 allowlist 且未命中 deny。
  // 修复「只校验首命令」漏洞：链式后续命令此前完全不查 allowlist，可借首命令放行逃过。
  const segments = splitShellSegments(trimmed);
  for (const segRaw of segments) {
    const seg = segRaw.trim();
    if (!seg) continue;
    // 批次C-2（审查v4 #7c）：$()/反引号内嵌命令段递归校验（防 echo "$(ls /etc)" 绕过）
    for (const inner of extractCommandSubstitutions(seg)) {
      const innerCheck = evaluateAiExecInternal(inner, depth + 1);
      if (!innerCheck.allowed) return innerCheck;
    }
    const segBase = aiExecBaseOf(seg);
    if (!allow.has(segBase)) {
      return { allowed: false, reason: `Segment '${seg}' (base '${segBase}') is not permitted for AI execution (not in allowlist)` };
    }
    // 枚举逃逸兜底：只读枚举命令禁止带工作区外绝对路径参数（如 `ls /usr/bin`、`find /`）。
    if (AI_EXEC_ENUM_COMMANDS.has(segBase) && segmentHasAbsPathArg(seg)) {
      return { allowed: false, reason: `Segment '${seg}' (base '${segBase}') enumerates a workspace-external absolute path — not permitted for AI execution` };
    }
    if (AI_EXEC_DENY.some((pat) => matchesEntry(pat, seg))) {
      return { allowed: false, reason: `Segment '${seg}' (base '${segBase}') is blocked by AI-exec security policy` };
    }
  }

  if (strict) {
    // no-shell: reject any shell metachar, then run via execFile (array args)
    if (/[;&|`$()<>#\n\r]/.test(trimmed)) {
      return { allowed: false, reason: 'Shell metacharacters are not allowed in strict AI-exec mode' };
    }
    const args = trimmed.split(/\s+/).slice(1);
    return { allowed: true, mode: 'strict', base: aiExecBaseOf(trimmed), args };
  }
  return { allowed: true, mode: 'shell', base: aiExecBaseOf(trimmed), args: [] };
}

let _policy = null;

/**
 * Load policy from disk. Falls back to defaults.
 *
 * NOTE: Reads QCLI_POLICY_PATH from process.env directly (not from
 * config.policyPath) so that tests can change the env var at runtime
 * and the policy engine picks it up correctly on each call to loadPolicy().
 */
function loadPolicy() {
  if (_policy) return _policy;

  const envPath = process.env.QCLI_POLICY_PATH;
  const policyPath = (envPath || config.policyPath) || path.join(process.cwd(), ".cli-q-policy.json");

  try {
    if (fs.existsSync(policyPath)) {
      const raw = fs.readFileSync(policyPath, "utf-8");
      const parsed = JSON.parse(raw);
      _policy = {
        ...DEFAULT_POLICY,
        ...parsed,
        commands: {
          ...DEFAULT_POLICY.commands,
          ...(parsed.commands || {}),
          // 安全基线不可被 operator 文件整体覆盖：默认 blocklist 与文件 blocklist 取并集，
          // 确保破坏性/服务控制等防护在任何 .cli-q-policy.json 下都生效（CLI Agent 防御 L2）。
          blocklist: Array.from(new Set([
            ...(DEFAULT_POLICY.commands.blocklist || []),
            ...((parsed.commands && parsed.commands.blocklist) || []),
          ])),
        },
        filesystem: { ...DEFAULT_POLICY.filesystem, ...(parsed.filesystem || {}) },
        sessions: { ...DEFAULT_POLICY.sessions, ...(parsed.sessions || {}) },
      };
      console.error(`[Policy] Loaded from ${policyPath}`);
      return _policy;
    }
  } catch (err) {
    console.error(`[Policy] Failed to load ${policyPath}: ${err.message}`);
  }

  _policy = { ...DEFAULT_POLICY };
  return _policy;
}

/**
 * Check if a command is allowed by policy.
 * @param {string} command - The full command string
 * @param {{ profile?: 'aiExec'|'destructiveOnly', tier?: string }} [options]
 *        - 'aiExec'          : stricter AI-agent allowlist (routes/tools.js、AI 终端工具)
 *        - 'destructiveOnly' : 只套破坏性 blocklist，跳过 allowlist（G8）。
 *          用于「固定二进制 + 业务子命令」的执行面（如 workbuddy_execute 的
 *          "jobs search --limit 5"）：这类子命令不是原生 shell，套 allowlist 会
 *          把正常业务操作全部误杀，但破坏性模式（mkfs / rm -rf / 关机等）仍须拦。
 *        - tier: 'open' 时跳过所有策略（仅保留破坏性兜底），仅 local 模式 open 档可达
 *        - 省略：面向运维可自定义的终端策略
 * @returns {{ allowed: boolean, reason?: string }}
 */
function checkCommand(command, options = {}) {
  // open 档（仅 local 模式 maxTier='open' 时可达）：仅保留破坏性兜底，其余全部放行
  if (options && options.tier === 'open') {
    const hardCoreBlock = DEFAULT_POLICY.commands.blocklist.some((b) => matchesEntry(b, command));
    if (hardCoreBlock) {
      const cmdName = String(command).trim().split(/\s+/)[0];
      return { allowed: false, reason: `Command '${cmdName}' matches a hard-core destructive pattern` };
    }
    return { allowed: true };
  }
  const result = checkCommandInternal(command, options);
  bus.emit('policy:command-checked', { command, result, profile: options && options.profile });
  return result;
}

function checkCommandInternal(command, options = {}) {
  const policy = loadPolicy();

  // ── destructiveOnly：无视 mode，恒查破坏性 blocklist ──
  // 注意不能在 permissive 时提前 return —— 该 profile 的语义就是「最低限度的
  // 破坏性兜底」，其调用方（MCP 能力闸门）依赖它在任何 mode 下都生效。
  if (options && options.profile === "destructiveOnly") {
    const list = (policy.commands && policy.commands.blocklist && policy.commands.blocklist.length)
      ? policy.commands.blocklist
      : DEFAULT_POLICY.commands.blocklist;
    const hit = list.find((b) => matchesEntry(b, command));
    if (hit) {
      const cmdName = String(command).trim().split(/\s+/)[0];
      return { allowed: false, reason: `Command '${cmdName}' matches a destructive pattern (${hit})` };
    }
    return { allowed: true };
  }

  if (!policy.commands || policy.commands.mode === "permissive") {
    return { allowed: true };
  }

  // ── AI-exec profile: stricter, allowlist-based gate ──
  // Autonomous agents run through an allowlist of base commands + a destructive
  // deny-list (see evaluateAiExec). This closes the arbitrary-binary-execution
  // hole that a pure blocklist (incl. `sh -c`, `node -e`, `python -c`) could
  // bypass, while preserving shell features so the agent can code.
  if (options && options.profile === "aiExec") {
    const r = evaluateAiExec(command);
    return { allowed: r.allowed, reason: r.reason };
  }

  const cmdName = command.trim().split(/\s+/)[0];

  if (policy.commands.mode === "allowlist") {
    const allowed = policy.commands.allowlist.some((a) => matchesEntry(a, command));
    if (!allowed) {
      return { allowed: false, reason: `Command '${cmdName}' is not in the allowlist` };
    }
  }

  if (policy.commands.mode === "blocklist") {
    const blocked = policy.commands.blocklist.some((b) => matchesEntry(b, command));
    if (blocked) {
      return { allowed: false, reason: `Command '${cmdName}' is blocked by security policy` };
    }
  }

  return { allowed: true };
}

/**
 * Check if a file path is allowed for read/write.
 * @param {string} filePath - Absolute or relative file path
 * @returns {{ allowed: boolean, reason?: string }}
 */
function checkFilePath(filePath) {
  const policy = loadPolicy();
  if (!policy.filesystem) return { allowed: true };
  const roots = (policy.filesystem.allowedPaths || []).map((p) => path.resolve(p));
  // 空白名单（allowedPaths: []）= 放行；非空则必须命中其中一个白名单根（保持既有语义）。
  if (roots.length === 0) return { allowed: true };

  // H1：统一走 path-guard —— 既防兄弟目录前缀绕过（BUG-3），又对符号链接 /
  // Windows junction 解析后的真实路径重新做 roots 复判，杜绝链接逃逸。
  const res = resolveAndCheck(filePath, { roots, deny: [] });
  if (!res.ok) {
    return { allowed: false, reason: `File '${filePath}' is outside the allowed paths (${res.reason})` };
  }

  // Check block extensions
  const ext = path.extname(res.resolved).toLowerCase();
  if (policy.filesystem.blockExtensions.includes(ext)) {
    return { allowed: false, reason: `File extension '${ext}' is blocked by policy` };
  }

  return { allowed: true };
}

/**
 * Reload policy from disk (for hot-reload).
 */
function reloadPolicy() {
  _policy = null;
  return loadPolicy();
}

// Initialize on load
loadPolicy();

module.exports = { checkCommand, checkFilePath, loadPolicy, reloadPolicy, matchesEntry, evaluateAiExec, splitShellSegments, aiExecBaseOf };
