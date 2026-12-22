/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Bot Adapter — unified inbound/outbound schema for bot platforms
//
// 统一适配层（通讯接入 A · 机器人模式）：
// 平台差异（签名校验/消息格式/发送方式）全部收敛到各自的 <platform>.js，
// 本模块只负责「平台无关」的消息规范化与任务组装。
//
// inbound 统一结构：
//   { platform, chatId, userId, text, raw, replyToken?, provider? }
//   - replyToken：需要「一次回复令牌」的平台（如飞书/企微回调）用，用于回传；
//   - provider：可选，指定用哪个 LLM provider（默认走系统默认）。
// ============================================================

/**
 * 把平台原始事件规范化为统一 inbound 消息。
 * 校验失败抛错（fail-closed：签名/结构异常拒绝）。
 * 额外字段（chatType 等平台语义）通过第三参透传，供出站发送时消费。
 * @param {string} platform — 'qq' | 'wecom' | 'feishu' | 'dingtalk' | 'wechat-bot'
 * @param {object} event — 平台原始事件
 * @param {object} [extra] — 需要随 inbound 透传的平台字段（如 { chatType }）
 * @returns {{ platform: string, chatId: string, userId: string, text: string, raw: object, replyToken?: string, chatType?: number }}
 */
function normalizeInbound(platform, event, extra = {}) {
  if (!event || typeof event !== 'object') {
    throw new Error('bot: invalid inbound event (non-object)');
  }
  const chatId = String(event.chatId || event.from_group || event.open_id || event.conversation_id || '');
  const userId = String(event.userId || event.from_user || event.sender_id || event.user_openid || '');
  const text = String(event.text || event.content || event.message || '').trim();
  if (!chatId || !text) {
    throw new Error('bot: inbound event missing chatId or text');
  }
  // 2026-08-14：附件透传（bot 图片等媒体）。结构 [{ kind:'image', url, name?, aesKey? }]，
  // 服务端下载后注入模型上下文（chat/attachments.js 远程分支）；非法值丢弃。
  // aesKey：微信 CDN 加密媒体解密密钥（hex32 或 base64），随附件透传至下载层。
  let attachments;
  if (Array.isArray(event.attachments)) {
    attachments = event.attachments
      .filter((a) => a && typeof a === 'object' && typeof a.url === 'string' && /^https?:\/\//i.test(a.url))
      .map((a) => ({
        kind: a.kind === 'image' ? 'image' : (a.kind || 'image'),
        url: a.url,
        ...(a.name ? { name: String(a.name) } : {}),
        ...(typeof a.aesKey === 'string' && a.aesKey ? { aesKey: String(a.aesKey) } : {}),
      }));
    if (!attachments.length) attachments = undefined;
  }
  return {
    platform,
    chatId,
    userId,
    text,
    ...(attachments ? { attachments } : {}),
    raw: event,
    replyToken: event.replyToken || undefined,
    ...(extra.chatType !== undefined ? { chatType: extra.chatType } : {}),
  };
}

module.exports = {
  normalizeInbound,
};
