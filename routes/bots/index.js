/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Bot Routes — unified webhook receiver for bot platforms (模式 A)
//
// 统一入站：
//   POST /api/bots/<platform>/webhook   — 平台回调（签名校验 fail-closed）
//   GET  /api/bots/<platform>/webhook   — 平台 URL 校验（飞书等用 challenge）
//   POST /api/bots/dispatch             — 内部/调试派发（本地可用）
//
// 平台注册（fail-closed）：只有配置了凭证的平台才注册路由，未配置不暴露端点。
// 派发 → routes/bots/dispatch.js → 内部 /api/chat（复用 LLM/Plan 全链路）。
// ============================================================
const express = require('express');
const { getPort } = require('../../lib/port');
const { requireToken, isLoopbackAddr } = require('../../lib/access-auth');
// GAP-1：bot 管理端点（配置读写 / 连接测试 / 扫码绑定）属管理员操作，除 requireToken 外
// 须再挂角色闸——企业模式下任何登录用户（user/viewer）不得覆写管理员 bot secret、
// 触发连接测试、发起扫码绑定（CWE-862）。GET→config:read，写方法→config:write（仅 admin）。
const { requireRoleByMethod } = require('../../lib/auth/session');
const { normalizeInbound } = require('./adapter');
const { dispatchToChat } = require('./dispatch');

// ── 平台适配器注册表（fail-closed：isConfigured() 为 false 的平台不挂路由）──
const ADAPTERS = [
  // mode: 'ws' = WebSocket 长连接收消息（bot-loop 管理），不注册 webhook 回调端点
  // （bug 修复 2026-08-04：此前标 webhook 但 verifyWebhook 恒 false → 死端点 403 误导）
  { id: 'qq', name: 'QQ 机器人', adapter: require('./qq'), mode: 'ws' },
  { id: 'wechat-bot', name: '微信 bot', adapter: require('./wechat-bot'), mode: 'longpoll' },
  // M2+ 接入：wecom / feishu / dingtalk（各自 <platform>.js + 官方文档核对）
];

/**
 * 解析平台回调 body → 统一 inbound（平台差异在适配器内）。
 * @param {string} platformId
 * @param {object} body
 * @returns {object} inbound
 */
function toInbound(platformId, body) {
  const entry = ADAPTERS.find(a => a.id === platformId);
  if (!entry) throw new Error(`bot: unknown platform "${platformId}"`);
  if (typeof entry.adapter.eventToInbound === 'function') {
    return entry.adapter.eventToInbound(body);
  }
  return normalizeInbound(platformId, body);
}

/**
 * 创建 bots 路由。
 * @returns {import('express').Router}
 */
