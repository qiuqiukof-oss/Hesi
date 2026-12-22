/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plan shell 平台适配（POSIX shell 解析 / WSL 路径 / Windows 重写）
//
// 从 run-plan.js 拆出（阶段 1，2026-08-06）。
// resolveShell 进程级缓存（_resolvedShellCache）随函数搬入本模块，
// 保持「进程内只探测一次」的语义不变。
// 依赖仅 Node 内置（child_process / fs / path / os），无项目内部依赖。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync } = require('child_process');

/**
 * Plan C：cwd 延续——从步骤命令中解析「顶层无条件 cd」目标，作为后续步骤的 cwd。
 *
 * 仅识别：行首 `cd <path>`、或语句分隔符（换行 / && / ;）后的 `cd <path>`。
 * 跳过：heredoc 块内的 cd（被写入文件的数据）、管道（|）后的 cd（子 shell）、
 * 控制结构（if/while/for/(/{/function）后的 cd（语义不确定）。
 * 解析出的目标目录必须真实存在才生效（与 shell 行为一致）；否则不改 cwd。
 * 解析不确定时返回 null（沿用上一步 cwd）。
 *
 * @param {string} action 步骤命令
 * @param {string} baseCwd 当前 cwd（解析相对路径的基准）
 * @returns {string|null} 新的 cwd（归一化为正斜杠）或 null
 */
