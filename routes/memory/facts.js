/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// GET/DELETE /api/memory/facts — view and forget long-term facts (Layer A).
// Phase1 per-user：GET 只回「共享 + 本人」事实与本人画像；DELETE 本人项仅本人、
// 共享项仅管理员可删。挂载处 requireAuth 保证 req.user 存在。
'use strict';

const express = require('express');
const profile = require('../../lib/memory/profile');

const router = express.Router();

router.get('/', (req, res) => {
  const uid = (req.user && req.user.id) || '';
  const facts = profile.getFactsFor(uid);
  const userProfile = profile.getProfile(uid) || '';
  res.json({ facts, profile: userProfile });
});

router.delete('/:id', (req, res) => {
  const actor = { userId: (req.user && req.user.id) || '', role: (req.user && req.user.role) || 'guest' };
  const r = profile.removeFact(req.params.id, actor);
  if (r.error === 'forbidden') {
    return res.status(403).json({ error: '只能删除自己的事实（共享事实仅管理员可删）' });
  }
  res.json({ ok: true, removed: r.removed });
});

module.exports = router;
