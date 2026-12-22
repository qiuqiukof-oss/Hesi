/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：bot 图片附件链路（修复「bot 发图片 AI 认不到 + 后续报处理失败」）。
// 覆盖：extractMedia 提取 / normalizeInbound 透传 / buildRequest 组装 /
//       injectAttachments 远程下载（SSRF 拒绝私网、域名解析失败降级）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');

// injectAttachments 依赖固定 uploads 目录，测试隔离用临时目录只影响附件落盘，不影响远程分支
process.env.HESI_DATA_DIR = path.join(os.tmpdir(), 'hesi-bot-att-' + Date.now());

const { extractMedia, extractText } = require('../routes/bots/wechat-bot');
const { normalizeInbound } = require('../routes/bots/adapter');
const { buildRequest } = require('../routes/bots/dispatch');
const { injectAttachments, _parseAesKey, _decryptAesEcb, _magicMime } = require('../routes/chat/attachments');
const crypto = require('node:crypto');

test('extractMedia: 文本+图片混合 / 纯图片 / 无媒体', () => {
  const mixed = { item_list: [
    { type: 1, text_item: { text: '看看这张图' } },
    { type: 2, image_item: { url: 'https://mmbiz.qpic.cn/img/abc123' } },
  ] };
  const m1 = extractMedia(mixed);
  assert.strictEqual(m1.length, 1);
  assert.strictEqual(m1[0].kind, 'image');
  assert.ok(m1[0].url.startsWith('https://'));
  assert.strictEqual(extractText(mixed), '看看这张图', '文本提取不受影响');

  const pure = { item_list: [{ type: 2, image_item: { url: 'https://cdn.weixin.qq.com/x.jpg' } }] };
  assert.strictEqual(extractMedia(pure).length, 1, '纯图片消息也能提取');
  assert.strictEqual(extractText(pure), '', '纯图片无文本');

  assert.strictEqual(extractMedia({ item_list: [{ type: 1, text_item: { text: 'hi' } }] }).length, 0, '纯文本无媒体');
  assert.strictEqual(extractMedia(null).length, 0);
  assert.strictEqual(extractMedia({}).length, 0);
});

test('extractMedia: 微信 CDN 加密图片（image_item.media + aeskey → CDN URL）', () => {
  const cdn = { item_list: [
    {
      type: 2,
      image_item: {
        media: { encrypt_query_param: 'ektLQ+256bDgtMG9JRm9pZD==', aes_key: 'base64aeskey' },
        aeskey: 'a'.repeat(32),
      },
    },
  ] };
  const m = extractMedia(cdn);
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].kind, 'image');
  assert.ok(m[0].url.startsWith('https://novac2c.cdn.weixin.qq.com/c2c?'), 'CDN URL 构造（实际: ' + m[0].url + '）');
  // encrypt_query_param 为 base64 样式值，必须 URL 编码（+ → %2B、= → %3D），否则 CDN 400
  assert.ok(m[0].url.includes('ektLQ%2B256bDgtMG9JRm9pZD%3D%3D'), 'param 已 URL 编码（实际: ' + m[0].url + '）');
  assert.ok(!m[0].url.includes('ektLQ+256'), '未编码的 + 不得直出');
  assert.strictEqual(m[0].aesKey, 'a'.repeat(32), 'hex aeskey 透传');
  assert.strictEqual(m[0].name, 'wechat-image');
});

test('extractMedia: media.full_url 优先（服务端完整下载地址）', () => {
  const cdn = { item_list: [
    {
      type: 2,
      image_item: {
        media: { encrypt_query_param: 'paramX', full_url: 'https://cdn.example.com/full?token=abc', aes_key: 'k' },
        aeskey: 'b'.repeat(32),
      },
    },
  ] };
  const m = extractMedia(cdn);
  assert.strictEqual(m[0].url, 'https://cdn.example.com/full?token=abc', 'FullURL 优先于拼接 URL');
});

test('normalizeInbound + buildRequest: aesKey 随附件完整透传', () => {
  const inbound = normalizeInbound('wechat-bot', {
    chatId: 'c1', userId: 'u1', text: '（图片）',
    attachments: [
      { kind: 'image', url: 'https://novac2c.cdn.weixin.qq.com/c2c?x=1', aesKey: 'b'.repeat(32), name: 'i.jpg' },
      { kind: 'image', url: 'https://mmbiz.qpic.cn/plain.jpg' }, // 无 aesKey（普通图床）
    ],
  });
  assert.strictEqual(inbound.attachments.length, 2);
  assert.strictEqual(inbound.attachments[0].aesKey, 'b'.repeat(32), 'adapter 保留 aesKey');
  assert.strictEqual(inbound.attachments[0].url, 'https://novac2c.cdn.weixin.qq.com/c2c?x=1');
  const req = buildRequest(inbound, {});
  assert.strictEqual(req.messages[0].attachments[0].aesKey, 'b'.repeat(32), 'dispatch 完整透传');
  assert.strictEqual(req.messages[0].attachments[1].aesKey, undefined, '无 aesKey 不透传');
});

