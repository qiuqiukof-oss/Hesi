/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Agent 执行面沙箱 —— CLI Agent 白名单 + 启动即注入的 deny 配置
//
// 对应 SANDBOX_CONVERGENCE.md 的「方案 A + 白名单 + 强制注入」合并形态：
//  1. HESI_EXEC_AGENTS_ALLOWLIST —— 仅允许白名单内的 CLI Agent 经 agent 通道启动
//     （默认 opencode/claude/codex/aider，与 lib/cli-headless.js 的 HEADLESS 对齐）。
//     任何不在名单里的 agent（含裸 bash/cmd 这类非 headless 执行面）一律拒绝启动。
//  2. buildAgentDenyConfig —— 每次非 admin 启动按 userId 实例化一份 deny 配置，
//     写入本人沙箱，注入启动命令（opencode 走 --config）。deny 清单与
//     routes/fs.js#isDeniedPath 口径一致（保护 data/ 凭证、.git、.env*、其它用户沙箱），
//     但不覆盖本人沙箱本身（agent cwd 即本人沙箱，须可写）。
//
// 说明（诚实边界）：CLI Agent 是完整 shell 进程，deny 配置只约束其*自身权限引擎*
// 的文件读/写/编辑，拦不住裸 shell 的 `cd ..` / `curl` —— 那是 §6 OS 级沙箱的范畴。
// 本模块是「产品层强限定 + 纵深」，不是隔离。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { getUserWorkspace, safeUserId } = require('./workspace');
const { DATA_DIR } = require('./config');

// 默认仅允许的 CLI Agent 执行面（白名单）。
// 与 lib/cli-headless.js HEADLESS 对齐；这些是有完整权限引擎、可注入 deny 配置的 headless agent。
const DEFAULT_ALLOWED_AGENTS = ['opencode', 'claude', 'codex', 'aider'];

/**
 * 解析执行面白名单（env 覆盖，缺省用默认 headless 集合）。
 * @returns {string[]} 小写化的 agent id/name 列表
 */
function getAgentAllowlist() {
  const env = String(process.env.HESI_EXEC_AGENTS_ALLOWLIST || '').trim();
  if (env) {
    const list = env.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (list.length) return list;
  }
  return DEFAULT_ALLOWED_AGENTS.slice();
}

/**
 * 判断某 agent（id 或 name）是否在允许启动的白名单内。
 * @param {string} [idOrName]
 * @param {string} [tier]  档位：'open' 时跳过白名单校验（仅 local 模式 open 档可达）
 * @returns {boolean}
 */
function isAgentAllowed(idOrName, tier) {
  // open 档（仅 local 模式 maxTier='open' 时可达）：跳过白名单校验
  if (tier === 'open') return true;
  const key = String(idOrName || '').trim().toLowerCase();
  if (!key) return false;
  return getAgentAllowlist().includes(key);
}

/**
 * 服务端固有 deny 清单（与 routes/fs.js#isDeniedPath 口径一致，且排除本人沙箱）。
 * 防护目标（第二部分核心诉求）：CLI Agent 不得修改「服务器系统」与「Hesi 全局」。
 *  - Hesi 安装根敏感文件：.env*、.git、node_modules、AGENTS.md、CLAUDE.md、
 *    .cli-q-policy.json、package.json；
 *  - 服务端数据凭证（data/ 下）：accounts.json、llm-providers.json、mcp-clients.json、
 *    kb-bridge.token、audit*.jsonl（data/memory 运行日志抽屉刻意保留，不在此列）；
 *  - 其它用户的个人沙箱：精确排除他人 uid 目录（本人目录靠 cwd 自身豁免，不堵）。
 *
 * 注意：不要用覆盖整棵 data 树的 glob（例如把整个 data 目录列入 deny），
 * 那会把 agent 自己的沙箱（data/user-workspaces/uid）也一并封死，导致 agent 无法在本人目录写盘。
 *
 * @param {{userId?:string, workspacesRoot?:string}} [opts] workspacesRoot 仅供测试注入；缺省用真实 DATA_DIR/user-workspaces
 * @returns {string[]} glob 列表
 */
