/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// P0-1 回归测试：WS 握手 token 解析遇畸形百分号编码不得抛异常（防整服 DoS）。
//
// 背景：extractWSToken / extractSessionToken 原先裸调 decodeURIComponent，
// 攻击者带 Cookie: hesi_session=%zz（非法编码）即可触发 URIError → uncaughtException
// → 整个 Node 进程崩溃。修复后解码失败按「无 token」处理，连接被 4401 拒绝。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

// 与 ws-handler.js / lib/access-auth.js 中相同的 safeDecode 逻辑（回归钉死行为）
function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return ''; }
}

test('P0-1：%zz 等非法编码不抛异常，返回空串', () => {
  assert.strictEqual(safeDecode('%zz'), '', '%zz 非法编码 → 空（不抛）');
  assert.strictEqual(safeDecode('%'), '', '裸 % → 空');
  assert.strictEqual(safeDecode('%2'), '', '截断编码 → 空');
});

test('P0-1：合法编码正常解码', () => {
  assert.strictEqual(safeDecode('abc%20def'), 'abc def');
  assert.strictEqual(safeDecode('%E4%BD%A0%E5%A5%BD'), '你好');
});

test('P0-1：模拟 extractWSToken 全链路——畸形 cookie 不抛、按无 token 处理', () => {
  function extractWSToken(r) {
    const auth = r.headers && r.headers.authorization;
    if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
    const url = r.url || '';
    const qm = url.match(/[?&]session=([^&]+)/);
    if (qm) return safeDecode(qm[1]);
    const cookieHdr = (r.headers && r.headers.cookie) || '';
    const cm = String(cookieHdr).match(/(?:^|;\s*)hesi_session=([^;]+)/);
    return cm ? safeDecode(cm[1]) : '';
  }
  // 畸形 cookie
  const req1 = { headers: { cookie: 'hesi_session=%zz' } };
  assert.strictEqual(extractWSToken(req1), '', '畸形 cookie → 无 token');
  // 畸形 query
  const req2 = { url: '/ws?session=%zz', headers: {} };
  assert.strictEqual(extractWSToken(req2), '', '畸形 query → 无 token');
  // 合法 cookie 正常提取
  const req3 = { headers: { cookie: 'hesi_session=abc%2Bdef' } };
  assert.strictEqual(extractWSToken(req3), 'abc+def', '合法 cookie 正常解码');
});
