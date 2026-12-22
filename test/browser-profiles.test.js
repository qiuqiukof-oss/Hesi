/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// lib/browser-profiles.js：农场持久化会话 storageState 存取。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-bprofiles-'));
process.env.HESI_BROWSER_PROFILES_DIR = tmp;
const bp = require('../lib/browser-profiles');

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

test('profileKey 稳定、安全，中文名也能映射为合法文件名', () => {
  const a = bp.profileKey('github-me');
  assert.equal(a, bp.profileKey('github-me'));
  assert.match(a, /^[a-zA-Z0-9._-]+$/);
  const cn = bp.profileKey('我的知乎');
  assert.notEqual(cn, bp.profileKey('我的微博'));
  assert.match(cn, /^[a-zA-Z0-9._-]+$/);
  assert.throws(() => bp.profileKey('   '));
});

test('saveStorageState → loadStorageState 往返，且文件原子落盘', async () => {
  const key = bp.profileKey('roundtrip-test');
  const fakeCtx = {
    isClosed: () => false,
    storageState: async () => ({
      cookies: [{ name: 'sid', value: 'abc', domain: '.example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
      origins: [{ origin: 'https://example.com', localStorage: [{ name: 'k', value: 'v' }] }],
    }),
  };
  const ok = await bp.saveStorageState(key, fakeCtx);
  assert.equal(ok, true);
  const loaded = bp.loadStorageState(key);
  assert.ok(loaded);
  assert.equal(loaded.cookies[0].name, 'sid');
  assert.equal(loaded.origins[0].localStorage[0].value, 'v');
  assert.equal(bp.hasSavedProfile(key), true);
  assert.equal(fs.existsSync(bp.profilePath(key)), true);
});

test('loadStorageState 对不存在 / 损坏文件返回 null；已关闭 context 不保存', async () => {
  assert.equal(bp.loadStorageState(bp.profileKey('missing')), null);
  const key = bp.profileKey('broken');
  fs.writeFileSync(bp.profilePath(key), '{broken');
  assert.equal(bp.loadStorageState(key), null);
  const closedCtx = { isClosed: () => true, storageState: async () => { throw new Error('should not be called'); } };
  assert.equal(await bp.saveStorageState(key, closedCtx), false);
});