function serverDenyGlobs(opts) {
  const deny = [
    // ── Hesi 安装根敏感文件 ──
    '**/.env*',
    '**/.git/**',
    '**/node_modules/**',
    '**/.cli-q-policy.json',
    '**/AGENTS.md',
    '**/CLAUDE.md',
    '**/package.json',
    '**/package-lock.json',
    // ── Hesi 安装根代码/运行目录（L1 扩面：除 data 与本人沙箱外整体只读，
    //    文件工具写不了服务器代码；OS 级写保护见 L5 低权账号部署指南）──
    '**/bin/**',
    '**/lib/**',
    '**/routes/**',
    '**/ws/**',
    '**/scripts/**',
    '**/mcp/**',
    '**/local-agent/**',
    '**/kb-bridge/**',
    '**/test/**',
    '**/vendor/**',
    '**/Dockerfile',
    '**/docker-compose*.yml',
    '**/start.bat',
    '**/start.sh',
    // ── 服务端数据凭证（data/ 直接子文件/子目录，不含 user-workspaces/<uid>）──
    '**/data/accounts.json',
    '**/data/llm-providers.json',
    '**/data/mcp-clients.json',
    '**/data/kb-bridge.token',
    '**/data/audit*.jsonl',
    '**/data/setup-token.txt',
    // ── L1 扩面：data/ 直接子文件整体列为只读（除本人沙箱子目录外）──
    '**/data/*.json',
    '**/data/*.token',
    // ── OS 系统目录（纵深：deny 兜文件工具；真正 OS 级禁写靠 L5 低权账号）──
    //    跨平台：Unix 风格 + Windows 风格都列；不列 C:/Users/**（避免误伤
    //    用户级工具链读取，且本人沙箱/他人沙箱已单独精确处理）。
    '/etc/**',
    '/usr/**',
    '/opt/**',
    '/var/**',
    '/System/**',
    '/Library/**',
    'C:/Windows/**',
    'C:/Program Files/**',
    'C:/ProgramData/**',
  ];
  // ── 其它用户的个人沙箱：精确排除（不堵本人 <uid> 目录）──
  const uid = opts && opts.userId;
  const wsRoot = (opts && opts.workspacesRoot) || path.join(DATA_DIR, 'user-workspaces');
  if (uid && safeUserId(uid)) {
    try {
      if (fs.existsSync(wsRoot)) {
        for (const entry of fs.readdirSync(wsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          if (entry.name === uid) continue; // 本人目录豁免
          deny.push(`**/user-workspaces/${entry.name}/**`);
        }
      }
    } catch { /* 枚举失败不阻断，少堵一条不影响主防护 */ }
  }
  return deny;
}

/**
 * 为某次 agent 启动构建 deny 配置（按 userId 实例化），并写入本人沙箱。
 *
 * opencode 会从 cwd（即本人沙箱）自动发现并加载 `opencode.json`，因此无需在
 * 启动命令里塞 `--config` 标志（避免子命令参数顺序导致的启动失败）——只要文件
 * 落在 agent 的 cwd 内即可被其权限引擎读取。
 *
 * @param {{id?:string, name?:string}} cliEntry
 * @param {string} [userId]
 * @param {string} [cwd]  agent 启动 cwd（本人沙箱绝对路径）；缺省按 userId 现算
 * @param {string} [tier]  档位：'open' 时不注入 deny 配置（仅 local 模式 open 档可达）
 * @returns {{ configPath:string }|null}
 *   - 返回非 null：已把 deny 配置写入 configPath（位于 agent cwd 内），启动后自动生效；
 *   - 返回 null：该 agent 暂无 deny 配置适配（仍受白名单/cwd 收敛约束，依赖 §6 进一步隔离）。
 */
function buildAgentDenyConfig(cliEntry, userId, cwd, tier) {
  // open 档（仅 local 模式 maxTier='open' 时可达）：不注入 deny 配置，agent 全权运行
  if (tier === 'open') return null;
  const id = (cliEntry && (cliEntry.id || cliEntry.name)) || '';
  const key = String(id).trim().toLowerCase();
  if (!key) return null;

  let sandbox = cwd;
  if (!sandbox && userId && safeUserId(userId)) {
    try { sandbox = getUserWorkspace(userId); } catch { return null; }
  }
  if (!sandbox) return null;
  // cwd 存在性校验：目录不存在时跳过注入（agent 启动时 mkdirSync 会创建，
  // 但 deny 配置文件需要 cwd 已存在才能被 agent 权限引擎发现）
  try { if (!fs.existsSync(sandbox)) return null; } catch { return null; }

  try {
    if (key === 'opencode') {
      // opencode v1.1.1+ 权限模型：permission 下按工具键(read/edit/bash/external_directory…)
      // → 模式 → allow/ask/deny 对象映射，最后匹配生效；`permission.deny` 数组是旧/错误格式，
      // 会让 opencode 配置解析失败并回退默认（全 allow）——此前「opencode 全局不受限」根因之一。
      // 本配置语义（= 维护者诉求「只写工作区，其余禁写可读」）：
      //   · read: 全放行（含 cwd 外，external_directory allow）→ 可读工具/服务器文件；
      //   · edit: 默认 deny，仅放行本人沙箱（绝对 + 相对 cwd 双模式，兼容 opencode 匹配语义）→ 只写工作区；
      //   · bash: 默认 ask（交互终端员工可批准），核心破坏性命令 deny；
      //   · webfetch/websearch: 禁（防横向探测）。
      const configPath = path.join(sandbox, 'opencode.json');
      writeJson(configPath, {
        // 软约束纵深：注入系统提示，提醒不暴露/不修改服务器敏感面（模型可能不遵守，
        // 真正强制靠下方 permission.read/edit/bash 硬规则 + L5/L6）。
        // 注意：opencode v1.18.16 的 instructions 必须是数组（Expected array|undefined）。
        instructions: [
          '只允许在你自己工作区（当前 cwd）内创建和修改文件。',
          '不得读取、展示或外传任何服务器敏感数据（data 目录下的账号、令牌、密钥、配置、审计日志等）。',
          '不得修改或删除 Hesi 安装目录与操作系统系统目录中的任何文件。',
          '任何疑似越权操作或敏感信息请求，一律拒绝并提醒用户。',
        ],
        permission: {
          // opencode 的 edit/read 规则用「相对 cwd 的相对路径」匹配（path.relative(worktree, file)），
          // 最后匹配生效。cwd 内文件（如 foo.js）pattern 为相对名，出 cwd 必有 `../` 前缀。
          //   · edit: `*` allow（cwd 内可写）→ `../**` deny（cwd 外禁写）→ 凭证/敏感相对路径 deny；
          //   · read: `*` allow（其他位置只读）→ 凭证/敏感相对路径 deny（防读取泄露）。
          // 注意不要用 `**/lib/**` 这类相对 glob（会误伤沙箱内同名子目录）。
          read: {
            '*': 'allow',
            '**/.env*': 'deny',
            '**/.cli-q-policy.json': 'deny',
            '**/data/accounts.json': 'deny',
            '**/data/llm-providers.json': 'deny',
            '**/data/mcp-clients.json': 'deny',
            '**/data/kb-bridge.token': 'deny',
            '**/data/audit*.jsonl': 'deny',
            '**/data/setup-token.txt': 'deny',
          },
          // edit：默认拒绝 + 仅显式放行 cwd（维护者建议，白名单式更稳）。
          // opencode 规则「最后匹配生效」（数组靠后优先）：
          //   · "**":"deny" 兜底一切（放最前，被后面覆盖）；
          //   · "*" 放行 cwd 直接文件、"*/**" 放行 cwd 子目录（递归）；
          //   · "../**" deny 必须在 allow 之后——否则 ../x 先命中 "*/**" 被放行；
          //   · 敏感文件 deny 放最后（优先于 allow）。
          edit: {
            '**': 'deny',
            '*': 'allow',
            '*/**': 'allow',
            '../**': 'deny',
            '**/.env*': 'deny',
            '**/.cli-q-policy.json': 'deny',
            '**/data/accounts.json': 'deny',
            '**/data/llm-providers.json': 'deny',
            '**/data/mcp-clients.json': 'deny',
            '**/data/kb-bridge.token': 'deny',
            '**/data/audit*.jsonl': 'deny',
            '**/data/setup-token.txt': 'deny',
            '**/AGENTS.md': 'deny',
            '**/CLAUDE.md': 'deny',
            '**/.git/**': 'deny',
            '**/node_modules/**': 'deny',
          },
          // bash（2026-08-15 权限平衡方案阶段三）：'*':'allow' 默认放行（内网受控部署 +
          // L0 OS 沙箱兜底，见 docs/权限平衡方案-Linux部署.md），仅保留核心破坏性 deny：
          //   · 系统破坏（mkfs/dd/shred/wipefs/parted/fdisk/systemctl/用户管理/密码/权限清零）；
          //   · 越界读（cat ../*、cat /*、cat /etc/* 等，防经 bash 读沙箱外服务器文件）；
          //   · sudo（低权账号下无效，防社工诱导）。
          // ⚠️ npm 子进程链不经 opencode 权限引擎（子进程逃逸面），真正兜底靠 L0 systemd
          // 只读 + 低权账号——"bash 放开"必须先上 OS 沙箱，顺序不可反。
          bash: {
            '*': 'allow',
            'rm -rf /': 'deny',
            'rm -rf /*': 'deny',
            'rm -rf *': 'deny',
            'mkfs*': 'deny',
            'dd *': 'deny',
            'shred*': 'deny',
            'wipefs*': 'deny',
            'parted*': 'deny',
            'fdisk*': 'deny',
            'mkswap*': 'deny',
            'systemctl*': 'deny',
            'service * stop': 'deny',
            'service * start': 'deny',
            'service * restart': 'deny',
            'useradd*': 'deny',
            'usermod*': 'deny',
            'userdel*': 'deny',
            'passwd*': 'deny',
            'chmod -R 0*': 'deny',
            'cat ../*': 'deny',
            'cat ../../*': 'deny',
            'cat /*': 'deny',
            'cat /etc/*': 'deny',
            'sudo*': 'deny',
            '> /dev/*': 'deny',
          },
          external_directory: { '*': 'allow' },
          webfetch: 'deny',
          websearch: 'deny',
        },
      });
      return { configPath, nativeDenySupported: true };
    }
    if (key === 'claude') {
      // Claude Code 从 cwd/.claude/settings.json 加载。修正（对照官方文档/AI 调研）：
      //   · deny 规则只用 `Edit(path)` 前缀（Edit 覆盖 edit/write/patch；`Write(path)`
      //     前缀会被 Claude Code 静默忽略并警告——旧实现同时写 Read/Edit/Write 有误）；
      //   · 绝对路径用 `//` 前缀 + 正斜杠（Claude Code 从文件系统根锚定的语法，
      //     旧实现 H:\... 反斜杠可能匹配失效）；
      //   · permissions.defaultMode="reject"：cwd 外需权限的操作一律自动拒绝（不询问），
      //     cwd 内文件操作默认放行 → 即「只写工作区，其余自动拒绝」。
      // 标注：claude 未装机，字段基于 Claude Code settings 文档，装机后需实测（同 opencode 教训）。
      const deny = absoluteDenyGlobs(userId).map((g) => `Edit(${toClaudeAbs(g)})`);
      const configPath = path.join(sandbox, '.claude', 'settings.json');
      writeJson(configPath, mergeClaudeSettings(configPath, deny, { defaultMode: 'reject' }));
      return { configPath, nativeDenySupported: true };
    }
    if (key === 'codex') {
      // codex 配置是 TOML：~/.codex/config.toml（用户级）/ .codex/config.toml（项目级，
      // 首次运行需「信任项目」才加载）。**codex.json 不是 codex 的配置文件**——旧实现写
      // <cwd>/codex.json 完全无效，已修正为 .codex/config.toml。
      // 用 default_permissions 自定义 profile（官方 config-reference）：
      //   · extends=":workspace"：内置权限，仅可写 workspace（= cwd 沙箱）内；
      //   · filesystem 规则：服务器凭证/敏感路径绝对 glob 全 deny。
      // 标注：codex 未装机，TOML 字段基于官方文档，装机后需实测（信任流程 + :workspace 语义）。
      const configPath = path.join(sandbox, '.codex', 'config.toml');
      const lines = [
        'default_permissions = "hesi"',
        '',
        '[permissions.hesi]',
        'extends = ":workspace"',
        '',
        '[permissions.hesi.filesystem]',
        ...codexDenyKeys(userId).map((k) => `"${k.replace(/"/g, '\\"')}" = "deny"`),
      ];
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, `${lines.join('\n')}\n`, 'utf-8');
      return { configPath, nativeDenySupported: true };
    }
    // aider / freebuff 等无原生 deny 适配（freebuff 官方零配置无入口）：
    // 依赖 cwd 沙箱 + L2 命令过滤兜底，返回 null；对非 admin 不开放（见 cli-registry nonAdmin）。
    return null;
  } catch (e) {
    console.warn('[agent-sandbox] write deny config failed (non-fatal):', e && e.message);
    return null;
  }
}