function deriveWorkdir(action, baseCwd) {
  if (!action || typeof action !== 'string') return null;
  // 1) 剥离 heredoc 块（内容是被写入文件的数据，其中的 cd 不是切换目录）
  const stripped = action.replace(/<<\s*['"]?([A-Za-z_][\w-]*)['"]?[\s\S]*?^([ \t]*)\1[ \t]*$/gm, ' ');
  // 2) 按语句边界切分（换行 / && / ;）。不切 ||（条件 cd 跳过）也不切 |（管道）
  const statements = stripped.split(/\r?\n|&&|;/);
  let cwd = baseCwd;
  let changed = false;
  for (const raw of statements) {
    const stmt = raw.trim();
    if (!stmt) continue;
    // 仅处理「语句以 cd 开头」的顶层 cd
    const m = stmt.match(/^cd\s+(?:'([^']+)'|"([^"]+)"|(\S+))/);
    if (!m) continue;
    const p = m[1] || m[2] || m[3];
    if (!p) continue;
    if (p === '-' || p === '~' || p === '$HOME') continue; // 切换到 home / 上一目录 → 跳过
    let resolved;
    if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/')) {
      // 绝对路径（含 MSYS /tmp、/c/x）
      if (p === '/tmp' || p.startsWith('/tmp/')) {
        resolved = path.join(os.tmpdir(), p.slice(4).replace(/^[/\\]+/, ''));
      } else {
        const dm = p.match(/^\/([a-zA-Z])\/(.*)$/);
        if (dm) resolved = path.join(`${dm[1].toUpperCase()}:\\`, dm[2].replace(/\//g, '\\'));
        else resolved = path.resolve(cwd, p.replace(/^\/+/, '')); // Unix 风格绝对 → 视为项目根相对
      }
    } else {
      resolved = path.resolve(cwd, p);
    }
    if (resolved && fs.existsSync(resolved)) {
      cwd = resolved.replace(/\\/g, '/');
      changed = true;
    }
  }
  return changed ? cwd : null;
}

/**
 * 解析当前平台可用的 POSIX 兼容 shell（bash/sh）。
 *
 * Windows 下**不再「首个命中即返回」**，而是对全部候选 bash 做**能力打分择优**：
 * 收集 PATH（where）+ 环境变量构造的全部候选，逐个探测其可达命令目录下
 * 关键命令（sleep/chmod/curl/kill 等验收脚本标配）覆盖率，选覆盖率最高者。
 * 这样可避开 WorkBuddy 内嵌的「精简版 PortableGit（仅 84 命令，缺 sleep/curl/kill）」，
 * 而优先选用本机完整的 Git for Windows。
 *
 * 结果进程级缓存（_resolvedShellCache），避免每步重复探测。
 *
 * @returns {{ shell: string, foundVia?: string, missingCmds?: string[] }}
 */
let _resolvedShellCache = null;
function resolveShell() {
  if (process.platform !== 'win32') return { shell: '/bin/sh', foundVia: 'posix-default' };
  if (_resolvedShellCache) return _resolvedShellCache;

  const existsSync = fs.existsSync;

  // ── 候选路径：全部由环境变量动态构造，绝不写死盘符/安装目录 ──
  // 注意：WSL bash（System32\bash.exe）是 Windows「应用执行别名」，不是真正的 .exe 文件。
  // Node.js 直接 spawn 它会 ENOENT，必须通过 cmd.exe 中转。因此放在最后。
  const env = process.env;
  const REAL_BASH_PATHS = [
    // Git for Windows — 用环境变量动态定位（ProgramFiles/ProgramFiles(x86)/LOCALAPPDATA）
    path.join(env.ProgramFiles || '', 'Git', 'bin', 'bash.exe'),
    path.join(env['ProgramFiles(x86)'] || '', 'Git', 'bin', 'bash.exe'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
    // WorkBuddy 内嵌 PortableGit（路径相对 USERPROFILE，跨机器一致，非用户环境特定）
    path.join(env.USERPROFILE || '', '.workbuddy', 'vendor', 'PortableGit', 'usr', 'bin', 'bash.exe'),
    path.join(env.USERPROFILE || '', '.workbuddy', 'vendor', 'PortableGit', 'bin', 'bash.exe'),
    // Scoop（默认在 USERPROFILE/scoop，也支持 SCOOP 环境变量覆盖）
    path.join(env.SCOOP || env.USERPROFILE || '', 'scoop', 'shims', 'bash.exe'),
    // MSYS2 / Cygwin — 可选环境变量（用户自行设置，避免写死 C:\\msys64 等）
    path.join(env.MSYS2_ROOT || '', 'usr', 'bin', 'bash.exe'),
    path.join(env.CYGWIN_ROOT || '', 'bin', 'bash.exe'),
  ].filter(Boolean);

  // WSL bash 放在最后（仅当没有真实 bash 可用时才考虑）
  const WSL_BASH_PATH = path.join(
    env.SystemRoot || env.WINDIR || 'C:\\Windows', 'System32', 'bash.exe'
  );

  // 关键命令集：验收脚本（起服务→sleep 等待→curl 冒烟→kill 清理）标配；
  // 精简版 PortableGit 恰好缺 sleep/chmod/curl/kill，是本次打分的核心区分点
  const KEY_CMDS = ['sleep', 'chmod', 'curl', 'kill', 'sed', 'awk', 'grep', 'find', 'xargs', 'tar'];

  // 给定 bash.exe 路径，返回其可达命令目录（覆盖 Git for Windows 与 PortableGit 两种布局）
  // 额外纳入 Windows System32（curl 等系统内置命令所在地，bash 运行时 PATH 可达），
  // 仅用于命令覆盖率统计与缺失报告，不影响打分择优的正确性。
  function cmdSearchDirs(bashPath) {
    const bashDir = path.dirname(bashPath);
    const dirs = [bashDir, path.join(bashDir, '..', 'usr', 'bin')];
    const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    if (sysRoot) {
      dirs.push(path.join(sysRoot, 'System32'));
      dirs.push(path.join(sysRoot, 'Sysnative'));
    }
    return dirs;
  }

  // 直接 spawn 验证：Node.js 必须能直接 spawn 该路径（排除 WSL 应用执行别名）
  // 注意：必须走 execFileSync（不经 shell），否则含空格路径（如 C:\Program Files\...）
  // 会被 cmd.exe /c 按空格拆词 → "C:\Program 不是内部或外部命令"。这正是旧实现
  // 永远选不到完整 Git for Windows（路径含空格）而退化为精简 PortableGit 的根因。
  function canSpawn(shellCmd) {
    if (!existsSync(shellCmd)) return false;
    try {
      execFileSync(shellCmd, ['--version'], { encoding: 'utf8', timeout: 3000, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }

  // 对单个候选 bash 打分：可 spawn（非 WSL 别名）+ 关键命令覆盖率
  function scoreShell(bashPath) {
    if (!canSpawn(bashPath)) return -1;
    const dirs = cmdSearchDirs(bashPath);
    let score = 0;
    for (const cmd of KEY_CMDS) {
      for (const d of dirs) {
        if (existsSync(path.join(d, `${cmd}.exe`)) || existsSync(path.join(d, cmd))) {
          score++;
          break;
        }
      }
    }
    return score;
  }

  /** 用 where 查找（纯动态，依赖用户 PATH），自动跳过 WSL bash（非真实 .exe） */
  function findInPath(name) {
    try {
      const out = execSync(`where ${name}`, { encoding: 'utf8', timeout: 3000, stdio: 'pipe' });
      const candidates = out.trim().split(/\r?\n/);
      // 过滤掉 WSL bash（应用执行别名，Node.js 无法直接 spawn）
      const real = candidates.filter((c) => !isWslBashPath(c));
      return real[0] || null; // 返回第一个非 WSL 匹配
    } catch {
      return null;
    }
  }

  // 收集全部候选（PATH where 全部结果 + env 构造路径），去重保序
  const candidates = [];
  for (const name of ['bash', 'sh']) {
    try {
      const out = execSync(`where ${name}`, { encoding: 'utf8', timeout: 3000, stdio: 'pipe' });
      for (const raw of out.trim().split(/\r?\n/)) {
        const c = raw.trim();
        if (c && !isWslBashPath(c)) candidates.push(c);
      }
    } catch { /* PATH 中无此命令，跳过 */ }
  }
  for (const p of REAL_BASH_PATHS) candidates.push(p);
  const uniqueCandidates = [...new Set(candidates)];

  // 打分择优：严格大于才更新 → 同分保留先出现的候选（REAL_BASH_PATHS 已把完整 Git 放前）
  let best = null;
  let bestScore = -1;
  for (const c of uniqueCandidates) {
    const s = scoreShell(c);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  }

  if (best && bestScore >= 0) {
    const dirs = cmdSearchDirs(best);
    const missing = KEY_CMDS.filter(
      (cmd) => !dirs.some((d) => existsSync(path.join(d, `${cmd}.exe`)) || existsSync(path.join(d, cmd)))
    );
    console.log(
      `[resolveShell] 选定 ${best}（关键命令 ${bestScore}/${KEY_CMDS.length}${missing.length ? `，缺失: ${missing.join(',')}` : ''}）`
    );
    return (_resolvedShellCache = { shell: best, foundVia: 'scored', missingCmds: missing });
  }

  // ── 兜底：无可用真实 bash 时，退回 WSL / cmd（保持原行为） ──
  // 纯命令名再试一次（可能 PATH 在不同上下文有差异）
  for (const name of ['bash', 'sh']) {
    if (canSpawn(name)) {
      const where = findInPath(name);
      if (where && isWslBashPath(where)) {
        console.log(`[resolveShell] ${name} 解析为 WSL bash (${where})，将通过 cmd.exe 中转`);
        return (_resolvedShellCache = { shell: name, foundVia: 'bare-name-wsl', isWsl: true });
      }
      console.log(`[resolveShell] 找到 ${name}: via bare name fallback`);
      return (_resolvedShellCache = { shell: name, foundVia: 'bare-name', isWsl: false });
    }
  }

  // WSL bash 兜底（仅当没有真实 bash 可用时，须通过 cmd.exe 中转）
  if (existsSync(WSL_BASH_PATH)) {
    console.log(`[resolveShell] 仅找到 WSL bash: ${WSL_BASH_PATH}（将通过 cmd.exe 中转）`);
    return (_resolvedShellCache = { shell: WSL_BASH_PATH, foundVia: 'wsl-fallback', isWsl: true });
  }

  console.warn('[resolveShell] 未找到 bash/sh，将使用 cmd.exe（heredoc 等语法将被自动重写）');
  return (_resolvedShellCache = { shell: 'cmd.exe', foundVia: 'cmd-fallback', isWsl: false });
}

/**
 * 检测给定路径是否为 WSL bash（应用执行别名，非真实 .exe）。
 * WSL bash 不能被 Node.js 直接 spawn（ENOENT），必须通过 cmd.exe 中转。
 *
 * @param {string} shellPath
 * @returns {boolean}
 */
function isWslBashPath(shellPath) {
  const normalized = shellPath.replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/system32/') && (normalized.includes('bash.exe') || normalized.endsWith('/bash'));
}

/**
 * 检测 shell 是否为 WSL bash（C:\Windows\System32\bash.exe），
 * 若是，将 Windows 路径转换为 /mnt/c/... 格式供 WSL 使用。
 *
 * @param {string} shellPath resolveShell 返回的 shell 路径
 * @param {string} winPath 需要转换的 Windows 风格路径
 * @returns {string} 转换后的路径（非 WSL bash 原样返回）
 */
function maybeConvertToWslPath(shellPath, winPath) {
  // WSL bash 特征：安装在 System32 目录下（Git Bash 在 ProgramFiles/AppData 等）
  const normalizedShell = shellPath.replace(/\\/g, '/').toLowerCase();
  if (normalizedShell.includes('/system32/') && normalizedShell.includes('bash')) {
    // C:\Users\xxx → /mnt/c/Users/xxx
    // D:\Projects\xxx → /mnt/d/Projects/xxx
    let wsl = winPath.replace(/\\/g, '/');
    const driveMatch = wsl.match(/^([a-z]):\//i);
    if (driveMatch) {
      wsl = `/mnt/${driveMatch[1].toLowerCase()}/${wsl.slice(driveMatch[0].length)}`;
      console.log(`[WSL Path] ${winPath} → ${wsl}`);
      return wsl;
    }
  }
  return winPath;
}

/**
 * 检测命令是否包含 cmd.exe 不支持的 POSIX 语法（heredoc、$(( )) 等）。
 * 若检测到且当前 shell 为 cmd.exe，返回重写后的命令；否则原样返回。
 *
 * @param {string} command 原始命令
 * @param {string} shell 当前使用的 shell
 * @returns {string} 可能被重写的命令
 */
function rewriteForWindows(command, shell) {
  if (shell !== 'cmd.exe') return command;
  // heredoc 检测: cat << 'EOF' 或 cat << EOF 或 cat >file << 'DELIM'
  const HEREDOC_RE = /<<-?\s*['"]?(\w+)['"]?/;
  if (!HEREDOC_RE.test(command)) return command;

  // 简单重写策略：用 PowerShell 替代执行（PowerShell 支持 heredoc 语法 @"..."@）
  // 或者更安全地：提示用户此命令需要 bash
  console.warn('[rewriteForWindows] 命令包含 heredoc 语法，但仅有 cmd.exe 可用，尝试通过 PowerShell 执行');
  return `powershell -NoProfile -Command "${command.replace(/"/g, '\\"')}"`;
}

module.exports = {
  deriveWorkdir,
  resolveShell,
  isWslBashPath,
  maybeConvertToWslPath,
  rewriteForWindows,
};
