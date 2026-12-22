/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// AI Tools Route — Terminal command execution + File I/O
// These are stateless helpers that AI agents can invoke.
// ============================================================
const express = require('express');
const { exec, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
// G1（接口对齐）：命令级策略统一经 policy-service 转发（原直连 mcp/security/policy）
const { evaluateAiExec } = require('../lib/policy-service');
const { getWorkspace, resolveToolBaseDir, getSharedRoots } = require('../lib/workspace');
// G1（接口对齐）：档位级策略统一经 policy-service 转发（原直连 lib/permission-tier）
const { resolveTier, execScopeDecision } = require('../lib/policy-service');
const { isInternalRequest } = require('../lib/internal-token');
// H1 符号链接逃逸：所有文件边界校验收口到 path-guard（统一 realpath + 前缀复判）
const { resolveAndCheck } = require('../lib/path-guard');
// Windows 命令输出字节解码：CP936(GBK) → UTF-8 正确还原（中文文件名不再乱码）
const { decodeCommandOutput } = require('../lib/terminal-encoding');
// Phase 2：文件写类副作用快照（挂到当前轮检查点，供多轮回滚还原）
const MemoryStore = require('../lib/memory');

// ── Config ──
// WORKSPACE is now dynamic (see lib/workspace.js) — read via getWorkspace().
const MAX_OUTPUT_SIZE = 512 * 1024; // 512KB max output
const EXEC_TIMEOUT = 120000; // 120s default timeout

/**
 * Check if a command string is considered safe to execute by an AI agent.
 *
 * Delegates to the canonical policy engine (mcp/security/policy.js) using the
 * stricter 'aiExec' profile, so the matching algorithm and blocklist live in a
 * single module shared with the terminal/PTY layer.
 * Returns { allowed: boolean, reason: string }.
 */
function isSafeCommand(command) {
  return evaluateAiExec(command);
}

/**
 * Check if a filename extension is safe for upload.
 * Returns { allowed: boolean, reason: string }.
 */
function isAllowedUploadExt(filename) {
  const ALLOWED_EXTENSIONS = new Set([
    '.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp',
    '.mp4', '.webm', '.mov',
    '.pdf',
    // 办公格式（2026-08-15 权限平衡方案阶段二 E 扩展：员工可传常见办公文件；
    // 取回走 /api/uploads 强制附件下载，不会内联执行）
    '.zip', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    // 文本 / 代码文件（用户可在对话框发送给 AI 阅读）
    '.txt', '.md', '.markdown', '.json', '.csv', '.log', '.js', '.mjs', '.ts', '.tsx', '.jsx',
    '.py', '.yaml', '.yml', '.xml', '.html', '.htm', '.css', '.scss', '.sh', '.bash', '.sql',
    '.java', '.go', '.rs', '.c', '.cpp', '.h', '.hpp', '.rb', '.php', '.swift', '.kt', '.lua',
  ]);
  const ext = path.extname(filename).toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

/**
 * Safely resolve a file path within the workspace.
 * Prevents directory traversal AND symlink/junction escape (report H1).
 * @param {string} userPath - relative (or absolute) path to resolve
 * @param {string} [baseDir] - scope root (default: global workspace). For non-admin
 *        AI tools this is the account's personal sandbox (data/user-workspaces/<uid>).
 * @param {object} [opts]
 * @param {boolean} [opts.isWrite] - if true, also refuse to write through a symlink
 */
function safeResolve(userPath, baseDir, opts = {}) {
  const ws = baseDir || getWorkspace();
  // 2026-08-15 权限平衡方案阶段二 A：允许根 = 工作区 + 团队共享区（HESI_SHARED_ROOTS，默认空）
  const roots = [ws, ...getSharedRoots()];
  const result = resolveAndCheck(userPath, {
    base: ws,
    roots,
    isWrite: !!opts.isWrite,
  });
  if (!result.ok) {
    // 错误信息含 "denied" → 下游 catch 映射为 403（fail-closed）
    const err = new Error(`Path denied: ${result.reason || 'invalid path'}`);
    err.code = result.code;
    throw err;
  }
  return result.resolved;
}

/**
 * 作用域根目录解析（信任边界）—— 供 /tools/* 各端点统一收口。
 *
 * 设计（见 .workbuddy/11/A-B文件工具沙箱-实施方案.md）：
 *  - 内部请求（isInternalRequest 为真）：来自本进程 AI 工具（exec_terminal /
 *    filesystem）经 internal-api 回调，已携带服务端按 userId 算好的 baseDir，
 *    可信采信（body.baseDir 或 query.baseDir，二者皆可能）。
 *  - 外部/非内部请求（浏览器或任意进程直连）：**忽略任何 body.baseDir/query.baseDir**，
 *    按登录身份用 resolveToolBaseDir 强制重算，杜绝伪造 baseDir 越权逃逸到全局。
 */
function baseDirFor(req) {
  if (isInternalRequest(req)) {
    const b = (req.body && req.body.baseDir) || (req.query && req.query.baseDir);
    if (typeof b === 'string' && b.length) return b;
  }
  const u = (req && req.user) || {};
  return resolveToolBaseDir({ role: u.role, userId: u.id });
}

/**
 * Create an Express router for AI tool endpoints.
 * @returns {express.Router}
 */
function createRouter() {
  const router = express.Router();

  // ──────────────────────────────────────────────
  // POST /api/tools/exec — Execute a terminal command
  // Body: { command, timeout?, cwd? }
  // Returns: { stdout, stderr, exitCode, duration }
  // ──────────────────────────────────────────────
  router.post('/tools/exec', async (req, res) => {
    const { command, timeout, cwd, tier } = req.body;

    if (!command || typeof command !== 'string' || command.trim().length === 0) {
      return res.status(400).json({ error: 'command is required' });
    }

    // ── 档位判定（服务端权威）──
    // tier 只在「本进程内部自调用」时才被采信：exec_terminal 会先用
    // lib/permission-tier 完成档位校验，再回调本端点并透传已判定的档位。
    // 其它来源（浏览器、本机任意进程）即便自带 tier=open 也一律按 default 处理，
    // 否则请求体自称即可跳过命令黑名单 + 任意绝对路径 cwd（本地提权）。
    // env HESI_PERM_TIER 的强制档位在 resolveTier 内部优先生效（只降不升的兜底）。
    const requestedTier = isInternalRequest(req) && typeof tier === 'string' ? tier : 'default';
    const tierCfg = resolveTier({ mode: requestedTier }, { role: req.user && req.user.role });
    const tierId = tierCfg.tier;

    // 作用域（cwd）：统一交给 execScopeDecision —— default 限工作区、
    // deny 只拦禁区、open 不限。不再对非默认档裸 path.resolve。
    // workspace 基准改用 baseDirFor(req)（非 admin 为个人沙箱，admin 为全局），
    // 与 exec_terminal 自算的作用域一致，修复非 admin 终端被 403 拦截的隐藏 bug。
    const scope = execScopeDecision(tierCfg, {
      command,
      cwd,
      workspace: baseDirFor(req),
    });
    if (!scope.allowed) {
      return res.status(403).json({ error: scope.reason, command });
    }
    const execCwd = scope.resolvedCwd;

    // 命令黑名单：open 档（仅 local 模式 + admin 回环可达）放开；其余档位一律校验。
    // ⚠ open 档语义 = "所有功能"：跳过命令黑名单 + 不限 cwd 目录，等同于完全不受限的命令执行。
    // 这是 by design —— open 档仅在 AUTH_MODE=local 时可达，企业模式 maxTier='default' 不可达。
    // deny 档在 exec_terminal 侧已校验过一次，这里重复判定结果一致，不会误拦。
    const safety = tierId !== 'open' ? isSafeCommand(command) : null;
    if (safety && !safety.allowed) {
      return res.status(403).json({ error: safety.reason, command });
    }

    const startTime = Date.now();

    try {
      const result = await new Promise((resolve, reject) => {
        const child = safety && safety.mode === 'strict'
          ? execFile(
              safety.base,
              safety.args,
              {
                cwd: execCwd,
                timeout: Math.min(timeout || EXEC_TIMEOUT, 300000),
                maxBuffer: MAX_OUTPUT_SIZE,
                windowsHide: true,
                encoding: 'buffer',
              },
              (error, stdout, stderr) => {
                resolve({
                  stdout: decodeCommandOutput(stdout),
                  stderr: decodeCommandOutput(stderr),
                  exitCode: error ? (error.code || error.status || 1) : 0,
                  error: error ? error.message : null,
                });
              }
            )
          // eslint-disable-next-line no-restricted-syntax -- P0-gated: `command` is validated by evaluateAiExec() (allowlist + destructive deny) in isSafeCommand() for every tier except `open`; the `open` tier is reachable only from an in-process internal call (lib/internal-token) that has already run the tier check, and it is an explicit user opt-in ("开放所有能力"). Strict mode uses execFile above.
          : exec(
              command,
              {
                cwd: execCwd,
                timeout: Math.min(timeout || EXEC_TIMEOUT, 300000),
                maxBuffer: MAX_OUTPUT_SIZE,
                windowsHide: true,
                encoding: 'buffer',
              },
              (error, stdout, stderr) => {
                resolve({
                  stdout: decodeCommandOutput(stdout),
                  stderr: decodeCommandOutput(stderr),
                  exitCode: error ? (error.code || error.status || 1) : 0,
                  error: error ? error.message : null,
                });
              }
            );
        // Surface process errors (e.g. ENOENT in strict mode) as a 500.
        child.on('error', (err) => reject(err));
      });

      const duration = Date.now() - startTime;

      return res.json({
        command,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        duration,
        truncated: result.stdout.length + result.stderr.length >= MAX_OUTPUT_SIZE,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // GET /api/tools/read-file — Read a file
  // Query: ?path=relative/path/to/file&encoding=utf8
  // ──────────────────────────────────────────────
  router.get('/tools/read-file', async (req, res) => {
    const filePath = req.query.path;
    const encoding = req.query.encoding || 'utf8';

    if (!filePath) {
      return res.status(400).json({ error: 'path query parameter is required' });
    }

    try {
      const resolved = safeResolve(filePath, baseDirFor(req));

      // Check file exists
      if (!fs.existsSync(resolved)) {
        return res.status(404).json({ error: `File not found: ${filePath}` });
      }

      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        return res.status(400).json({ error: `Not a file: ${filePath}` });
      }

      // Size limit: 10MB for text files
      if (stat.size > 10 * 1024 * 1024) {
        return res.status(413).json({ error: 'File too large (max 10MB)' });
      }

      const content = fs.readFileSync(resolved, encoding);
      const ext = path.extname(resolved).toLowerCase();
      const language = getLanguageFromExt(ext);

      return res.json({
        path: filePath,
        resolved,
        size: stat.size,
        encoding,
        language,
        content,
      });
    } catch (err) {
      const status = err.message.includes('denied') ? 403 : 500;
      return res.status(status).json({ error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // POST /api/tools/write-file — Write to a file
  // Body: { path, content, encoding? }
  // ──────────────────────────────────────────────
  router.post('/tools/write-file', async (req, res) => {
    const { path: filePath, content, encoding } = req.body;

    if (!filePath || content === undefined) {
      return res.status(400).json({ error: 'path and content are required' });
    }

    try {
      const resolved = safeResolve(filePath, baseDirFor(req), { isWrite: true });

      // Ensure parent directory exists
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const enc = encoding || 'utf-8';
      // Phase 2：写前快照原文件，挂到「当前轮检查点」的 sideEffects（供多轮回滚还原文件）。
      // 仅在记忆会话下生效；失败静默降级，绝不阻断正常写文件。
      const sessionId = req.body && req.body.sessionId;
      if (sessionId && MemoryStore.enabled) {
        try {
          let isNew = false;
          let before = '';
          if (fs.existsSync(resolved)) {
            before = fs.readFileSync(resolved, enc);
          } else {
            isNew = true;
          }
          MemoryStore.recordSideEffect(sessionId, resolved, before, isNew);
        } catch (snapErr) {
          console.warn('[write-file] side-effect snapshot skipped (non-fatal):', snapErr && snapErr.message);
        }
      }
      fs.writeFileSync(resolved, String(content), enc);

      return res.json({
        path: filePath,
        resolved,
        size: Buffer.byteLength(String(content), enc),
        written: true,
      });
    } catch (err) {
      const status = err.message.includes('denied') ? 403 : 500;
      return res.status(status).json({ error: err.message });
    }
  });

  // ──────────────────────────────────────────────
  // GET /api/tools/list-dir — List directory contents
  // Query: ?dir=relative/path&depth=1
  // ──────────────────────────────────────────────
  router.get('/tools/list-dir', async (req, res) => {
    const dirPath = req.query.dir || '.';
    const depth = Math.min(parseInt(req.query.depth) || 1, 3); // max depth 3

    try {
      const baseDir = baseDirFor(req);
      const resolved = safeResolve(dirPath, baseDir);

      if (!fs.existsSync(resolved)) {
        return res.status(404).json({ error: `Directory not found: ${dirPath}` });
      }

      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        return res.status(400).json({ error: `Not a directory: ${dirPath}` });
      }

      const entries = listDirRecursive(resolved, depth, 0, baseDir);

      return res.json({
        path: dirPath,
        resolved,
        entries,
        total: entries.length,
      });
    } catch (err) {
      const status = err.message.includes('denied') ? 403 : 500;
      return res.status(status).json({ error: err.message });
    }
  });

  return router;
}

/**
 * Recursively list directory contents up to a max depth.
 * @param {string} baseDir - scope root used to compute relative paths returned to caller
 */
function listDirRecursive(dirPath, maxDepth, currentDepth, baseDir) {
  const entries = [];
  const root = baseDir || getWorkspace();
  try {
    const items = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const item of items) {
      // Skip hidden files and node_modules
      if (item.name.startsWith('.') || item.name === 'node_modules') continue;

      const fullPath = path.join(dirPath, item.name);
      const relativePath = path.relative(root, fullPath);

      const entry = {
        name: item.name,
        path: relativePath,
        type: item.isDirectory() ? 'directory' : 'file',
      };

      if (item.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          entry.size = stat.size;
          entry.ext = path.extname(item.name).toLowerCase();
        } catch (e) { console.debug('[Tools] stat entry:', e?.message); }
      }

      entries.push(entry);

      if (item.isDirectory() && currentDepth < maxDepth) {
        // 批次A-7（审查v4）：递归必须透传 baseDir，否则嵌套层 path.relative 落回
        // 全局工作区（非 admin 沙箱内路径显示错位/越界）。
        const sub = listDirRecursive(fullPath, maxDepth, currentDepth + 1, baseDir);
        entries.push(...sub);
      }
    }
  } catch { /* permission denied, skip */ }
  return entries;
}

function getLanguageFromExt(ext) {
  const map = {
    '.js': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.jsx': 'javascript',
    '.py': 'python',
    '.rb': 'ruby',
    '.go': 'go',
    '.rs': 'rust',
    '.java': 'java',
    '.c': 'c',
    '.cpp': 'cpp',
    '.h': 'c',
    '.hpp': 'cpp',
    '.css': 'css',
    '.scss': 'scss',
    '.html': 'html',
    '.json': 'json',
    '.md': 'markdown',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.xml': 'xml',
    '.sh': 'shell',
    '.bat': 'batch',
    '.ps1': 'powershell',
    '.sql': 'sql',
    '.env': 'dotenv',
    '.gitignore': 'gitignore',
  };
  return map[ext] || 'text';
}

module.exports = { createRouter, isSafeCommand, isAllowedUploadExt };
