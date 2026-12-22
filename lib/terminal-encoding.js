'use strict';

// 命令输出字节解码：Windows 下将 CP936(GBK) 字节正确还原为 UTF-8 文本，
// 根治「中文文件名被 PTY/exec 捕获层按 UTF-8 误解成乱码、LLM 视觉猜错」问题。
//
// 设计要点：
//  - 接入点必须在【字节层 Buffer】。UTF-8 误解是破坏性的（多字节 GBK 已被错误
//    合成 code point），string 层无法还原。
//  - isWin 守卫：非 Windows 平台零影响，Linux/Mac/CI 完全走原路径。
//  - HESI_TERMINAL_DECODE 开关：auto(默认)/gbk/off，出问题改 off 即退，无需回滚代码。
//  - 先验 isStrictUtf8：已是合法 UTF-8 直接过，避免误伤 ASCII/英文/JSON 输出。

const { TextDecoder } = require('util');

const REPLACEMENT_CHAR = '�';

let _gbkDecoder = null;
function gbkDecode(buf) {
  if (!_gbkDecoder) {
    try { _gbkDecoder = new TextDecoder('gbk'); } catch { _gbkDecoder = null; }
  }
  if (!_gbkDecoder) return buf.toString('utf8');
  try { return _gbkDecoder.decode(buf); } catch { return buf.toString('utf8'); }
}

// 判断 Buffer 是否为合法 UTF-8：无 replacement char 且重新编码字节自洽。
function isStrictUtf8(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  const s = buf.toString('utf8');
  if (s.indexOf(REPLACEMENT_CHAR) !== -1) return false;
  return Buffer.compare(Buffer.from(s, 'utf8'), buf) === 0;
}

/**
 * 解码命令输出原始字节。
 * @param {Buffer|string} raw 原始字节（建议 Buffer；传 string 会按 UTF-8 重新转 Buffer）
 * @returns {string} 正确 UTF-8 文本
 */
function decodeCommandOutput(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
  if (process.platform !== 'win32') return buf.toString('utf8'); // isWin 守卫
  const mode = (process.env.HESI_TERMINAL_DECODE || 'auto').toLowerCase();
  if (mode === 'off') return buf.toString('utf8'); // 开关关闭：原样退回
  if (isStrictUtf8(buf)) return buf.toString('utf8'); // 先验：合法 UTF-8 直接过
  if (mode === 'gbk') return gbkDecode(buf); // 强制 gbk 还原
  // auto：gbk 还原后再验合法性，仍不合法则退回原 UTF-8 误解串（绝不瞎猜）
  const gbk = gbkDecode(buf);
  return isStrictUtf8(gbk) ? gbk : buf.toString('utf8');
}

module.exports = { decodeCommandOutput, isStrictUtf8, gbkDecode };
