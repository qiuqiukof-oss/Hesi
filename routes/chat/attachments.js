/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Multimodal attachment injection for chat messages
// ------------------------------------------------------------
// Turns a user message with `attachments` (short URLs + metadata only —
// no base64 in transit or in persistence) into a provider-specific
// content array so the model can actually SEE / READ them.
//
// Why backend-side transcoding instead of frontend base64 inline?
//   - The Hesi backend (Node) runs on the same machine as the uploaded
//     files (uploads/.user), so it can read bytes locally and hand the
//     model base64. The model never needs to fetch localhost (which
//     cloud models cannot reach anyway).
//   - Conversation history persists only the short URL — base64 never
//     hits IndexedDB / localStorage, so we don't blow up storage.
// ============================================================
const fs = require('fs');
const { fetchSafe } = require('../../lib/fetch-safe');
const path = require('path');
const { GENERATED_UPLOADS_DIR, USER_UPLOADS_DIR } = require('../../lib/uploads');

// ── Limits ──
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB: skip vision block if larger
const MAX_TEXT_CHARS = 12000;            // truncate text files we inline

// ── MIME map (fallback when attachment.mime is missing) ──
const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogg': 'video/ogg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain', '.md': 'text/markdown', '.markdown': 'text/markdown',
  '.json': 'application/json', '.csv': 'text/csv', '.log': 'text/plain',
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/typescript', '.tsx': 'text/typescript',
  '.jsx': 'text/javascript', '.py': 'text/x-python', '.yaml': 'text/yaml', '.yml': 'text/yaml',
  '.xml': 'application/xml', '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css',
  '.sh': 'text/plain', '.bash': 'text/plain', '.sql': 'text/plain',
  '.java': 'text/plain', '.go': 'text/plain', '.rs': 'text/plain', '.c': 'text/plain',
  '.cpp': 'text/plain', '.h': 'text/plain', '.rb': 'text/plain', '.php': 'text/plain',
};

function _resolveUploadFile(filename) {
  // User uploads live in uploads/.user; AI-generated artifacts in uploads/.
  // Try both so forwarded AI-generated media is also readable.
  for (const dir of [USER_UPLOADS_DIR, GENERATED_UPLOADS_DIR]) {
    const p = path.join(dir, filename);
    if (fs.existsSync(p)) return p;
  }
  // 2026-08-14 修复：M2 修复后用户上传落盘在 uploads/.user/<userId>/<safeName>
  // （按调用者隔离子目录），而附件 URL 只含 safeName（uuid，全局唯一）。
  // 递归遍历 USER_UPLOADS_DIR 子目录按文件名命中，否则 AI 永远读不到用户附件
  // （每个附件都会变"[已过期或不存在]"——本次"AI 无法识别上传附件"的根因）。
  const hit = _searchUserSubdirs(filename);
  return hit || null;
}

/** 递归在 USER_UPLOADS_DIR 子目录中查找同名文件（safeName 为 uuid，全局唯一）。 */
function _searchUserSubdirs(filename) {
  let found = null;
  const walk = (dir) => {
    if (found) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (found) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name === filename) found = full;
    }
  };
  walk(USER_UPLOADS_DIR);
  return found;
}

function _mimeForExt(ext) {
  return MIME_BY_EXT[ext.toLowerCase()] || 'application/octet-stream';
}

/**
 * 2026-08-14：下载远程图片（bot 图床等）并转 base64。
 * SSRF 防护：解析 host → 仅允许公网 IPv4（拒绝私网 10/8、172.16/12、192.168/16、
 * 127/8、169.254/16、0.0.0.0、保留段），域名解析失败即拒绝（fail-closed）。
 * 大小限制：≤ MAX_IMAGE_BYTES。
 * 微信 iLink CDN 加密媒体（aesKey 传入）：下载内容为 AES-128-ECB(PKCS7) 密文，
 * 解密后以魔数判型（忽略 content-type——加密流通常为 octet-stream）。
 * 普通图床：以 content-type 判型（magic 兜底）。
 * @param {string} url
 * @param {string} [aesKey] - 微信 CDN 解密密钥（hex32 或 base64），可选
 * @returns {Promise<{b64:string,mime:string}|{error:string}|null>}
 */