function createRouter() {
  const router = express.Router();

  // ── 各平台接收端（fail-closed）──
  // mode=webhook：注册 /webhook 回调路由（平台服务器推送）
  // mode=longpoll：不注册 webhook（微信 iLink 是主动长轮询拉取，见 wechat-bot.js）
  for (const entry of ADAPTERS) {
    if (entry.mode !== 'webhook') continue;
    if (!entry.adapter.isConfigured || !entry.adapter.isConfigured()) {
      console.log(`[bots] ${entry.name} 未配置凭证，不注册 /api/bots/${entry.id}/webhook（fail-closed）`);
      continue;
    }
    // 批次C-3（审查v4 #6）：webhook 模式必须实现 verifyWebhook，否则不注册端点（fail-closed）。
    // 回调路径绕过全局 requireAuth，原 `verifyWebhook ? ... : true` 缺省放行 = 任意请求可打——
    // 当前仅 ws/longpoll 适配器（不注册 webhook），未来接入 wecom/feishu 等时缺校验函数即拒注册。
    if (typeof entry.adapter.verifyWebhook !== 'function') {
      console.warn(`[bots] ${entry.name} webhook 模式缺少 verifyWebhook，不注册 /api/bots/${entry.id}/webhook（fail-closed）`);
      continue;
    }

    // URL 校验（GET challenge）
    router.get(`/bots/${entry.id}/webhook`, (req, res) => {
      const challenge = req.query && (req.query.challenge || req.query.echostr);
      if (challenge) return res.send(String(challenge));
      return res.status(400).json({ error: 'missing challenge' });
    });

    // 消息回调（POST）
    router.post(`/bots/${entry.id}/webhook`, async (req, res) => {
      try {
        // 签名校验（fail-closed：校验不通过 → 403 拒绝；verifyWebhook 已在上方保证存在）
        const ok = entry.adapter.verifyWebhook(req);
        if (!ok) return res.status(403).json({ error: 'signature verification failed' });

        const inbound = toInbound(entry.id, req.body || {});
        const result = await dispatchToChat(inbound, {
          planMode: (req.body && req.body.planMode === true),
          provider: (req.body && req.body.provider) || undefined,
        });

        if (result.ok && entry.adapter.sendMessage && inbound.chatId) {
          const sent = await entry.adapter.sendMessage(inbound.chatId, result.reply);
          if (!sent.ok) console.warn(`[bots] ${entry.id} 回传失败:`, sent.error);
        }
        // 平台期望立即 200（异步回传），或等待回传——这里统一先 200 受理
        return res.json({ ok: true, received: true });
      } catch (err) {
        console.warn(`[bots] ${entry.id} webhook 处理异常:`, err && err.message);
        return res.status(400).json({ error: (err && err.message) || 'bad request' });
      }
    });

    console.log(`[bots] ✅ ${entry.name} 已注册 /api/bots/${entry.id}/webhook`);
  }

  // ── 内部/调试派发端点（本机回环可用；未配置任何平台也能本地冒烟）──
  // 安全：只允许回环 IP 调用（防公网滥用）；若服务启用了 QCLI_ACCESS_TOKEN，
  // 再叠加 requireToken 校验（token 与回环豁免策略一致）。
  router.post('/bots/dispatch', (req, res, next) => {
    const ip = (req.ip || req.connection?.remoteAddress || '');
    if (!isLoopbackAddr(ip)) return res.status(403).json({ error: 'dispatch is loopback-only' });
    return next();
  }, requireToken, async (req, res) => {
    try {
      const { platform, chatId, userId, text, provider, planMode } = req.body || {};
      if (!platform || !chatId || !text) {
        return res.status(400).json({ error: 'platform/chatId/text required' });
      }
      const inbound = normalizeInbound(platform, { chatId, userId, text, ...(req.body || {}) });
      const result = await dispatchToChat(inbound, { provider, planMode });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: (err && err.message) || 'bad request' });
    }
  });

  // ── 平台列表（给前端/调试）──
  router.get('/bots', (req, res) => {
    res.json({
      bots: ADAPTERS.map(a => ({
        id: a.id,
        name: a.name,
        configured: !!(a.adapter.isConfigured && a.adapter.isConfigured()),
      })),
      loopbackPort: getPort(),
    });
  });

  // ── 平台配置（脱敏读取 + 保存）——requireToken 保护（管理操作）──
  // 🔒 bug 修复（2026-08-04）：getConfig 返回体含明文 secret/botToken，此处剥离，
  // 只向客户端暴露 masked（尾 4 位）+ source + 非敏感字段。
  router.get('/bots/config', requireToken, requireRoleByMethod('config:write', 'config:read'), (req, res) => {
    const botConfig = require('../../lib/bot-config');
    const out = {};
    for (const a of ADAPTERS) {
      const cfg = botConfig.getConfig(a.id);
      const { masked, source, ...rest } = cfg;
      // rest 可能含明文 secret/botToken → 删除
      for (const k of Object.keys(rest)) {
        if (['secret', 'botToken', 'appSecret', 'token'].includes(k)) delete rest[k];
      }
      out[a.id] = { ...rest, source, masked };
    }
    res.json({ platforms: out, envKeys: botConfig.PLATFORM_ENV });
  });

  router.post('/bots/config', requireToken, requireRoleByMethod('config:write', 'config:read'), (req, res) => {
    const botConfig = require('../../lib/bot-config');
    const { platform, fields } = req.body || {};
    if (!platform || !fields) return res.status(400).json({ error: 'platform/fields required' });
    const result = botConfig.saveConfig(platform, fields);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true, ...(result.warning ? { warning: result.warning } : {}) });
  });

  // ── 平台连接测试（用当前凭证跑一次连通性校验）——requireToken 保护 ──
  router.post('/bots/:platform/test', requireToken, requireRoleByMethod('config:write', 'config:read'), async (req, res) => {
    const { platform } = req.params;
    const entry = ADAPTERS.find(a => a.id === platform);
    if (!entry) return res.status(404).json({ error: `unknown platform: ${platform}` });
    if (typeof entry.adapter.testConnection !== 'function') {
      return res.status(400).json({ ok: false, error: '该平台暂不支持连接测试' });
    }
    const result = await entry.adapter.testConnection();
    res.json(result);
  });

  // ── 扫码登录配置（微信 iLink Bot：qrcode 生成 + 状态轮询）──
  // GET /api/bots/wechat-bot/qrcode → 生成二维码（{ qrcode, qrcodeUrl }）
  // GET /api/bots/wechat-bot/qrcode/status?qrcode=... → 轮询 wait/scaned/confirmed
  router.get('/bots/wechat-bot/qrcode', requireToken, requireRoleByMethod('config:write', 'config:read'), async (req, res) => {
    const entry = ADAPTERS.find(a => a.id === 'wechat-bot');
    if (!entry || typeof entry.adapter.getQrCode !== 'function') {
      return res.status(400).json({ ok: false, error: '微信 bot 适配器未就绪' });
    }
    const result = await entry.adapter.getQrCode();
    res.json(result);
  });

  router.get('/bots/wechat-bot/qrcode/status', requireToken, async (req, res) => {
    const entry = ADAPTERS.find(a => a.id === 'wechat-bot');
    const qrcode = req.query && req.query.qrcode;
    if (!entry || typeof entry.adapter.pollQrStatus !== 'function' || !qrcode) {
      return res.status(400).json({ ok: false, error: 'qrcode 参数缺失或适配器未就绪' });
    }
    const result = await entry.adapter.pollQrStatus(String(qrcode));
    res.json({ ok: result.status === 'confirmed', ...result });
  });

  // ── QQ 扫码连接（官方 create_bind_task / poll_bind_result）──
  // GET /api/bots/qq/qrcode → 创建绑定任务（{ taskId, key, qrcodeUrl }）
  // GET /api/bots/qq/qrcode/status?taskId=...&key=... → 轮询 none/pending/completed/expired
  router.get('/bots/qq/qrcode', requireToken, requireRoleByMethod('config:write', 'config:read'), async (req, res) => {
    const entry = ADAPTERS.find(a => a.id === 'qq');
    if (!entry || typeof entry.adapter.createBindTask !== 'function') {
      return res.status(400).json({ ok: false, error: 'QQ 适配器未就绪' });
    }
    const result = await entry.adapter.createBindTask();
    res.json(result);
  });

  router.get('/bots/qq/qrcode/status', requireToken, async (req, res) => {
    const entry = ADAPTERS.find(a => a.id === 'qq');
    const taskId = req.query && req.query.taskId;
    const key = req.query && req.query.key;
    if (!entry || typeof entry.adapter.pollBindResult !== 'function' || !taskId || !key) {
      return res.status(400).json({ ok: false, error: 'taskId/key 参数缺失或适配器未就绪' });
    }
    const result = await entry.adapter.pollBindResult(String(taskId), String(key));
    res.json({ ok: result.status === 'completed', ...result });
  });

  return router;
}

module.exports = { createRouter, ADAPTERS, toInbound };