test('AES-128-ECB 解密：hex32 / base64 两种 key + 魔数判型', () => {
  const key = crypto.randomBytes(16);
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 1, 2, 3, 4, 5, 6, 7]);
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  const enc = Buffer.concat([cipher.update(png), cipher.final()]);
  // hex32（image_item.aeskey）
  const k1 = _parseAesKey(key.toString('hex'));
  assert.ok(k1 && k1.length === 16, 'hex32 解析为 16 字节');
  assert.deepStrictEqual(_decryptAesEcb(enc, k1), png, 'hex key 解密还原');
  // base64 16 字节（media.aes_key 变体一）
  const k2 = _parseAesKey(key.toString('base64'));
  assert.ok(k2 && k2.length === 16, 'base64 16 字节解析');
  assert.deepStrictEqual(_decryptAesEcb(enc, k2), png, 'base64 key 解密还原');
  // base64 32 hex 字符（media.aes_key 变体二）
  const k3 = _parseAesKey(Buffer.from(key.toString('hex'), 'ascii').toString('base64'));
  assert.ok(k3 && k3.length === 16, 'base64(hex32) 解析');
  assert.deepStrictEqual(_decryptAesEcb(enc, k3), png);
  // 非法 key
  assert.strictEqual(_parseAesKey(''), null);
  assert.strictEqual(_parseAesKey('zzz'), null);
  // 魔数判型
  assert.strictEqual(_magicMime(png), 'image/png');
  assert.strictEqual(_magicMime(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.strictEqual(_magicMime(Buffer.from('notimage')), null);
});

test('normalizeInbound: attachments 透传 + 非法值过滤', () => {
  const inbound = normalizeInbound('wechat-bot', {
    chatId: 'c1', userId: 'u1', text: '（图片消息）',
    attachments: [
      { kind: 'image', url: 'https://mmbiz.qpic.cn/x.jpg', name: 'x.jpg' },
      { kind: 'image', url: 'javascript:alert(1)' },   // 非 http(s) → 丢弃
      { url: 'not-a-url' },                             // 非法 → 丢弃
      null,                                              // 非对象 → 丢弃
    ],
  });
  assert.strictEqual(inbound.attachments.length, 1, '仅保留合法 http(s) 附件');
  assert.strictEqual(inbound.attachments[0].url, 'https://mmbiz.qpic.cn/x.jpg');
  assert.strictEqual(inbound.attachments[0].name, 'x.jpg');

  const noAtt = normalizeInbound('wechat-bot', { chatId: 'c2', userId: 'u2', text: 'hi' });
  assert.strictEqual(noAtt.attachments, undefined, '无附件不设置字段');
});

test('buildRequest: 附件透传到 chat 消息', () => {
  const r = buildRequest({
    platform: 'wechat-bot', chatId: 'c1', text: '（图片消息）',
    attachments: [{ kind: 'image', url: 'https://mmbiz.qpic.cn/x.jpg', name: 'x.jpg' }],
  });
  assert.strictEqual(r.messages.length, 1);
  assert.ok(Array.isArray(r.messages[0].attachments));
  assert.strictEqual(r.messages[0].attachments[0].url, 'https://mmbiz.qpic.cn/x.jpg');

  const plain = buildRequest({ platform: 'wechat-bot', chatId: 'c2', text: 'hi' });
  assert.strictEqual(plain.messages[0].attachments, undefined, '无附件不带字段');
});

test('injectAttachments 远程图片: SSRF 拒绝私网/回环目标', async () => {
  const messages = [{
    role: 'user', content: '看看这个',
    attachments: [{ kind: 'image', url: 'http://127.0.0.1:9/x.jpg', name: 'x.jpg' }],
  }];
  await injectAttachments(messages, 'openai');
  const hasBlock = messages[0].content.some((b) => b.type === 'text' && /目标不可达|获取失败/.test(b.text));
  assert.ok(hasBlock, '私网目标应被拒绝降级');
});

test('injectAttachments 远程图片: 域名解析失败降级不崩', async () => {
  const messages = [{
    role: 'user', content: '',
    attachments: [{ kind: 'image', url: 'https://no-such-host-hesi-test.invalid/x.jpg', name: 'x.jpg' }],
  }];
  await injectAttachments(messages, 'openai');
  const hasBlock = messages[0].content.some((b) => b.type === 'text' && /获取失败|下载失败|解析失败/.test(b.text));
  assert.ok(hasBlock, '解析失败应降级提示');
});

test('injectAttachments 远程图片: 本地文件附件路径不受影响（不回归）', async () => {
  // 本地路径（uploads/.user 子目录）仍走原逻辑——不在此处断言文件存在（避免依赖 uploads 目录状态），
  // 只验证 http(s) 之外（相对路径）不会进入远程分支
  const messages = [{
    role: 'user', content: 'hi',
    attachments: [{ kind: 'text', url: '/api/uploads/nonexistent.txt', name: 'n.txt', mime: 'text/plain' }],
  }];
  await injectAttachments(messages, 'openai');
  const hasBlock = messages[0].content.some((b) => b.type === 'text' && /已过期或不存在/.test(b.text));
  assert.ok(hasBlock, '本地不存在文件仍走过期提示');
});