async function _fetchRemoteImage(url, aesKey) {
  // 2026-08-14（fetchSafe 集中化，审查建议 #2）：下载统一走 lib/fetch-safe
  // （公网 IPv4 校验 + 逐跳重定向校验 + 超时 + 大小上限），消除本处重复实现。
  const isWechatCdn = /novac2c\.cdn\.weixin\.qq\.com/i.test(url);
  const headers = isWechatCdn
    ? { 'User-Agent': 'Mozilla/5.0' }
    : {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Referer: 'https://weixin.qq.com/',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
      };
  const r = await fetchSafe(url, { headers, maxBytes: MAX_IMAGE_BYTES });
  if (!r.ok) {
    const code = /HTTP (\d+)/.exec(r.error || '');
    if (code) return { error: `HTTP ${code[1]}${code[1] === '403' ? '（图床防盗链/URL 过期）' : ''}` };
    return { error: r.error || '请求失败' };
  }
  let buf = r.body;
    // 微信 CDN 加密媒体：先解密再判型
    if (aesKey) {
      const key = _parseAesKey(aesKey);
      if (!key) return { error: '加密密钥格式非法' };
      try {
        buf = _decryptAesEcb(buf, key);
      } catch (e) {
        return { error: `解密失败（${e && e.message ? e.message : e}）` };
      }
    }
    // 判型：加密媒体用魔数（content-type 为 octet-stream）；普通图床 content-type 优先 + 魔数兜底
    let mime = aesKey ? null : String((r.headers && r.headers['content-type']) || '').split(';')[0].toLowerCase();
    if (!mime || !mime.startsWith('image/')) mime = _magicMime(buf);
    if (!mime) return null;
    return { b64: buf.toString('base64'), mime };
}

/** 微信 CDN 密钥解析：hex32（16 字节）或 base64（16 字节原始 key / 32 hex 字符的 base64）。 */
function _parseAesKey(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (/^[0-9a-fA-F]{32}$/.test(raw)) return Buffer.from(raw, 'hex');
  try {
    const b = Buffer.from(raw, 'base64');
    if (b.length === 16) return b;
    if (b.length === 32 && /^[0-9a-fA-F]{32}$/.test(b.toString('ascii'))) return Buffer.from(b.toString('ascii'), 'hex');
  } catch { /* ignore */ }
  return null;
}

/** AES-128-ECB 解密（PKCS7 auto padding） */
function _decryptAesEcb(buf, key) {
  const crypto = require('crypto');
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(buf), decipher.final()]);
}

/** 图片魔数判型（PNG/JPEG/GIF/WEBP/BMP） */
function _magicMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  return null;
}

/** IPv4 私网/回环/保留段判断（SSRF 防护用） */
function _isPrivateIp(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 10) return true;                       // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true;          // 192.168/16
  if (a === 127) return true;                       // 127/8 回环
  if (a === 169 && b === 254) return true;          // 169.254/16 链路本地
  if (a === 0) return true;                         // 0.0.0.0/8
  if (a >= 224) return true;                        // 组播/保留
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGN
  return false;
}

/**
 * Mutates `messages` in place: for each user message with attachments,
 * replaces `content` (string) with a content array of text/image/video blocks.
 *
 * @param {Array<{role:string, content:string|Array, attachments?:Array}>} messages
 * @param {string} provider - 'anthropic' | anything else (treated as OpenAI)
 */