/** Claude Code 绝对路径：`//` + 正斜杠归一（//H:/Hesi-main/... 或 //opt/hesi/...）。 */
function toClaudeAbs(absPath) {
  const norm = String(absPath).split(path.sep).join('/');
  return `//${norm.replace(/^\/+/, '')}`;
}

/** codex filesystem deny 键：把 serverDenyGlobs 转绝对路径（相对条目锚定安装根，OS 条目原样）。 */
function codexDenyKeys(userId) {
  const root = path.dirname(DATA_DIR); // Hesi 安装根（含 data/）
  const keys = [];
  for (const g of serverDenyGlobs({ userId })) {
    const abs = g.startsWith('**/')
      ? path.join(root, g.slice(3))
      : (g.startsWith('/') || /^[A-Za-z]:[\\/]/.test(g) ? g : null);
    if (abs) keys.push(String(abs).split(path.sep).join('/'));
  }
  return keys;
}

/** 把 deny glob 转成绝对路径（锚定到 Hesi 安装根），使 agent 即便 cd 出沙箱也命中服务器全局文件。 */
function absoluteDenyGlobs(userId) {
  const root = path.dirname(DATA_DIR); // Hesi 安装根（含 data/）
  return serverDenyGlobs({ userId }).map((g) => {
    if (g.startsWith('**/')) return path.join(root, g.slice(3));
    return g;
  });
}

/** 合并已有 .claude/settings.json 的 permissions.deny，避免覆盖用户既有配置；支持注入 defaultMode。 */
function mergeClaudeSettings(configPath, deny, extra = {}) {
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch { /* 新文件 */ }
  const prev = (existing.permissions && Array.isArray(existing.permissions.deny)) ? existing.permissions.deny : [];
  const merged = Array.from(new Set([...prev, ...deny]));
  const perms = Object.assign({}, existing.permissions || {}, { deny: merged });
  if (extra.defaultMode) perms.defaultMode = extra.defaultMode;
  return Object.assign({}, existing, { permissions: perms });
}

/** 安全写 JSON（自动建目录，best-effort）。 */
function writeJson(configPath, payload) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(payload, null, 2), 'utf-8');
}

module.exports = {
  DEFAULT_ALLOWED_AGENTS,
  getAgentAllowlist,
  isAgentAllowed,
  serverDenyGlobs,
  buildAgentDenyConfig,
};
