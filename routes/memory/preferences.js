/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// /api/memory/preferences — Layer B 用户显式偏好的增删改查。
// 与 /facts（Layer A 自动抽取）分开：那边只能"删"，这边才是用户能主动立规矩的地方。
// Phase1 per-user：GET 只回「共享 + 本人」；个人项仅本人可改删；共享项（全员注入，
// 属公共记录）仅管理员可建/改/删；/clear 只清自己的个人项。
'use strict';

const express = require('express');
const prefs = require('../../lib/memory/preferences');
const profile = require('../../lib/assistant-profile');
const session = require('../../lib/auth/session');
const approvals = require('../../lib/approvals');
// Phase8 (P2 卫生)：内部错误收敛为泛化响应，详情脱敏落日志
const { respondInternalError } = require('../../lib/http-error');

const router = express.Router();

/** 当前调用者身份（挂载处 requireAuth 保证存在）。 */
function actorOf(req) {
  return { userId: (req.user && req.user.id) || '', role: (req.user && req.user.role) || 'guest' };
}

/** 共享项写操作权限：仅 admin（local 自动 admin 亦满足）。 */
function isAdmin(actor) {
  return actor.role === 'admin';
}

router.get('/', (req, res) => {
  res.json({ items: prefs.listFor(actorOf(req).userId), scopes: prefs.SCOPES });
});

// 持久化默认人设档（设定一次、全域生效）。GET 返回当前档（可为 null）。
router.get('/profile', (req, res) => {
  res.json({ profile: profile.get() });
});

// 保存默认人设档（整体覆盖，经 sanitize 裁剪非法字段）。
// 受控写（锁②）：全局默认档会被注入每一轮 system prompt（全员 AI 行为），
// 故属「公共记录改动」。企业模式下非管理员发起 → 进老板审批队列；
// 老板/本地直行。统一走 withOwnerApproval，与连接器写操作同一套机制。
router.post('/profile', session.requireAuth, (req, res) => {
  try {
    const out = approvals.withOwnerApproval({
      req, type: 'profile', summary: '修改全局默认人设档',
      action: 'profile:set', params: { body: req.body || {} },
    });
    if (out.pending) return res.json({ ok: true, pending: true, approvalId: out.approvalId });
    if (!out.result.profile) return res.status(400).json({ error: 'invalid profile' });
    res.json({ profile: out.result.profile });
  } catch (e) {
    respondInternalError(req, res, e);
  }
});

router.post('/', (req, res) => {
  const { text, scope, shared } = req.body || {};
  const actor = actorOf(req);
  if (shared === true && !isAdmin(actor)) {
    return res.status(403).json({ error: '共享偏好属团队级记录，仅管理员可创建' });
  }
  const r = prefs.add(text, { scope, userId: actor.userId, shared: shared === true });
  if (r.error) return res.status(400).json({ error: r.error });
  res.status(r.created ? 201 : 200).json({ item: r.item, created: r.created });
});

router.patch('/:id', (req, res) => {
  const r = prefs.update(req.params.id, req.body || {}, actorOf(req));
  if (r.error === 'forbidden') return res.status(403).json({ error: '只能修改自己的偏好（共享项仅管理员可改）' });
  if (r.error === 'not_found') return res.status(404).json({ error: 'preference not found' });
  res.json({ item: r.item });
});

router.delete('/:id', (req, res) => {
  const r = prefs.remove(req.params.id, actorOf(req));
  if (r.error === 'forbidden') return res.status(403).json({ error: '只能删除自己的偏好（共享项仅管理员可删）' });
  res.json({ ok: true, removed: r.removed || 0 });
});

// 清空"我的"个人偏好（共享项不受影响）。用 POST /clear 而非 DELETE /，避免误触。
router.post('/clear', (req, res) => {
  res.json({ ok: true, removed: prefs.clear(actorOf(req).userId) });
});

module.exports = router;
