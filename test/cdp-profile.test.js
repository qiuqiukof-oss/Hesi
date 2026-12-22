/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// lib/cdp-profile.js：启动前只清会话恢复状态，保留登录态 / 设置 / 缓存。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepareProfileForLaunch } = require('../lib/cdp-profile');

function tmpProfile() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-cdp-profile-'));
}

test('prepareProfileForLaunch 保留 Cookie / Login Data / Local Storage / Preferences', () => {
  const dir = tmpProfile();
  try {
    const def = path.join(dir, 'Default');
    fs.mkdirSync(path.join(def, 'Network'), { recursive: true });
    fs.mkdirSync(path.join(def, 'Local Storage'), { recursive: true });
    fs.mkdirSync(path.join(def, 'Sessions'), { recursive: true });
    fs.mkdirSync(path.join(def, 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(def, 'Network', 'Cookies'), 'cookie-db');
    fs.writeFileSync(path.join(def, 'Login Data'), 'login-db');
    fs.writeFileSync(path.join(def, 'Local Storage', 'leveldb'), 'ls');
    fs.writeFileSync(path.join(def, 'Preferences'), JSON.stringify({ profile: { exit_type: 'Crashed', exited_cleanly: false }, home: 'x' }));
    fs.writeFileSync(path.join(def, 'Sessions', 'Session_1'), 'session');
    fs.writeFileSync(path.join(def, 'Current Session'), 'cur');
    fs.writeFileSync(path.join(def, 'Last Tabs'), 'tabs');

    prepareProfileForLaunch(dir);

    assert.equal(fs.readFileSync(path.join(def, 'Network', 'Cookies'), 'utf8'), 'cookie-db', 'Cookies 必须保留');
    assert.equal(fs.readFileSync(path.join(def, 'Login Data'), 'utf8'), 'login-db', 'Login Data 必须保留');
    assert.equal(fs.readFileSync(path.join(def, 'Local Storage', 'leveldb'), 'utf8'), 'ls', 'localStorage 必须保留');
    assert.ok(fs.existsSync(path.join(def, 'Cache')), 'Cache 目录不被启动逻辑删除');
    // 会话恢复状态被清掉
    assert.equal(fs.existsSync(path.join(def, 'Sessions')), false);
    assert.equal(fs.existsSync(path.join(def, 'Current Session')), false);
    assert.equal(fs.existsSync(path.join(def, 'Last Tabs')), false);
    // 退出标记改为 Normal，避免恢复气泡
    const prefs = JSON.parse(fs.readFileSync(path.join(def, 'Preferences'), 'utf8'));
    assert.equal(prefs.profile.exit_type, 'Normal');
    assert.equal(prefs.profile.exited_cleanly, true);
    assert.equal(prefs.home, 'x', '其它偏好设置不被破坏');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareProfileForLaunch 对全新目录 / 损坏 Preferences 不抛错', () => {
  const dir = path.join(os.tmpdir(), `hesi-cdp-new-${Date.now()}`);
  try {
    assert.doesNotThrow(() => prepareProfileForLaunch(dir));
    assert.ok(fs.existsSync(dir));
    const def = path.join(dir, 'Default');
    fs.mkdirSync(def, { recursive: true });
    fs.writeFileSync(path.join(def, 'Preferences'), '{not json');
    assert.doesNotThrow(() => prepareProfileForLaunch(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
