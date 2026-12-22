/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Local Agent Routes — 设备令牌签发（C 方案）
//
// 设计（按用户决策：服务端尽量零额外操作，员工端凭登录继承）：
//   - 复用现有会话体系 createSession 签发 scope:'device' 令牌，仅声明为「设备连接」
//     用途；身份仍与 req.user.id 完全一致，改密即失效链路与登录会话统一。
//   - 员工登录后在 Hesi 设置页「本地代理」点一下即可拿到令牌，粘贴/写入本机
//     ~/.hesi-local/config.json，代理出站连接即用，无需 admin 单独建账号或发激活码。
//   - 服务端不维护「设备表」：在线状态完全由 ws-handler 的 registry 在内存维护，
//     令牌本身只是「这张连接是合法用户」的凭证。
// ============================================================
'use strict';

const express = require('express');
const { createSession } = require('../lib/auth/session');

function createRouter() {
  const router = express.Router();

  // 签发设备连接令牌：复用登录会话身份，scope:'device' 仅为语义标注。
  // 落在 requireAuth 之上（任何登录用户可为自己签发），userId 强制取 req.user.id。
  router.post('/token', (req, res) => {
    const user = req.user;
    if (!user || !user.id) return res.status(401).json({ error: 'unauthenticated' });
    // 7 天有效期（与登录会话滑动策略解耦，独立短寿；可用 env 覆盖）
    const ttl = Number(process.env.HESI_LOCAL_AGENT_TOKEN_TTL_MS) || 7 * 24 * 3600 * 1000;
    // L3 修复：签发 scope='device' 的受限令牌——仅供 /ws/local-agent 握手，
    // 不可作为通用 API 会话使用（requireAuth 会拒绝 scope='device' 的令牌）。
    const token = createSession(
      { id: user.id, username: user.username, role: user.role },
      ttl,
      { scope: 'device' },
    );
    // 在 payload 之外附带 scope 标注（签发的 token 体已是 base64url，这里单独返回语义字段）
    return res.json({
      token,
      scope: 'device',
      wsPath: '/ws/local-agent',
      expiresInMs: ttl,
      note: '将 token 写入本机 ~/.hesi-local/config.json 的 token 字段，或设环境变量 HESI_LOCAL_AGENT_TOKEN。',
    });
  });

  return router;
}

module.exports = { createRouter };