async function injectAttachments(messages, provider) {
  if (!Array.isArray(messages)) return messages;
  const isAnthropic = provider === 'anthropic';

  for (const msg of messages) {
    if (!msg || msg.role !== 'user') continue;
    if (!Array.isArray(msg.attachments) || msg.attachments.length === 0) continue;
    if (typeof msg.content !== 'string') continue; // already a content array — don't double-inject

    const blocks = (msg.content && msg.content.trim())
      ? [{ type: 'text', text: msg.content }]
      : [];

    for (const att of msg.attachments) {
      const rawName = att.name || (att.url ? path.basename(att.url) : 'file');
      const filename = path.basename(att.url || '');
      const filePath = _resolveUploadFile(filename);

      // 2026-08-14：远程附件（bot 图床图片等）——服务端下载后注入（模型无需抓 localhost）。
      // SSRF 防护：仅允许公网 IP 目标，拒绝私网/回环/保留段（bot 是外部入口，防内网探测）。
      if (!filePath && /^https?:\/\//i.test(att.url || '')) {
        try {
          const remote = await _fetchRemoteImage(att.url, att.aesKey);
          // 2026-08-14 诊断日志：定位 bot 图片「无法识别/找不到」根因（下载/解密/模型）
          console.log(`[attach-diag] 远程图片 ${att.url.slice(0, 60)} aesKey=${att.aesKey ? '有' : '无'} → ${remote && remote.b64 ? `成功 ${remote.mime} ${Math.round(remote.b64.length * 3 / 4 / 1024)}KB` : (remote && remote.error ? `失败: ${remote.error}` : '非图片/空')}`);
          if (remote && remote.b64 && remote.mime && remote.mime.startsWith('image/')) {
            if (isAnthropic) {
              blocks.push({ type: 'image', source: { type: 'base64', media_type: remote.mime, data: remote.b64 } });
            } else {
              blocks.push({ type: 'image_url', image_url: { url: `data:${remote.mime};base64,${remote.b64}` } });
            }
          } else if (remote && remote.error) {
            blocks.push({ type: 'text', text: `[图片「${rawName}」获取失败：${remote.error}]` });
          } else {
            blocks.push({ type: 'text', text: `[图片「${rawName}」非图片内容或已失效，无法识别]` });
          }
        } catch (e) {
          blocks.push({ type: 'text', text: `[图片「${rawName}」下载失败：${e && e.message ? e.message : e}]` });
        }
        continue;
      }

      if (!filePath) {
        blocks.push({ type: 'text', text: `[用户发送的文件「${rawName}」已过期或不存在，无法读取]` });
        continue;
      }

      const ext = path.extname(filename).toLowerCase();
      const mime = att.mime || _mimeForExt(ext);

      try {
        if (att.kind === 'image' || mime.startsWith('image/')) {
          const stat = fs.statSync(filePath);
          if (stat.size > MAX_IMAGE_BYTES) {
            blocks.push({ type: 'text', text: `[图片「${rawName}」过大 (${(stat.size / 1048576).toFixed(1)}MB)，已跳过视觉分析]` });
            continue;
          }
          const b64 = fs.readFileSync(filePath).toString('base64');
          if (isAnthropic) {
            blocks.push({ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } });
          } else {
            blocks.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } });
          }

        } else if (att.kind === 'video' || mime.startsWith('video/')) {
          if (isAnthropic) {
            // Claude supports video input — genuinely "sees" it.
            const b64 = fs.readFileSync(filePath).toString('base64');
            blocks.push({ type: 'video', source: { type: 'base64', media_type: mime, data: b64 } });
          } else {
            // OpenAI chat models do NOT accept video input — degrade honestly.
            blocks.push({
              type: 'text',
              text: `[用户发送了视频「${rawName}」，但当前模型（OpenAI chat）不支持直接分析视频。请基于用户的文字描述回答，不要编造你未看到的内容]`,
            });
          }

        } else {
          // text / code / pdf → inline as text
          if (ext === '.pdf') {
            // 2026-08-14：PDF 增加文本解析（pdf-parse，纯 JS 无原生依赖）。
            // 懒加载 require：依赖缺失时降级为占位提示，不崩服务。
            try {
              const pdfParse = require('pdf-parse');
              const pdfData = await pdfParse(fs.readFileSync(filePath));
              let pdfText = (pdfData && pdfData.text || '').trim();
              if (!pdfText) {
                blocks.push({
                  type: 'text',
                  text: `[PDF「${rawName}」无可提取文本（可能是扫描件/图片型 PDF），请基于用户的文字描述回答]`,
                });
                continue;
              }
              if (pdfText.length > MAX_TEXT_CHARS) {
                pdfText = `${pdfText.slice(0, MAX_TEXT_CHARS)}\n...[已截断，原 PDF 共 ${pdfText.length} 字符]`;
              }
              blocks.push({ type: 'text', text: `[PDF ${rawName}]\n\`\`\`\n${pdfText}\n\`\`\`` });
            } catch (e) {
              blocks.push({
                type: 'text',
                text: `[PDF「${rawName}」解析失败（${e && e.message ? e.message : e}）。请基于用户的文字描述回答，不要编造未看到的内容]`,
              });
            }
            continue;
          }
          let text = fs.readFileSync(filePath, 'utf8');
          if (text.length > MAX_TEXT_CHARS) {
            text = `${text.slice(0, MAX_TEXT_CHARS)  }\n...[已截断，原文件共 ${text.length} 字符]`;
          }
          blocks.push({ type: 'text', text: `[文件 ${rawName}]\n\`\`\`\n${text}\n\`\`\`` });
        }
      } catch (e) {
        blocks.push({ type: 'text', text: `[读取文件「${rawName}」失败：${e && e.message ? e.message : e}]` });
      }
    }

    msg.content = blocks;
  }

  return messages;
}

module.exports = { injectAttachments, _parseAesKey, _decryptAesEcb, _magicMime };
