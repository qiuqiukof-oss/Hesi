/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Role-Based Access Control (A1)
//
// Five roles: admin > leader > user > viewer > guest. Permissions are capability strings
// checked via can(role, permission). 'admin' implicitly has every permission.
// 'leader'（部门领导）介于老板与成员之间：拥有成员全部业务权 + 创建成员账号 + 审批公共改动，
// 但刻意不拿系统配置写权 / 审计导出 / 全局文件作用域，也无权把任何人提为 admin/leader。
// `guest` is the externally-facing read-only role (promo: 访客只读/限时/带不走).
// ============================================================
// 权限档位说明：
//   *:read   → 看得到（列表 / 状态 / 详情）
//   *:write  → 改得动（新建 / 修改 / 删除 / 执行）
//   files:read → 「能看到本机绝对路径、能读文件内容、能下载附件」这一档。
//     单列的原因：viewer 是内部只读员工，读文件合理；guest 是外部访客，
//     若给了它就等于未登录即可遍历宿主机文件系统（信息泄露）。
//   comms:read / comms:write → 去中心化通讯（mesh）收 / 发。
//     单列的原因：mesh:hello 会把**频道密钥**下发给客户端，拿到即可解密全部历史
//     与实时通讯 —— 这不是「只读」，是「全量解密权」。guest（外部访客）一律不给；
//     viewer（内部只读员工）可收不可发。
const ROLE_PERMISSIONS = {
  admin: [
    'admin:all', 'audit:read', 'audit:export', 'users:read', 'users:write',
    'config:read', 'config:write', 'sessions:read', 'sessions:control',
    'workspaces:read', 'workspaces:write', 'license:read', 'metrics:read', 'metrics:read-all',
    'files:read', 'comms:read', 'comms:write',
  ],
  user: [
    'sessions:read', 'sessions:control', 'workspaces:read', 'workspaces:write',
    'metrics:read', 'license:read', 'config:read', 'files:read',
    'comms:read', 'comms:write',
  ],
  // 部门领导（leader）：成员全量业务权 + 管理层增量（建账号 / 审批）。
  // 刻意不碰：config:write（系统配置）、audit:*（审计导出）、users:write（成员启停/删/改密/提权）。
  leader: [
    'sessions:read', 'sessions:control', 'workspaces:read', 'workspaces:write',
    'metrics:read', 'metrics:read-all', 'license:read', 'config:read', 'files:read',
    'comms:read', 'comms:write',
    'users:read', 'users:create', 'users:approve',
  ],
  viewer: [
    'sessions:read', 'workspaces:read', 'metrics:read', 'license:read',
    'audit:read', 'config:read', 'files:read', 'comms:read',
  ],
  // 访客：最小只读集，无写、无会话控制、无审计导出（防带走）、无文件系统读取、
  // 无通讯（拿不到频道密钥，也发不出消息）。
  guest: [
    'workspaces:read', 'license:read', 'config:read',
  ],
};

const ROLES = ['admin', 'leader', 'user', 'viewer', 'guest'];

function can(role, permission) {
  const perms = ROLE_PERMISSIONS[role] || [];
  return perms.includes('admin:all') || perms.includes(permission);
}

function normalizeRole(role) {
  return ROLES.includes(role) ? role : 'viewer';
}

module.exports = { ROLES, ROLE_PERMISSIONS, can, normalizeRole };
